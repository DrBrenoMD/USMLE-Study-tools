// =========================================================================
// Motor de Áudio em Segundo Plano (Tela Desligada / Modo Bolso / Corrida)
// 1. Mantém uma sessão HTML5 <audio> ativa com WAV quase-silencioso em loop
//    para impedir que Android Chrome / iOS Safari suspendam o navegador ao
//    desligar a tela.
// 2. Integra Media Session API (controles na tela bloqueada + fones Bluetooth
//    + controle VR-Box em modo Música @+A).
// 3. Fornece feedback sonoro imediato (Web Audio API) para cada ação sem olhar
//    para a tela (foco de alternativa, confirmação, acerto, erro, próxima questão).
// 4. Integra Screen Wake Lock API opcional para Modo Bolso.
// =========================================================================

export type AudioCueType =
  | 'tick'
  | 'focus'
  | 'confirm'
  | 'correct'
  | 'wrong'
  | 'next'
  | 'prev'
  | 'pause'
  | 'play';

export interface MediaSessionCallbacks {
  onPlay?: () => void;
  onPause?: () => void;
  onNextTrack?: () => void;
  onPreviousTrack?: () => void;
  onSeekForward?: () => void;
  onSeekBackward?: () => void;
  onStop?: () => void;
}

/**
 * Gera em memória um arquivo WAV PCM mono de 8 segundos com amplitude sub-audível
 * (não-zero para o sistema operacional reconhecer atividade de mídia ativa e manter
 * o processo de áudio acordado com a tela bloqueada).
 */
function createKeepAliveWavBlobUrl(durationSec = 8, sampleRate = 8000): string {
  const numSamples = durationSec * sampleRate;
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // 1 channel
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  // Sinal sub-audível (amplitude 1 em 32767 ≈ -90 dBFS) — inaudível ao ouvido humano,
  // mas suficiente para o decoder de mídia do OS não descartar a sessão em background
  for (let i = 0; i < numSamples; i++) {
    view.setInt16(44 + i * 2, i % 2 === 0 ? 1 : -1, true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

class BackgroundAudioKeepAliveEngine {
  private audioEl: HTMLAudioElement | null = null;
  private wavUrl: string | null = null;
  private audioCtx: AudioContext | null = null;
  private wakeLock: any = null;
  private keepAliveActive = false;

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      if (!this.audioCtx) {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        if (Ctx) this.audioCtx = new Ctx();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Inicia o loop de mídia HTML5 que segura a sessão de áudio ativa quando a tela desliga.
   * Deve ser chamado dentro de um gesto do usuário (clique/toque/botão).
   */
  public async startKeepAlive(): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    this.ensureAudioContext();

    try {
      if (!this.wavUrl) {
        this.wavUrl = createKeepAliveWavBlobUrl(8, 8000);
      }
      if (!this.audioEl) {
        const el = new Audio(this.wavUrl);
        el.loop = true;
        el.volume = 0.02; // Não pode ser 0 nem muted para manter foco de áudio no OS
        el.setAttribute('playsinline', 'true');
        this.audioEl = el;
      }

      if (this.audioEl.paused) {
        await this.audioEl.play();
      }
      this.keepAliveActive = true;
      return true;
    } catch {
      return false;
    }
  }

  public stopKeepAlive(): void {
    this.keepAliveActive = false;
    try {
      if (this.audioEl && !this.audioEl.paused) {
        this.audioEl.pause();
      }
    } catch {}
  }

  public isKeepAliveRunning(): boolean {
    return Boolean(this.keepAliveActive && this.audioEl && !this.audioEl.paused);
  }

  public updateMediaSession(
    meta: { title: string; artist: string; album?: string },
    playbackState: 'playing' | 'paused' | 'none',
    callbacks?: MediaSessionCallbacks
  ): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const ms = navigator.mediaSession;
      if (typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({
          title: meta.title,
          artist: meta.artist,
          album: meta.album || 'USMLE Audio Runner'
        });
      }
      ms.playbackState = playbackState;

      if (callbacks) {
        const safeSet = (action: MediaSessionAction, fn?: () => void) => {
          try {
            ms.setActionHandler(action, fn ? () => fn() : null);
          } catch {}
        };
        safeSet('play', callbacks.onPlay);
        safeSet('pause', callbacks.onPause);
        safeSet('nexttrack', callbacks.onNextTrack);
        safeSet('previoustrack', callbacks.onPreviousTrack);
        safeSet('seekforward', callbacks.onSeekForward);
        safeSet('seekbackward', callbacks.onSeekBackward);
        safeSet('stop', callbacks.onStop);
      }
    } catch {}
  }

  public async requestWakeLock(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
    try {
      if (this.wakeLock) return true;
      this.wakeLock = await (navigator as any).wakeLock.request('screen');
      this.wakeLock.addEventListener?.('release', () => {
        this.wakeLock = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  public async releaseWakeLock(): Promise<void> {
    try {
      if (this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {}
  }

  /**
   * Emite sinais acústicos curtos e agradáveis para orientação tátil/auditiva
   * durante a corrida sem olhar para o celular.
   */
  public playCue(type: AudioCueType, enabled = true): void {
    if (!enabled) return;
    const ctx = this.ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const playTone = (freq: number, startOffset: number, dur: number, vol = 0.12, wave: OscillatorType = 'sine') => {
      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(vol, now + startOffset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + dur + 0.02);
      } catch {}
    };

    switch (type) {
      case 'tick':
        playTone(620, 0, 0.055, 0.09);
        break;
      case 'focus':
        playTone(520, 0, 0.06, 0.1, 'triangle');
        break;
      case 'confirm':
        playTone(660, 0, 0.07, 0.11);
        playTone(880, 0.075, 0.09, 0.11);
        break;
      case 'correct':
        // Acorde ascendente positivo (C5 -> E5 -> G5)
        playTone(523.25, 0, 0.1, 0.14);
        playTone(659.25, 0.09, 0.1, 0.14);
        playTone(783.99, 0.18, 0.22, 0.16);
        break;
      case 'wrong':
        // Dois tons graves suaves (E4 -> C4)
        playTone(330, 0, 0.14, 0.14, 'triangle');
        playTone(246.94, 0.14, 0.24, 0.14, 'triangle');
        break;
      case 'next':
        playTone(440, 0, 0.06, 0.09);
        playTone(587.33, 0.06, 0.09, 0.1);
        break;
      case 'prev':
        playTone(587.33, 0, 0.06, 0.09);
        playTone(440, 0.06, 0.09, 0.1);
        break;
      case 'play':
        playTone(500, 0, 0.07, 0.09);
        playTone(700, 0.07, 0.08, 0.09);
        break;
      case 'pause':
        playTone(540, 0, 0.08, 0.09);
        break;
    }
  }
}

export const backgroundAudioEngine = new BackgroundAudioKeepAliveEngine();
