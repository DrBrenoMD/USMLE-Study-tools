import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import {
  Smartphone,
  QrCode,
  Wifi,
  WifiOff,
  Play,
  Pause,
  Square,
  SkipBack,
  SkipForward,
  Volume2,
  Languages,
  CheckCircle2,
  XCircle,
  ChevronLeft,
  ChevronRight,
  Send,
  Star,
  PlusCircle,
  Zap,
  FileText,
  Eye,
  Scissors,
  RefreshCw,
  Copy,
  Mic,
  MicOff,
  Headphones,
  Gamepad2,
  BookOpen,
  Clock,
  RotateCcw,
  Sparkles,
  Grid,
  ZoomIn,
  Monitor,
  Sliders,
  Volume1
} from 'lucide-react';
import { useBrowserVoices, formatVoiceLabel } from '../hooks/useBrowserVoices';

const PUBLIC_SHARED_APP_URL = 'https://usmle-study-tools.vercel.app';

const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];

function mqttEncodeVarInt(len: number): Uint8Array {
  const bytes: number[] = [];
  let rem = len;
  do {
    let b = rem % 128;
    rem = Math.floor(rem / 128);
    if (rem > 0) b |= 128;
    bytes.push(b);
  } while (rem > 0);
  return new Uint8Array(bytes);
}

function mqttEncodeUtf8(str: string): Uint8Array {
  const enc = new TextEncoder().encode(str);
  const out = new Uint8Array(2 + enc.length);
  out[0] = (enc.length >> 8) & 0xff;
  out[1] = enc.length & 0xff;
  out.set(enc, 2);
  return out;
}

function mqttConcatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function buildMqttConnectPacket(clientId: string): Uint8Array {
  const vh = new Uint8Array([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c]);
  const pl = mqttEncodeUtf8(clientId);
  return mqttConcatBytes(new Uint8Array([0x10]), mqttEncodeVarInt(vh.length + pl.length), vh, pl);
}

function buildMqttSubscribePacket(packetId: number, topic: string): Uint8Array {
  const vh = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const pl = mqttConcatBytes(mqttEncodeUtf8(topic), new Uint8Array([0x00]));
  return mqttConcatBytes(new Uint8Array([0x82]), mqttEncodeVarInt(vh.length + pl.length), vh, pl);
}

function buildMqttPublishPacket(topic: string, payloadStr: string, retain = false): Uint8Array {
  const t = mqttEncodeUtf8(topic);
  const p = new TextEncoder().encode(payloadStr);
  const header = new Uint8Array([0x30 | (retain ? 0x01 : 0x00)]);
  return mqttConcatBytes(header, mqttEncodeVarInt(t.length + p.length), t, p);
}

function parseIncomingMqttStream(
  buffer: Uint8Array,
  onPublish: (topic: string, payloadStr: string) => void
): Uint8Array {
  let offset = 0;
  while (offset < buffer.length) {
    const type = buffer[offset];
    let mult = 1;
    let remLen = 0;
    let idx = offset + 1;
    let byte = 0;
    do {
      if (idx >= buffer.length) return buffer.slice(offset);
      byte = buffer[idx++];
      remLen += (byte & 127) * mult;
      mult *= 128;
    } while ((byte & 128) !== 0);

    if (idx + remLen > buffer.length) return buffer.slice(offset);
    const packetType = (type >> 4) & 0x0f;
    if (packetType === 3) {
      const qos = (type >> 1) & 0x03;
      const tLen = (buffer[idx] << 8) | buffer[idx + 1];
      const topic = new TextDecoder().decode(buffer.slice(idx + 2, idx + 2 + tLen));
      let pStart = idx + 2 + tLen;
      if (qos > 0) pStart += 2;
      const payloadStr = new TextDecoder().decode(buffer.slice(pStart, idx + remLen));
      onPublish(topic, payloadStr);
    }
    offset = idx + remLen;
  }
  return new Uint8Array(0);
}

async function translateTextClientSidePtBr(text: string): Promise<string> {
  if (!text || typeof text !== 'string' || !text.trim()) return '';
  const clean = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  try {
    const chunks: string[] = [];
    let remaining = clean;
    while (remaining.length > 0) {
      if (remaining.length <= 1500) {
        chunks.push(remaining);
        break;
      }
      let splitIdx = remaining.lastIndexOf('. ', 1500);
      if (splitIdx < 400) splitIdx = remaining.lastIndexOf(' ', 1500);
      if (splitIdx < 200) splitIdx = 1500;
      chunks.push(remaining.slice(0, splitIdx + 1));
      remaining = remaining.slice(splitIdx + 1).trim();
    }

    const translatedParts: string[] = [];
    for (const chunk of chunks) {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(
        chunk
      )}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json) && Array.isArray(json[0])) {
          translatedParts.push(
            json[0].map((seg: any) => (seg && seg[0] ? seg[0] : '')).join('')
          );
        } else {
          translatedParts.push(chunk);
        }
      } else {
        translatedParts.push(chunk);
      }
    }
    return translatedParts.join(' ').trim();
  } catch {
    return clean;
  }
}

interface RemoteChoice {
  letter: string;
  text: string;
  percentage?: string;
  isSelected: boolean;
  isCorrect: boolean;
  isStruck: boolean;
}

interface RemoteNote {
  highlightedText?: string;
  comment: string;
}

interface RemoteTtsState {
  isPlaying: boolean;
  isPaused: boolean;
  isTranslating: boolean;
  lang: 'en' | 'pt';
  rate: number;
  currentPhraseIdx: number;
  totalPhrases: number;
  currentPhraseText: string;
}

interface RemotePacerState {
  isRunning: boolean;
  currentQuestionIdx: number;
  totalQuestions: number;
  secondsPerQuestion: number;
  elapsedCurrentQuestionSec: number;
  accumulatedDiffSec: number;
}

interface RemoteQBankState {
  updatedAt: number;
  seq?: number;
  sourceTabId?: number | null;
  sourceTabSessionId?: string;
  siteName: string;
  url: string;
  questionNumber: number | null;
  totalQuestions: number | null;
  externalId: string;
  title: string;
  subject: string;
  system: string;
  phase: 'answering' | 'review';
  isAnswered: boolean;
  stemText: string;
  stemHtml: string;
  choices: RemoteChoice[];
  selectedChoice: string;
  correctChoice: string;
  isCorrect: boolean | null;
  explanationText: string;
  explanationHtml: string;
  educationalObjective: string;
  questionImages: string[];
  explanationImages: string[];
  notes: RemoteNote[];
  tts: RemoteTtsState;
  pacer: RemotePacerState | null;
}

interface TranslatedBundle {
  qidKey: string;
  stem: string;
  objective: string;
  explanation: string;
  choices: Record<string, string>;
}

function generateRoomId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

function formatSec(sec: number): string {
  const abs = Math.abs(Math.round(sec));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function RemoteControl() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [roomId, setRoomId] = useState<string>(() => {
    const fromUrl = (searchParams.get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (fromUrl && fromUrl.length >= 3) {
      localStorage.setItem('qbankly_remote_room_id', fromUrl);
      return fromUrl;
    }
    const saved = (localStorage.getItem('qbankly_remote_room_id') || '').trim().toUpperCase();
    if (saved && saved.length >= 3) return saved;
    const created = generateRoomId();
    localStorage.setItem('qbankly_remote_room_id', created);
    return created;
  });

  const [roomInput, setRoomInput] = useState(roomId);
  const [showQrModal, setShowQrModal] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Estado sincronizado do Q-Bank Desktop
  const [qState, setQState] = useState<RemoteQBankState | null>(null);
  const [desktopOnline, setDesktopOnline] = useState(false);
  const [lastCmdFeedback, setLastCmdFeedback] = useState<string | null>(null);
  const mqttSocketsRef = useRef<WebSocket[]>([]);

  // Modos de visualização no celular
  const [viewMode, setViewMode] = useState<'reading' | 'gamepad' | 'audio'>('reading');
  const [displayLang, setDisplayLang] = useState<'en' | 'pt' | 'bilingual'>('en');
  const [fontSize, setFontSize] = useState<number>(15);
  const [oneTapSubmit, setOneTapSubmit] = useState<boolean>(false);
  const [showJumpGrid, setShowJumpGrid] = useState<boolean>(false);
  const [zoomedImage, setZoomedImage] = useState<string | null>(null);

  // Tradução EN -> PT-BR em cache
  const [translations, setTranslations] = useState<Record<string, TranslatedBundle>>({});
  const [isTranslatingView, setIsTranslatingView] = useState(false);

  // Vozes nativas do navegador (mesmo seletor completo da extensão)
  const {
    enVoices,
    ptVoices,
    prefs: voicePrefs,
    updatePrefs: updateVoicePrefs,
    resolveVoice,
    testVoice,
    refreshVoices
  } = useBrowserVoices();

  // Configurações de TTS (Reproduzir no Celular vs no PC)
  const [audioTarget, setAudioTarget] = useState<'phone' | 'pc'>('phone');
  const [ttsLang, setTtsLang] = useState<'en' | 'pt'>('en');
  const ttsRate = voicePrefs.rate;
  const setTtsRate = (r: number) => updateVoicePrefs({ rate: r });
  const [autoPodcastMode, setAutoPodcastMode] = useState<boolean>(false);

  // Refs anti-alternância para evitar oscilação entre brokers/abas/pacotes antigos
  const lastAcceptedSeqRef = useRef<number>(0);
  const lastAcceptedUpdatedAtRef = useRef<number>(0);
  const lastStateSignatureRef = useRef<string>('');
  const optimisticLockUntilRef = useRef<number>(0);
  const preferredTabSessionRef = useRef<string>('');

  // Estado do TTS Local do Celular (window.speechSynthesis)
  const [phoneTtsPlaying, setPhoneTtsPlaying] = useState(false);
  const [phoneTtsPaused, setPhoneTtsPaused] = useState(false);
  const [phoneTtsPhrases, setPhoneTtsPhrases] = useState<string[]>([]);
  const [phoneTtsIdx, setPhoneTtsIdx] = useState(0);
  const phoneTtsPhrasesRef = useRef<string[]>([]);
  const phoneTtsIdxRef = useRef<number>(0);
  const phoneTtsActiveRef = useRef<boolean>(false);

  // Reconhecimento de voz no celular (Push-to-Talk)
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const recognitionRef = useRef<any>(null);

  // Rastreador de questão anterior para Auto-Podcast
  const lastAutoReadKeyRef = useRef<string>('');

  const triggerHaptic = (ms = 22) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(ms);
      }
    } catch (_) {}
  };

  const showToast = useCallback((msg: string) => {
    setLastCmdFeedback(msg);
  }, []);

  useEffect(() => {
    if (!lastCmdFeedback) return;
    const t = setTimeout(() => setLastCmdFeedback(null), 2400);
    return () => clearTimeout(t);
  }, [lastCmdFeedback]);

  // Atualiza query param quando roomId muda
  useEffect(() => {
    if (!roomId) return;
    localStorage.setItem('qbankly_remote_room_id', roomId);
    setRoomInput(roomId);
    if (searchParams.get('room') !== roomId) {
      setSearchParams({ room: roomId }, { replace: true });
    }
  }, [roomId, searchParams, setSearchParams]);

  // Enviar comando para a extensão desktop (via Cloud WebSocket MQTT em < 30ms + Fallback local)
  const sendCommand = useCallback(
    async (type: string, payload: Record<string, any> = {}, feedbackLabel?: string) => {
      if (!roomId) return;
      triggerHaptic(20);
      if (feedbackLabel) showToast(feedbackLabel);

      // Atualização otimista imediata na UI do celular (0ms de resposta visual) com breve trava contra pacotes pré-clique
      if (type === 'SELECT_CHOICE' && payload.letter) {
        optimisticLockUntilRef.current = Date.now() + 900;
        setQState((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            selectedChoice: payload.letter,
            choices: (prev.choices || []).map((c) => ({
              ...c,
              isSelected: c.letter === payload.letter
            }))
          };
        });
      } else if (type === 'STRIKE_CHOICE' && payload.letter) {
        optimisticLockUntilRef.current = Date.now() + 900;
        setQState((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            choices: (prev.choices || []).map((c) =>
              c.letter === payload.letter ? { ...c, isStruck: !c.isStruck } : c
            )
          };
        });
      } else if (type === 'NEXT' || type === 'PREV' || type === 'JUMP_TO_QUESTION' || type === 'REQUEST_SYNC') {
        lastAcceptedSeqRef.current = 0;
        lastStateSignatureRef.current = '';
      }

      const cmdId = `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const cmdPacketObj = {
        id: cmdId,
        roomId,
        command: type,
        type,
        payload,
        timestamp: Date.now()
      };

      const cmdTopic = `usmle-qbankly-v3/room/${roomId}/cmd`;
      const mqttFrame = buildMqttPublishPacket(cmdTopic, JSON.stringify(cmdPacketObj), false);

      for (const ws of mqttSocketsRef.current) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(mqttFrame);
          } catch (_) {}
        }
      }

      // Fallback silencioso para ambiente local se disponível
      try {
        fetch('/api/remote/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            roomId,
            command: {
              type,
              payload
            }
          })
        }).catch(() => {});
      } catch (_) {}
    },
    [roomId, showToast]
  );

  // Conexão em Tempo Real via Cloud WebSocket MQTT (funciona 100% na Vercel sem backend) + Fallback local
  useEffect(() => {
    if (!roomId) return;

    let isMounted = true;
    lastAcceptedSeqRef.current = 0;
    lastAcceptedUpdatedAtRef.current = 0;
    lastStateSignatureRef.current = '';
    preferredTabSessionRef.current = '';

    const socketsByBroker = new Map<string, WebSocket>();
    const timers: any[] = [];

    const syncSocketList = () => {
      mqttSocketsRef.current = Array.from(socketsByBroker.values()).filter(
        (s) => s && s.readyState === WebSocket.OPEN
      );
    };

    const stateTopic = `usmle-qbankly-v3/room/${roomId}/state`;
    const presenceTopic = `usmle-qbankly-v3/room/${roomId}/presence`;
    const cmdTopic = `usmle-qbankly-v3/room/${roomId}/cmd`;

    const applyIncomingState = (rawState: any) => {
      if (!isMounted || !rawState) return;
      const qData: RemoteQBankState | null =
        rawState.state || rawState.questionData || (rawState.stemText !== undefined ? rawState : null);
      if (!qData) return;

      const incomingUpdatedAt = Number(rawState.updatedAt || qData.updatedAt || 0);
      const incomingSeq = Number(rawState.seq || qData.seq || 0);
      const incomingTabKey = String(
        rawState.sourceTabId || qData.sourceTabId || qData.sourceTabSessionId || ''
      );

      // Ignora pacotes vazios/placeholder (ex: aba /history ou tela carregando) se já temos uma questão válida
      const hasRealContent = Boolean(
        (qData.stemText && qData.stemText.trim().length > 15 && !/^Questão #\d+$/i.test(qData.stemText.trim())) ||
        (Array.isArray(qData.choices) && qData.choices.length > 0)
      );

      // Rejeita pacotes mais antigos que o último aceito (elimina ping-pong entre os 2 brokers MQTT ou polling local)
      if (incomingUpdatedAt > 0 && lastAcceptedUpdatedAtRef.current > 0) {
        if (incomingUpdatedAt < lastAcceptedUpdatedAtRef.current - 400) {
          return;
        }
      }
      if (
        incomingSeq > 0 &&
        lastAcceptedSeqRef.current > 0 &&
        (!preferredTabSessionRef.current || preferredTabSessionRef.current === incomingTabKey) &&
        incomingSeq < lastAcceptedSeqRef.current
      ) {
        return;
      }

      const contentSig = JSON.stringify({
        qid: qData.externalId,
        qNum: qData.questionNumber,
        phase: qData.phase,
        ans: qData.isAnswered,
        sel: qData.selectedChoice,
        cor: qData.correctChoice,
        stemLen: (qData.stemText || '').length,
        stemHead: (qData.stemText || '').slice(0, 48),
        expLen: (qData.explanationText || '').length,
        choicesSig: (qData.choices || []).map((c) => `${c.letter}:${c.isSelected ? 1 : 0}:${c.isCorrect ? 1 : 0}:${c.isStruck ? 1 : 0}`).join('|'),
        tts: qData.tts ? `${qData.tts.isPlaying}:${qData.tts.isPaused}:${qData.tts.currentPhraseIdx}` : '',
        pacerSec: qData.pacer ? Math.floor(qData.pacer.elapsedCurrentQuestionSec || 0) : -1
      });

      if (contentSig === lastStateSignatureRef.current) {
        setDesktopOnline(true);
        return;
      }

      setQState((prev) => {
        if (prev && !hasRealContent && ((prev.stemText && prev.stemText.length > 15) || (prev.choices && prev.choices.length > 0))) {
          return prev;
        }

        // Durante os 900ms após clique otimista, não deixa um snapshot atrasado reverter a alternativa clicada
        if (prev && Date.now() < optimisticLockUntilRef.current && prev.externalId === qData.externalId && !qData.isAnswered) {
          return {
            ...qData,
            selectedChoice: prev.selectedChoice,
            choices: (qData.choices || []).map((c) => {
              const prevChoice = (prev.choices || []).find((pc) => pc.letter === c.letter);
              return prevChoice
                ? { ...c, isSelected: prevChoice.isSelected, isStruck: prevChoice.isStruck }
                : c;
            })
          };
        }

        lastStateSignatureRef.current = contentSig;
        if (incomingUpdatedAt > 0) lastAcceptedUpdatedAtRef.current = incomingUpdatedAt;
        if (incomingSeq > 0) lastAcceptedSeqRef.current = incomingSeq;
        if (incomingTabKey) preferredTabSessionRef.current = incomingTabKey;
        return qData;
      });
      setDesktopOnline(true);
    };

    // Conecta aos brokers MQTT-over-WSS em paralelo para latência zero e redundância
    MQTT_BROKERS.forEach((brokerUrl) => {
      let ws: WebSocket | null = null;
      let rxBuffer = new Uint8Array(0);
      let pingInterval: any = null;
      let reconnectTimeout: any = null;

      const connectBroker = () => {
        if (!isMounted) return;
        try {
          ws = new WebSocket(brokerUrl, 'mqtt');
          ws.binaryType = 'arraybuffer';
          socketsByBroker.set(brokerUrl, ws);

          ws.onopen = () => {
            if (!isMounted || !ws) return;
            syncSocketList();
            const clientId = `qbk_mob_${roomId}_${Math.random().toString(36).slice(2, 8)}`;
            ws.send(buildMqttConnectPacket(clientId));

            const initTimer = setTimeout(() => {
              if (!isMounted || !ws || ws.readyState !== WebSocket.OPEN) return;
              // 1. Inscreve no tópico de estado da questão (recebe mensagem retida imediatamente)
              ws.send(buildMqttSubscribePacket(1, stateTopic));

              // 2. Anuncia presença mobile online (pede estado apenas no handshake inicial)
              ws.send(
                buildMqttPublishPacket(
                  presenceTopic,
                  JSON.stringify({ role: 'mobile', roomId, connected: true, requestState: true, ts: Date.now() }),
                  false
                )
              );

              // 3. Solicita push imediato da questão ativa na tela do Qbankly
              ws.send(
                buildMqttPublishPacket(
                  cmdTopic,
                  JSON.stringify({
                    id: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    command: 'REQUEST_SYNC',
                    type: 'REQUEST_SYNC',
                    payload: {},
                    timestamp: Date.now()
                  }),
                  false
                )
              );
            }, 120);
            timers.push(initTimer);

            pingInterval = setInterval(() => {
              if (ws && ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(new Uint8Array([0xc0, 0x00]));
                  ws.send(
                    buildMqttPublishPacket(
                      presenceTopic,
                      JSON.stringify({ role: 'mobile', roomId, connected: true, requestState: false, ts: Date.now() }),
                      false
                    )
                  );
                } catch (_) {}
              }
            }, 15000);
          };

          ws.onmessage = (evt) => {
            if (!isMounted || !evt.data) return;
            const chunk = new Uint8Array(evt.data);
            rxBuffer = mqttConcatBytes(rxBuffer, chunk);
            rxBuffer = parseIncomingMqttStream(rxBuffer, (topic, payloadStr) => {
              if (topic === stateTopic) {
                try {
                  const parsed = JSON.parse(payloadStr);
                  applyIncomingState(parsed);
                } catch (_) {}
              }
            });
          };

          ws.onclose = () => {
            if (pingInterval) clearInterval(pingInterval);
            if (socketsByBroker.get(brokerUrl) === ws) {
              socketsByBroker.delete(brokerUrl);
              syncSocketList();
            }
            if (isMounted) {
              reconnectTimeout = setTimeout(connectBroker, 2500);
            }
          };

          ws.onerror = () => {};
        } catch (_) {
          if (isMounted) {
            reconnectTimeout = setTimeout(connectBroker, 3500);
          }
        }
      };

      connectBroker();
    });

    // Fallback local (apenas se estiver rodando localmente com Express e MQTT ainda não conectou)
    const isLocalOrPreview =
      window.location.hostname === 'localhost' || window.location.hostname.includes('.run.app');
    let pollInterval: any = null;
    if (isLocalOrPreview) {
      pollInterval = setInterval(async () => {
        if (mqttSocketsRef.current.length > 0 && lastAcceptedUpdatedAtRef.current > Date.now() - 6000) {
          return;
        }
        try {
          const resp = await fetch(`/api/remote/state/${encodeURIComponent(roomId)}?role=mobile`);
          if (!resp.ok || !isMounted) return;
          const ct = resp.headers.get('content-type') || '';
          if (!ct.includes('application/json')) return;
          const data = await resp.json();
          if (data && (data.state || data.questionData)) {
            applyIncomingState(data);
          }
        } catch (_) {}
      }, 2200);
    }

    return () => {
      isMounted = false;
      timers.forEach((t) => clearTimeout(t));
      if (pollInterval) clearInterval(pollInterval);
      socketsByBroker.forEach((s) => {
        try {
          s.close();
        } catch (_) {}
      });
      socketsByBroker.clear();
      mqttSocketsRef.current = [];
    };
  }, [roomId]);

  // Chave única da questão atual para cache de tradução
  const currentQKey = qState
    ? `${qState.externalId || 'q'}_${qState.questionNumber || 0}_${(qState.stemText || '').slice(0, 40)}`
    : '';

  const currentTranslation: TranslatedBundle | undefined = currentQKey ? translations[currentQKey] : undefined;

  // Função que traduz a questão atual (Enunciado, Alternativas, Explicação e Educational Objective) para PT-BR
  // Funciona 100% client-side no navegador do celular na Vercel (sem precisar de backend Node!)
  const ensureCurrentQuestionTranslated = useCallback(
    async (stateToTranslate: RemoteQBankState | null): Promise<TranslatedBundle | null> => {
      if (!stateToTranslate) return null;
      const qKey = `${stateToTranslate.externalId || 'q'}_${stateToTranslate.questionNumber || 0}_${(stateToTranslate.stemText || '').slice(0, 40)}`;
      if (translations[qKey] && translations[qKey].stem) {
        const hasNewExp = stateToTranslate.explanationText && !translations[qKey].explanation;
        if (!hasNewExp) {
          return translations[qKey];
        }
      }

      setIsTranslatingView(true);
      try {
        const [stemPt, objPt, expPt] = await Promise.all([
          stateToTranslate.stemText ? translateTextClientSidePtBr(stateToTranslate.stemText) : Promise.resolve(''),
          stateToTranslate.educationalObjective
            ? translateTextClientSidePtBr(stateToTranslate.educationalObjective)
            : Promise.resolve(''),
          stateToTranslate.explanationText
            ? translateTextClientSidePtBr(stateToTranslate.explanationText)
            : Promise.resolve('')
        ]);

        const choiceMap: Record<string, string> = {};
        await Promise.all(
          (stateToTranslate.choices || []).map(async (c) => {
            const ptChoice = c.text ? await translateTextClientSidePtBr(c.text) : '';
            choiceMap[c.letter] = ptChoice || c.text;
          })
        );

        const bundle: TranslatedBundle = {
          qidKey: qKey,
          stem: stemPt || stateToTranslate.stemText,
          objective: objPt || stateToTranslate.educationalObjective,
          explanation: expPt || stateToTranslate.explanationText,
          choices: choiceMap
        };

        setTranslations((prev) => ({ ...prev, [qKey]: bundle }));
        return bundle;
      } catch (err) {
        console.error('Erro ao traduzir questão para PT-BR:', err);
        return null;
      } finally {
        setIsTranslatingView(false);
      }
    },
    [translations]
  );

  // Traduz automaticamente quando displayLang é 'pt' ou 'bilingual'
  useEffect(() => {
    if ((displayLang === 'pt' || displayLang === 'bilingual') && qState) {
      ensureCurrentQuestionTranslated(qState);
    }
  }, [displayLang, currentQKey, qState?.isAnswered, qState, ensureCurrentQuestionTranslated]);

  // =========================================================================
  // MOTOR DE TTS LOCAL NO CELULAR (Web Speech API no Smartphone)
  // =========================================================================
  const stopPhoneTts = useCallback(() => {
    phoneTtsActiveRef.current = false;
    try {
      window.speechSynthesis?.cancel();
    } catch (_) {}
    setPhoneTtsPlaying(false);
    setPhoneTtsPaused(false);
  }, []);

  const speakPhonePhraseAt = useCallback(
    (index: number, lang: 'en' | 'pt', rate: number) => {
      const phrases = phoneTtsPhrasesRef.current;
      if (!phrases.length || index < 0 || index >= phrases.length) {
        stopPhoneTts();
        return;
      }

      phoneTtsActiveRef.current = true;
      phoneTtsIdxRef.current = index;
      setPhoneTtsIdx(index);
      setPhoneTtsPlaying(true);
      setPhoneTtsPaused(false);

      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(phrases[index]);
        u.lang = lang === 'pt' ? 'pt-BR' : 'en-US';
        u.rate = rate;
        u.pitch = voicePrefs.pitch;

        const chosenVoice = resolveVoice(lang);
        if (chosenVoice) u.voice = chosenVoice;

        u.onend = () => {
          if (!phoneTtsActiveRef.current) return;
          const next = index + 1;
          if (next < phoneTtsPhrasesRef.current.length) {
            speakPhonePhraseAt(next, lang, rate);
          } else {
            stopPhoneTts();
          }
        };

        u.onerror = (e: any) => {
          if (e?.error === 'interrupted' || e?.error === 'canceled') return;
          stopPhoneTts();
        };

        window.speechSynthesis.speak(u);
      } catch (err) {
        console.error('Erro no TTS do celular:', err);
        stopPhoneTts();
      }
    },
    [stopPhoneTts, resolveVoice, voicePrefs.pitch]
  );

  // Acionar TTS (No Celular ou No Computador) em Inglês ou Português
  const handlePlayTtsSection = useCallback(
    async (
      section: 'all' | 'stem' | 'choices' | 'explanation' | 'objective',
      overrideLang?: 'en' | 'pt'
    ) => {
      const targetLang = overrideLang || ttsLang;
      if (overrideLang) setTtsLang(overrideLang);

      if (audioTarget === 'pc') {
        sendCommand(
          'TTS_PLAY',
          { section, lang: targetLang, rate: ttsRate },
          `💻 TTS no PC (${targetLang === 'pt' ? '🇧🇷 PT-BR' : '🇺🇸 EN'})`
        );
        return;
      }

      // Reproduzir no alto-falante/fone Bluetooth do próprio celular
      if (!qState) {
        showToast('Nenhuma questão sincronizada ainda');
        return;
      }

      triggerHaptic(25);
      let rawText = '';

      if (targetLang === 'pt') {
        showToast('🇧🇷 Preparando áudio em Português no celular...');
        const bundle = await ensureCurrentQuestionTranslated(qState);
        const stemPt = bundle?.stem || qState.stemText || '';
        const objPt = bundle?.objective || qState.educationalObjective || '';
        const expPt = bundle?.explanation || qState.explanationText || '';
        const choicesPt = (qState.choices || [])
          .map((c) => `Alternativa ${c.letter}. ${bundle?.choices?.[c.letter] || c.text}`)
          .join('. ');

        if (section === 'stem') rawText = stemPt;
        else if (section === 'choices') rawText = choicesPt;
        else if (section === 'objective') rawText = objPt ? `Objetivo Educacional: ${objPt}` : expPt;
        else if (section === 'explanation') rawText = expPt || objPt;
        else {
          rawText = [stemPt, choicesPt].filter(Boolean).join('. ');
          if (qState.isAnswered && (objPt || expPt)) {
            rawText += `. ${objPt ? `Objetivo Educacional: ${objPt}. ` : ''}${expPt}`;
          }
        }
      } else {
        const stemEn = qState.stemText || '';
        const objEn = qState.educationalObjective || '';
        const expEn = qState.explanationText || '';
        const choicesEn = (qState.choices || [])
          .map((c) => `Option ${c.letter}. ${c.text}`)
          .join('. ');

        if (section === 'stem') rawText = stemEn;
        else if (section === 'choices') rawText = choicesEn;
        else if (section === 'objective') rawText = objEn ? `Educational Objective: ${objEn}` : expEn;
        else if (section === 'explanation') rawText = expEn || objEn;
        else {
          rawText = [stemEn, choicesEn].filter(Boolean).join('. ');
          if (qState.isAnswered && (objEn || expEn)) {
            rawText += `. ${objEn ? `Educational Objective: ${objEn}. ` : ''}${expEn}`;
          }
        }
      }

      if (!rawText.trim()) {
        showToast('Texto não disponível nesta seção');
        return;
      }

      const phrases = (rawText.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [rawText])
        .map((s) => s.trim())
        .filter((s) => s.length > 1);

      phoneTtsPhrasesRef.current = phrases;
      setPhoneTtsPhrases(phrases);
      showToast(`📱 Reproduzindo no Celular (${targetLang === 'pt' ? '🇧🇷 PT-BR' : '🇺🇸 EN'})`);
      speakPhonePhraseAt(0, targetLang, ttsRate);
    },
    [
      audioTarget,
      ensureCurrentQuestionTranslated,
      qState,
      sendCommand,
      showToast,
      speakPhonePhraseAt,
      ttsLang,
      ttsRate
    ]
  );

  const handleTogglePauseTts = () => {
    if (audioTarget === 'pc') {
      sendCommand('TTS_PAUSE', {}, '⏯️ Play/Pause no PC');
      return;
    }
    if (!window.speechSynthesis) return;
    if (phoneTtsPlaying && !phoneTtsPaused) {
      window.speechSynthesis.pause();
      setPhoneTtsPaused(true);
    } else if (phoneTtsPlaying && phoneTtsPaused) {
      window.speechSynthesis.resume();
      setPhoneTtsPaused(false);
    } else {
      handlePlayTtsSection('all');
    }
  };

  const handleStopTts = () => {
    if (audioTarget === 'pc') {
      sendCommand('TTS_STOP', {}, '⏹️ Áudio parado no PC');
    }
    stopPhoneTts();
  };

  const handlePrevPhraseTts = () => {
    if (audioTarget === 'pc') {
      sendCommand('TTS_PREV_PHRASE', {}, '⏮️ Frase Anterior');
      return;
    }
    if (phoneTtsPhrasesRef.current.length > 0) {
      const prev = Math.max(0, phoneTtsIdxRef.current - 1);
      speakPhonePhraseAt(prev, ttsLang, ttsRate);
    }
  };

  const handleNextPhraseTts = () => {
    if (audioTarget === 'pc') {
      sendCommand('TTS_NEXT_PHRASE', {}, '⏭️ Próxima Frase');
      return;
    }
    if (phoneTtsPhrasesRef.current.length > 0) {
      const next = Math.min(phoneTtsPhrasesRef.current.length - 1, phoneTtsIdxRef.current + 1);
      speakPhonePhraseAt(next, ttsLang, ttsRate);
    }
  };

  // Modo Podcast Hands-Free: lê automaticamente ao trocar de questão ou ao responder
  useEffect(() => {
    if (!autoPodcastMode || !qState) return;
    const stateKey = `${currentQKey}_${qState.isAnswered ? 'ans' : 'unans'}`;
    if (stateKey === lastAutoReadKeyRef.current) return;
    lastAutoReadKeyRef.current = stateKey;

    if (qState.isAnswered) {
      handlePlayTtsSection('objective');
    } else {
      handlePlayTtsSection('all');
    }
  }, [autoPodcastMode, currentQKey, qState?.isAnswered, qState, handlePlayTtsSection]);

  // =========================================================================
  // COMANDO DE VOZ NO CELULAR (Push-to-Talk)
  // =========================================================================
  const toggleMobileVoiceCommand = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('Reconhecimento de voz não suportado neste navegador mobile');
      return;
    }

    if (isListeningVoice && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch (_) {}
      setIsListeningVoice(false);
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'pt-BR';
      rec.continuous = false;
      rec.interimResults = false;

      rec.onstart = () => {
        triggerHaptic(30);
        setIsListeningVoice(true);
        showToast('🎙️ Fale o comando (ex: "Marcar B", "Responder", "Próxima", "Ler em português")...');
      };

      rec.onresult = (event: any) => {
        const transcript = (event.results?.[0]?.[0]?.transcript || '').toLowerCase().trim();
        if (!transcript) return;
        showToast(`🎙️ "${transcript}"`);

        if (transcript.includes('portugu') || transcript.includes('traduz')) {
          if (transcript.includes('explica')) {
            handlePlayTtsSection('explanation', 'pt');
          } else if (transcript.includes('objetivo') || transcript.includes('resumo')) {
            handlePlayTtsSection('objective', 'pt');
          } else {
            handlePlayTtsSection('all', 'pt');
          }
          return;
        }

        if (transcript.includes('ingl') || transcript.includes('original')) {
          handlePlayTtsSection('all', 'en');
          return;
        }

        if (transcript.includes('parar') || transcript.includes('silêncio')) {
          handleStopTts();
          return;
        }

        // Envia para a extensão executar (marcar A-F, enviar, próxima, anterior, etc.)
        sendCommand('VOICE_COMMAND', { transcript }, `🎙️ Executando: "${transcript}"`);
      };

      rec.onend = () => {
        setIsListeningVoice(false);
      };

      rec.onerror = () => {
        setIsListeningVoice(false);
      };

      recognitionRef.current = rec;
      rec.start();
    } catch (e) {
      setIsListeningVoice(false);
    }
  };

  const remoteShareUrl = `${PUBLIC_SHARED_APP_URL}/remote?room=${encodeURIComponent(roomId)}`;
  const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=10&data=${encodeURIComponent(remoteShareUrl)}`;

  const handleCopyShareUrl = () => {
    navigator.clipboard.writeText(remoteShareUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const isTtsActive = audioTarget === 'phone' ? phoneTtsPlaying : Boolean(qState?.tts?.isPlaying);
  const isTtsPausedState = audioTarget === 'phone' ? phoneTtsPaused : Boolean(qState?.tts?.isPaused);

  return (
    <div className="flex-1 bg-slate-950 text-slate-100 flex flex-col min-h-[calc(100vh-3.5rem)] pb-24 select-none">
      {/* Toast Flutuante de Feedback de Comando */}
      {lastCmdFeedback && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-blue-600/95 text-white text-xs font-extrabold shadow-xl border border-blue-400/40 backdrop-blur-md flex items-center gap-2 animate-fade-in">
          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
          <span>{lastCmdFeedback}</span>
        </div>
      )}

      {/* Modal de Zoom de Imagem Médica */}
      {zoomedImage && (
        <div
          onClick={() => setZoomedImage(null)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-4"
        >
          <img
            src={zoomedImage}
            alt="Imagem da Questão"
            className="max-w-full max-h-[82vh] rounded-xl object-contain border border-slate-700 shadow-2xl"
          />
          <button
            onClick={() => setZoomedImage(null)}
            className="mt-4 px-5 py-2.5 rounded-xl bg-slate-800 text-white text-xs font-bold border border-slate-700"
          >
            Fechar Imagem
          </button>
        </div>
      )}

      {/* Modal de Pular para Questão (Q1..Q40) */}
      {showJumpGrid && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-sm text-white flex items-center gap-2">
                <Grid className="w-4 h-4 text-blue-400" />
                <span>Pular para Questão do Bloco</span>
              </h3>
              <button
                onClick={() => setShowJumpGrid(false)}
                className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-400 hover:text-white text-xs font-bold"
              >
                ✕
              </button>
            </div>
            <div className="grid grid-cols-5 sm:grid-cols-8 gap-2 max-h-72 overflow-y-auto pr-1">
              {Array.from({ length: qState?.totalQuestions || 40 }, (_, i) => i + 1).map((num) => {
                const isCurrent = qState?.questionNumber === num;
                return (
                  <button
                    key={num}
                    onClick={() => {
                      sendCommand('JUMP_TO_QUESTION', { questionNumber: num }, `🔢 Pulando para Q${num}`);
                      setShowJumpGrid(false);
                    }}
                    className={`py-2.5 rounded-xl font-extrabold text-xs border transition-all cursor-pointer ${
                      isCurrent
                        ? 'bg-blue-600 border-blue-400 text-white shadow-lg'
                        : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {num}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Modal QR Code de Pareamento */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-4 text-center">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-left">
                <div className="p-2 rounded-xl bg-blue-500/20 text-blue-400">
                  <QrCode className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-sm text-white">Parear Celular & Q-Bank PC</h3>
                  <p className="text-[11px] text-slate-400">Escaneie com a câmera do celular ou digite o código</p>
                </div>
              </div>
              <button
                onClick={() => setShowQrModal(false)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-400 hover:text-white text-xs font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="bg-white p-3.5 rounded-2xl inline-block mx-auto shadow-xl">
              <img src={qrImageUrl} alt="QR Code Controle Remoto" className="w-52 h-52 rounded-lg block" />
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3 space-y-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Código da Sala (Sincronizado com a Extensão)
              </div>
              <div className="flex items-center justify-center gap-2">
                <input
                  type="text"
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                  maxLength={12}
                  className="w-36 text-center font-mono font-black text-lg tracking-widest bg-slate-900 border border-blue-500/40 rounded-xl px-3 py-1.5 text-blue-400 focus:outline-none focus:border-blue-400"
                />
                <button
                  onClick={() => {
                    const clean = roomInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
                    if (clean.length >= 4) {
                      setRoomId(clean);
                      showToast(`🔗 Conectado à sala ${clean}`);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold cursor-pointer"
                >
                  Conectar
                </button>
                <button
                  onClick={() => {
                    const newCode = generateRoomId();
                    setRoomId(newCode);
                    showToast(`🔄 Nova sala: ${newCode}`);
                  }}
                  title="Gerar novo código"
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleCopyShareUrl}
                className="flex-1 py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center justify-center gap-2 border border-slate-700 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copiedLink ? '✅ Link Copiado!' : 'Copiar Link do Celular'}</span>
              </button>
              <button
                onClick={() => setShowQrModal(false)}
                className="py-2.5 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold cursor-pointer"
              >
                Pronto
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOP STATUS BAR: Conexão, Sala, Pacer em Tempo Real e Seletor de Idioma */}
      <div className="bg-slate-900/95 border-b border-slate-800 px-3 sm:px-5 py-2.5 sticky top-14 z-30 backdrop-blur-md">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
          {/* Status de Conexão + Botão Sala/QR */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowQrModal(true)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                desktopOnline
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              }`}
            >
              {desktopOnline ? <Wifi className="w-3.5 h-3.5 text-emerald-400" /> : <WifiOff className="w-3.5 h-3.5 text-amber-400" />}
              <span>{desktopOnline ? `${qState?.siteName || 'Q-Bank'} Online` : 'Parear QR'}</span>
              <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-black/30 text-white">{roomId}</span>
              <QrCode className="w-3.5 h-3.5 opacity-80" />
            </button>

            {/* Cronômetro do Pacer ao vivo no topo do celular */}
            {qState?.pacer && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-800 border border-slate-700 text-xs font-bold">
                <Clock className="w-3.5 h-3.5 text-blue-400" />
                <span className="font-mono text-white">
                  {formatSec(qState.pacer.elapsedCurrentQuestionSec)}
                </span>
                <span
                  className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                    qState.pacer.accumulatedDiffSec <= 0
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-rose-500/20 text-rose-300'
                  }`}
                >
                  {qState.pacer.accumulatedDiffSec > 0 ? '+' : ''}
                  {Math.round(qState.pacer.accumulatedDiffSec)}s
                </span>
                <button
                  onClick={() => sendCommand('PACER_TOGGLE', {}, '⏱️ Pacer Play/Pause')}
                  className="p-1 rounded bg-slate-700 hover:bg-slate-600 text-white cursor-pointer"
                  title="Pausar/Retomar Pacer"
                >
                  {qState.pacer.isRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                </button>
              </div>
            )}
          </div>

          {/* Seletor de Idioma do Texto na Tela do Celular (EN | PT-BR | Bilíngue) */}
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              onClick={() => setDisplayLang('en')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-colors cursor-pointer ${
                displayLang === 'en' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              🇺🇸 EN
            </button>
            <button
              onClick={() => setDisplayLang('pt')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-colors cursor-pointer ${
                displayLang === 'pt' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              🇧🇷 PT-BR
            </button>
            <button
              onClick={() => setDisplayLang('bilingual')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-colors cursor-pointer ${
                displayLang === 'bilingual' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              🌎 EN+PT
            </button>
          </div>
        </div>
      </div>

      {/* BARRA DE ABAS DE MODO DE USO NO CELULAR */}
      <div className="max-w-3xl w-full mx-auto px-3 sm:px-5 pt-3">
        <div className="grid grid-cols-3 gap-1.5 bg-slate-900 p-1.5 rounded-2xl border border-slate-800">
          <button
            onClick={() => setViewMode('reading')}
            className={`py-2 px-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'reading'
                ? 'bg-blue-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Questão Completa</span>
          </button>
          <button
            onClick={() => setViewMode('gamepad')}
            className={`py-2 px-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'gamepad'
                ? 'bg-indigo-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Gamepad2 className="w-3.5 h-3.5" />
            <span>Modo Esteira</span>
          </button>
          <button
            onClick={() => setViewMode('audio')}
            className={`py-2 px-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'audio'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>TTS Bilíngue</span>
          </button>
        </div>
      </div>

      {/* MINI PLAYER RÁPIDO DE TTS BILÍNGUE (Sempre acessível no topo) */}
      <div className="max-w-3xl w-full mx-auto px-3 sm:px-5 pt-2.5">
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setAudioTarget(audioTarget === 'phone' ? 'pc' : 'phone')}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold flex items-center gap-1 border cursor-pointer ${
                audioTarget === 'phone'
                  ? 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                  : 'bg-purple-500/15 border-purple-500/40 text-purple-300'
              }`}
              title="Alternar onde o som do TTS sai: no Celular ou no Computador"
            >
              {audioTarget === 'phone' ? (
                <>
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Som: Celular</span>
                </>
              ) : (
                <>
                  <Monitor className="w-3.5 h-3.5" />
                  <span>Som: PC</span>
                </>
              )}
            </button>

            <button
              onClick={() => handlePlayTtsSection('all', 'en')}
              className="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-extrabold flex items-center gap-1 shadow-xs cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>🇺🇸 Ouvir EN</span>
            </button>

            <button
              onClick={() => handlePlayTtsSection('all', 'pt')}
              className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold flex items-center gap-1 shadow-xs cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>🇧🇷 Ouvir PT-BR</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={handlePrevPhraseTts}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title="Frase Anterior"
            >
              <SkipBack className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleTogglePauseTts}
              className={`p-1.5 rounded-lg font-bold cursor-pointer ${
                isTtsActive && !isTtsPausedState
                  ? 'bg-amber-500 text-slate-950'
                  : 'bg-slate-800 hover:bg-slate-700 text-white'
              }`}
              title="Play / Pause"
            >
              {isTtsActive && !isTtsPausedState ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={handleStopTts}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white cursor-pointer"
              title="Parar Leitura"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleNextPhraseTts}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title="Próxima Frase"
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={toggleMobileVoiceCommand}
              className={`ml-1 px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold flex items-center gap-1 cursor-pointer ${
                isListeningVoice
                  ? 'bg-rose-600 text-white animate-pulse'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
              }`}
              title="Comando de Voz pelo Microfone do Celular"
            >
              {isListeningVoice ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5 text-emerald-400" />}
              <span className="hidden sm:inline">Voz</span>
            </button>
          </div>
        </div>
      </div>

      {/* CONTEÚDO PRINCIPAL */}
      <div className="max-w-3xl w-full mx-auto px-3 sm:px-5 py-3 flex-1 flex flex-col gap-3">
        {/* Card de Pareamento Inicial quando nenhuma questão foi recebida ainda */}
        {!qState ? (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 text-center space-y-5 my-auto">
            <div className="w-14 h-14 rounded-2xl bg-blue-500/15 border border-blue-500/30 text-blue-400 flex items-center justify-center mx-auto">
              <Smartphone className="w-7 h-7" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h2 className="text-lg font-black text-white">
                Controle Remoto Mobile Q-Bank (Sala <span className="text-blue-400 font-mono">{roomId}</span>)
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Abra uma questão no <strong>Qbankly, UWorld ou Amboss</strong> no seu computador com a extensão v3.1 instalada, clique no botão flutuante <strong>📱</strong> na borda direita da tela e escaneie o QR Code (ou digite o código da sala acima).
              </p>
            </div>

            <div className="bg-white p-3.5 rounded-2xl inline-block mx-auto shadow-xl">
              <img src={qrImageUrl} alt="QR Code Sala" className="w-44 h-44 rounded-lg block" />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                onClick={() => setShowQrModal(true)}
                className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold flex items-center gap-2 cursor-pointer"
              >
                <QrCode className="w-4 h-4" />
                <span>Trocar Código da Sala</span>
              </button>
              <button
                onClick={() => sendCommand('REQUEST_SYNC', {}, '🔄 Solicitando sincronização...')}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-2 border border-slate-700 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Sincronizar Agora</span>
              </button>
              <Link
                to="/extensao"
                className="px-4 py-2.5 rounded-xl bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-xs font-extrabold"
              >
                Baixar Extensão v3.1 (.zip)
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* CABEÇALHO DA QUESTÃO ATUAL */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setShowJumpGrid(true)}
                  className="px-3 py-1 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-black text-xs flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <span>
                    Questão {qState.questionNumber || '?'}
                    {qState.totalQuestions ? ` / ${qState.totalQuestions}` : ''}
                  </span>
                  <Grid className="w-3.5 h-3.5 opacity-80" />
                </button>

                {qState.externalId && (
                  <span className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 font-mono text-[11px] font-bold">
                    ID: {qState.externalId}
                  </span>
                )}

                {qState.subject && (
                  <span className="px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[11px] font-bold">
                    {qState.subject}
                  </span>
                )}

                {qState.system && (
                  <span className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[11px] font-bold">
                    {qState.system}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {isTranslatingView && (
                  <span className="text-[11px] font-bold text-emerald-400 animate-pulse">
                    🇧🇷 Traduzindo...
                  </span>
                )}
                <button
                  onClick={() => setFontSize((f) => Math.max(12, f - 1))}
                  className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                  title="Diminuir Fonte"
                >
                  A-
                </button>
                <button
                  onClick={() => setFontSize((f) => Math.min(22, f + 1))}
                  className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                  title="Aumentar Fonte"
                >
                  A+
                </button>
              </div>
            </div>

            {/* ================================================================= */}
            {/* MODO 1: LEITURA & RESOLUÇÃO COMPLETA NA TELA DO CELULAR           */}
            {/* ================================================================= */}
            {viewMode === 'reading' && (
              <div className="space-y-3.5">
                {/* Enunciado Clínico (Stem) */}
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3 shadow-sm">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                      Enunciado Clínico (Clinical Vignette)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handlePlayTtsSection('stem', 'en')}
                        className="px-2 py-1 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3 h-3" />
                        <span>🇺🇸 EN</span>
                      </button>
                      <button
                        onClick={() => handlePlayTtsSection('stem', 'pt')}
                        className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Languages className="w-3 h-3" />
                        <span>🇧🇷 PT</span>
                      </button>
                    </div>
                  </div>

                  {/* Texto do Enunciado em EN, PT-BR ou Bilíngue */}
                  {displayLang === 'en' && (
                    <div
                      style={{ fontSize: `${fontSize}px` }}
                      className="text-slate-100 leading-relaxed whitespace-pre-line font-normal"
                    >
                      {qState.stemText || 'Aguardando enunciado da questão...'}
                    </div>
                  )}

                  {displayLang === 'pt' && (
                    <div
                      style={{ fontSize: `${fontSize}px` }}
                      className="text-emerald-100 leading-relaxed whitespace-pre-line font-normal"
                    >
                      {currentTranslation?.stem ||
                        (isTranslatingView ? '🇧🇷 Traduzindo enunciado para Português...' : qState.stemText)}
                    </div>
                  )}

                  {displayLang === 'bilingual' && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
                        <div className="text-[10px] font-extrabold text-blue-400 uppercase mb-1">
                          🇺🇸 Original (English)
                        </div>
                        <div
                          style={{ fontSize: `${fontSize - 1}px` }}
                          className="text-slate-200 leading-relaxed whitespace-pre-line"
                        >
                          {qState.stemText}
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/30">
                        <div className="text-[10px] font-extrabold text-emerald-400 uppercase mb-1">
                          🇧🇷 Tradução (Português)
                        </div>
                        <div
                          style={{ fontSize: `${fontSize - 1}px` }}
                          className="text-emerald-100 leading-relaxed whitespace-pre-line"
                        >
                          {currentTranslation?.stem ||
                            (isTranslatingView ? 'Traduzindo...' : qState.stemText)}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Imagens do Enunciado (Exames, ECG, Raio-X, Lesões) */}
                  {qState.questionImages && qState.questionImages.length > 0 && (
                    <div className="pt-2 space-y-2">
                      <div className="text-[11px] font-bold text-slate-400">
                        🖼️ Mídias da Questão (Toque para ampliar):
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {qState.questionImages.map((imgUrl, idx) => (
                          <div
                            key={idx}
                            onClick={() => setZoomedImage(imgUrl)}
                            className="relative group rounded-xl overflow-hidden border border-slate-700 bg-slate-950 cursor-pointer"
                          >
                            <img
                              src={imgUrl}
                              alt={`Mídia ${idx + 1}`}
                              className="w-full max-h-60 object-contain mx-auto"
                            />
                            <div className="absolute bottom-2 right-2 px-2 py-1 rounded-lg bg-black/70 text-white text-[10px] font-bold flex items-center gap-1">
                              <ZoomIn className="w-3 h-3" />
                              <span>Ampliar</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Alternativas Interativas (A - F) */}
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                      Alternativas ({qState.choices?.length || 0})
                    </span>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={oneTapSubmit}
                          onChange={(e) => setOneTapSubmit(e.target.checked)}
                          className="rounded border-slate-700 text-blue-600 focus:ring-0"
                        />
                        <span>1-Toque já Responde</span>
                      </label>
                      <button
                        onClick={() => handlePlayTtsSection('choices', ttsLang)}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3 h-3 text-blue-400" />
                        <span>Ouvir Opções</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {(qState.choices || []).map((choice) => {
                      const ptChoiceText = currentTranslation?.choices?.[choice.letter];
                      const isSelected = choice.isSelected || qState.selectedChoice === choice.letter;
                      const isCorrect = choice.isCorrect || (qState.isAnswered && qState.correctChoice === choice.letter);
                      const isWrongSelected = qState.isAnswered && isSelected && !isCorrect;

                      let cardStyle = 'bg-slate-950/80 border-slate-800 hover:border-slate-700 text-slate-100';
                      let badgeStyle = 'bg-slate-800 text-slate-200 border-slate-700';

                      if (isCorrect) {
                        cardStyle = 'bg-emerald-950/40 border-emerald-500/60 text-emerald-100 shadow-md';
                        badgeStyle = 'bg-emerald-500 text-slate-950 border-emerald-400';
                      } else if (isWrongSelected) {
                        cardStyle = 'bg-rose-950/40 border-rose-500/60 text-rose-100';
                        badgeStyle = 'bg-rose-500 text-white border-rose-400';
                      } else if (isSelected) {
                        cardStyle = 'bg-blue-950/50 border-blue-500 text-white shadow-md';
                        badgeStyle = 'bg-blue-600 text-white border-blue-400';
                      }

                      return (
                        <div
                          key={choice.letter}
                          className={`rounded-2xl border p-3 sm:p-3.5 transition-all flex items-start gap-3 ${cardStyle} ${
                            choice.isStruck ? 'opacity-45' : ''
                          }`}
                        >
                          {/* Área clicável principal para selecionar a alternativa */}
                          <button
                            onClick={() =>
                              sendCommand(
                                'SELECT_CHOICE',
                                { letter: choice.letter, submitImmediate: oneTapSubmit },
                                oneTapSubmit
                                  ? `✅ Alternativa ${choice.letter} enviada!`
                                  : `🔘 Alternativa ${choice.letter} selecionada`
                              )
                            }
                            className="flex-1 flex items-start gap-3 text-left cursor-pointer"
                          >
                            <span
                              className={`w-8 h-8 rounded-xl font-black text-sm flex items-center justify-center flex-shrink-0 border ${badgeStyle}`}
                            >
                              {choice.letter}
                            </span>

                            <div className="flex-1 space-y-1">
                              {(displayLang === 'en' || displayLang === 'bilingual') && (
                                <div
                                  style={{ fontSize: `${fontSize}px` }}
                                  className={`font-medium leading-snug ${choice.isStruck ? 'line-through' : ''}`}
                                >
                                  {choice.text}
                                </div>
                              )}
                              {(displayLang === 'pt' || displayLang === 'bilingual') && (
                                <div
                                  style={{ fontSize: `${displayLang === 'bilingual' ? fontSize - 2 : fontSize}px` }}
                                  className={`leading-snug ${
                                    displayLang === 'bilingual' ? 'text-emerald-300' : 'text-emerald-100 font-medium'
                                  } ${choice.isStruck ? 'line-through' : ''}`}
                                >
                                  {ptChoiceText || choice.text}
                                </div>
                              )}

                              {/* Badges de Correção e Estatística Global */}
                              {(qState.isAnswered || choice.percentage) && (
                                <div className="flex items-center gap-2 pt-1 flex-wrap">
                                  {isCorrect && (
                                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 text-[10px] font-extrabold">
                                      ✓ CORRETA
                                    </span>
                                  )}
                                  {isSelected && (
                                    <span className="px-2 py-0.5 rounded-md bg-blue-500/20 text-blue-300 text-[10px] font-extrabold">
                                      • SUA ESCOLHA
                                    </span>
                                  )}
                                  {choice.percentage && (
                                    <span className="text-[11px] font-mono font-bold text-slate-400">
                                      {choice.percentage} escolheram
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </button>

                          {/* Botão para Riscar / Eliminar Alternativa */}
                          <button
                            onClick={() =>
                              sendCommand('STRIKE_CHOICE', { letter: choice.letter }, `✂️ Riscar opção ${choice.letter}`)
                            }
                            className={`p-2 rounded-xl border text-xs flex-shrink-0 cursor-pointer ${
                              choice.isStruck
                                ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                            }`}
                            title="Riscar / Eliminar alternativa"
                          >
                            <Scissors className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Botão Gigante de Confirmar e Responder (Submit) */}
                  {!qState.isAnswered && (
                    <button
                      onClick={() => sendCommand('SUBMIT', {}, '✅ Resposta Enviada (Submit)!')}
                      className="w-full py-4 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 active:scale-99 text-white font-black text-sm shadow-lg flex items-center justify-center gap-2 transition-all cursor-pointer mt-2"
                    >
                      <Send className="w-4 h-4" />
                      <span>
                        CONFIRMAR E RESPONDER {qState.selectedChoice ? `(${qState.selectedChoice})` : '(SUBMIT)'}
                      </span>
                    </button>
                  )}
                </div>

                {/* BANNER DE RESULTADO + EDUCATIONAL OBJECTIVE + EXPLICAÇÃO COMPLETA */}
                {qState.isAnswered && (
                  <div className="space-y-3.5">
                    {/* Banner de Resultado */}
                    <div
                      className={`rounded-2xl p-4 border flex items-center justify-between gap-3 ${
                        qState.isCorrect === true
                          ? 'bg-emerald-950/40 border-emerald-500/50 text-emerald-200'
                          : qState.isCorrect === false
                          ? 'bg-rose-950/40 border-rose-500/50 text-rose-200'
                          : 'bg-blue-950/40 border-blue-500/50 text-blue-200'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        {qState.isCorrect === true ? (
                          <CheckCircle2 className="w-7 h-7 text-emerald-400 flex-shrink-0" />
                        ) : qState.isCorrect === false ? (
                          <XCircle className="w-7 h-7 text-rose-400 flex-shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-7 h-7 text-blue-400 flex-shrink-0" />
                        )}
                        <div>
                          <div className="font-black text-sm">
                            {qState.isCorrect === true
                              ? 'Você Acertou esta Questão!'
                              : qState.isCorrect === false
                              ? 'Questão Incorreta — Revise o Objetivo!'
                              : 'Questão Respondida'}
                          </div>
                          <div className="text-xs opacity-85">
                            Sua resposta: <strong>{qState.selectedChoice || '—'}</strong> • Gabarito Oficial:{' '}
                            <strong>{qState.correctChoice || '—'}</strong>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handlePlayTtsSection('objective', 'pt')}
                          className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-sm cursor-pointer"
                        >
                          <Languages className="w-3.5 h-3.5" />
                          <span>Ouvir Resumo PT</span>
                        </button>
                      </div>
                    </div>

                    {/* Educational Objective / Bottom Line */}
                    {qState.educationalObjective && (
                      <div className="bg-amber-950/25 border border-amber-500/40 rounded-2xl p-4 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                            <Sparkles className="w-4 h-4" />
                            <span>Educational Objective / Bottom Line</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => handlePlayTtsSection('objective', 'en')}
                              className="px-2 py-1 rounded-lg bg-amber-500/20 text-amber-200 text-[11px] font-bold cursor-pointer"
                            >
                              🇺🇸 Ouvir EN
                            </button>
                            <button
                              onClick={() => handlePlayTtsSection('objective', 'pt')}
                              className="px-2 py-1 rounded-lg bg-emerald-500/25 text-emerald-200 text-[11px] font-bold cursor-pointer"
                            >
                              🇧🇷 Ouvir PT
                            </button>
                          </div>
                        </div>

                        {(displayLang === 'en' || displayLang === 'bilingual') && (
                          <p style={{ fontSize: `${fontSize}px` }} className="text-amber-100 leading-relaxed font-medium">
                            {qState.educationalObjective}
                          </p>
                        )}
                        {(displayLang === 'pt' || displayLang === 'bilingual') && (
                          <p
                            style={{ fontSize: `${fontSize}px` }}
                            className="text-emerald-200 leading-relaxed font-medium border-t border-amber-500/20 pt-2"
                          >
                            {currentTranslation?.objective ||
                              (isTranslatingView ? '🇧🇷 Traduzindo objetivo educacional...' : qState.educationalObjective)}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Explicação Completa */}
                    {qState.explanationText && (
                      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                          <span className="text-xs font-extrabold uppercase tracking-wider text-slate-400">
                            Explicação Completa (Explanation)
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => handlePlayTtsSection('explanation', 'en')}
                              className="px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-300 text-[11px] font-bold cursor-pointer"
                            >
                              🇺🇸 Ouvir EN
                            </button>
                            <button
                              onClick={() => handlePlayTtsSection('explanation', 'pt')}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 text-[11px] font-bold cursor-pointer"
                            >
                              🇧🇷 Ouvir PT
                            </button>
                          </div>
                        </div>

                        {(displayLang === 'en' || displayLang === 'bilingual') && (
                          <div
                            style={{ fontSize: `${fontSize}px` }}
                            className="text-slate-200 leading-relaxed whitespace-pre-line"
                          >
                            {qState.explanationText}
                          </div>
                        )}

                        {(displayLang === 'pt' || displayLang === 'bilingual') && (
                          <div
                            style={{ fontSize: `${fontSize}px` }}
                            className={`text-emerald-100 leading-relaxed whitespace-pre-line ${
                              displayLang === 'bilingual' ? 'border-t border-slate-800 pt-3 mt-3' : ''
                            }`}
                          >
                            {currentTranslation?.explanation ||
                              (isTranslatingView ? '🇧🇷 Traduzindo explicação completa...' : qState.explanationText)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ================================================================= */}
            {/* MODO 2: MODO ESTEIRA / GAMEPAD (BOTÕES GIGANTES P/ 1 MÃO)         */}
            {/* ================================================================= */}
            {viewMode === 'gamepad' && (
              <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-black text-white">🏃 Modo Esteira / Controle Rápido</h3>
                    <p className="text-[11px] text-slate-400">
                      Botões gigantes com vibração tátil para controlar o Q-Bank à distância sem olhar fixamente
                    </p>
                  </div>
                  <button
                    onClick={toggleMobileVoiceCommand}
                    className={`px-3.5 py-2 rounded-xl font-extrabold text-xs flex items-center gap-1.5 cursor-pointer ${
                      isListeningVoice
                        ? 'bg-rose-600 text-white animate-pulse'
                        : 'bg-emerald-600 text-white'
                    }`}
                  >
                    <Mic className="w-4 h-4" />
                    <span>{isListeningVoice ? 'Ouvindo...' : 'Comando de Voz'}</span>
                  </button>
                </div>

                {/* Grade Gigante de Alternativas A - F */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {(qState.choices?.length
                    ? qState.choices
                    : ['A', 'B', 'C', 'D', 'E', 'F'].map((l) => ({
                        letter: l,
                        text: `Alternativa ${l}`,
                        isSelected: false,
                        isCorrect: false,
                        isStruck: false
                      }))
                  ).map((c) => {
                    const isSelected = c.isSelected || qState.selectedChoice === c.letter;
                    const isCorrect = c.isCorrect || (qState.isAnswered && qState.correctChoice === c.letter);
                    return (
                      <button
                        key={c.letter}
                        onClick={() =>
                          sendCommand(
                            'SELECT_CHOICE',
                            { letter: c.letter, submitImmediate: oneTapSubmit },
                            `🔘 Letra ${c.letter}`
                          )
                        }
                        className={`h-24 rounded-2xl font-black text-3xl flex flex-col items-center justify-center border-2 transition-all active:scale-95 cursor-pointer ${
                          isCorrect
                            ? 'bg-emerald-600 border-emerald-400 text-white shadow-lg'
                            : isSelected
                            ? 'bg-blue-600 border-blue-400 text-white shadow-lg'
                            : 'bg-slate-950 border-slate-800 text-slate-200 hover:border-slate-700'
                        }`}
                      >
                        <span>{c.letter}</span>
                        <span className="text-[10px] font-bold opacity-75 px-2 truncate max-w-full">
                          {c.text?.slice(0, 22)}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Botão Gigante Submit */}
                <button
                  onClick={() => sendCommand('SUBMIT', {}, '✅ Resposta Confirmada!')}
                  className="w-full py-5 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 active:scale-98 text-white font-black text-base shadow-xl flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Send className="w-5 h-5" />
                  <span>CONFIRMAR RESPOSTA (SUBMIT)</span>
                </button>

                {/* Botões Gigantes de TTS Bilíngue */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => handlePlayTtsSection(qState.isAnswered ? 'objective' : 'all', 'en')}
                    className="py-4 rounded-2xl bg-blue-950/60 border border-blue-500/40 text-blue-200 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Volume2 className="w-4 h-4" />
                    <span>🇺🇸 Ler em Inglês</span>
                  </button>
                  <button
                    onClick={() => handlePlayTtsSection(qState.isAnswered ? 'objective' : 'all', 'pt')}
                    className="py-4 rounded-2xl bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Languages className="w-4 h-4" />
                    <span>🇧🇷 Ler em Português</span>
                  </button>
                </div>

                {/* Botões Gigantes Anterior / Próxima */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => sendCommand('PREV', {}, '⏮️ Questão Anterior')}
                    className="py-5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-white font-black text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ChevronLeft className="w-5 h-5" />
                    <span>ANTERIOR</span>
                  </button>
                  <button
                    onClick={() => sendCommand('NEXT', {}, '⏭️ Próxima Questão')}
                    className="py-5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-white font-black text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>PRÓXIMA</span>
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>
              </div>
            )}

            {/* ================================================================= */}
            {/* MODO 3: ESTÚDIO TTS BILÍNGUE (EN & PT-BR) & PODCAST HANDS-FREE    */}
            {/* ================================================================= */}
            {viewMode === 'audio' && (
              <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-black text-white flex items-center gap-2">
                      <Headphones className="w-4 h-4 text-emerald-400" />
                      <span>Estúdio TTS Bilíngue (Original EN + Tradução PT-BR)</span>
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Ouça no fone Bluetooth do celular ou direto nas caixas de som do computador
                    </p>
                  </div>

                  {/* Modo Podcast Hands-Free */}
                  <button
                    onClick={() => setAutoPodcastMode((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      autoPodcastMode
                        ? 'bg-emerald-600 border-emerald-400 text-white'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {autoPodcastMode ? '🎧 Auto-Podcast: ATIVO' : '🎧 Ativar Auto-Podcast'}
                  </button>
                </div>

                {/* Escolha de Onde Sai o Áudio: Celular vs Computador */}
                <div className="space-y-1.5">
                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                    1. Onde reproduzir a voz do TTS?
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      onClick={() => setAudioTarget('phone')}
                      className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                        audioTarget === 'phone'
                          ? 'bg-blue-600/20 border-blue-500 text-white'
                          : 'bg-slate-950 border-slate-800 text-slate-400'
                      }`}
                    >
                      <div className="font-extrabold text-xs flex items-center gap-1.5">
                        <Smartphone className="w-4 h-4 text-blue-400" />
                        <span>No Celular (Fone Bluetooth)</span>
                      </div>
                      <p className="text-[10px] opacity-80 mt-0.5">
                        Ideal para caminhar pela casa ou esteira com fone conectado ao celular
                      </p>
                    </button>

                    <button
                      onClick={() => setAudioTarget('pc')}
                      className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                        audioTarget === 'pc'
                          ? 'bg-purple-600/20 border-purple-500 text-white'
                          : 'bg-slate-950 border-slate-800 text-slate-400'
                      }`}
                    >
                      <div className="font-extrabold text-xs flex items-center gap-1.5">
                        <Monitor className="w-4 h-4 text-purple-400" />
                        <span>No Computador (Q-Bank)</span>
                      </div>
                      <p className="text-[10px] opacity-80 mt-0.5">
                        Dispara a leitura na aba do Chrome no PC com destaque palavra por palavra
                      </p>
                    </button>
                  </div>
                </div>

                {/* Botões de Leitura por Seção em Inglês Original (EN) */}
                <div className="space-y-2">
                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-blue-400">
                    🇺🇸 Ouvir no Original em Inglês (EN-US)
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <button
                      onClick={() => handlePlayTtsSection('all', 'en')}
                      className="py-3 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs cursor-pointer"
                    >
                      ▶️ Questão Completa (EN)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('stem', 'en')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-200 font-bold text-xs cursor-pointer"
                    >
                      ▶️ Só Enunciado (EN)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('choices', 'en')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-200 font-bold text-xs cursor-pointer"
                    >
                      ▶️ Só Alternativas (EN)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('objective', 'en')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-200 font-bold text-xs cursor-pointer"
                    >
                      🎯 Educational Objective (EN)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('explanation', 'en')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-200 font-bold text-xs cursor-pointer col-span-2 sm:col-span-2"
                    >
                      📚 Explicação Completa em Inglês (EN)
                    </button>
                  </div>
                </div>

                {/* Botões de Leitura por Seção Traduzidos para Português (PT-BR) */}
                <div className="space-y-2">
                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-400">
                    🇧🇷 Ouvir Traduzido para Português (PT-BR)
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <button
                      onClick={() => handlePlayTtsSection('all', 'pt')}
                      className="py-3 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs cursor-pointer"
                    >
                      ▶️ Questão Completa (PT-BR)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('stem', 'pt')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-200 font-bold text-xs cursor-pointer"
                    >
                      ▶️ Só Enunciado (PT-BR)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('choices', 'pt')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-200 font-bold text-xs cursor-pointer"
                    >
                      ▶️ Só Alternativas (PT-BR)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('objective', 'pt')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-200 font-bold text-xs cursor-pointer"
                    >
                      🎯 Objetivo Educacional (PT-BR)
                    </button>
                    <button
                      onClick={() => handlePlayTtsSection('explanation', 'pt')}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-200 font-bold text-xs cursor-pointer col-span-2 sm:col-span-2"
                    >
                      📚 Explicação Completa em Português (PT-BR)
                    </button>
                  </div>
                </div>

                {/* Seletor de Vozes do Navegador (EN & PT-BR) + Velocidade + Frase Atual */}
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                    <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Volume1 className="w-4 h-4 text-blue-400" />
                      <span>Vozes do Navegador (Escolha vozes Neurais / Google / Microsoft)</span>
                    </span>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={voicePrefs.showAllVoices}
                          onChange={(e) => updateVoicePrefs({ showAllVoices: e.target.checked })}
                          className="rounded border-slate-700"
                        />
                        <span>Mostrar todas</span>
                      </label>
                      <button
                        onClick={refreshVoices}
                        className="text-[11px] text-blue-400 hover:text-blue-300 font-semibold cursor-pointer"
                      >
                        Atualizar lista
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-semibold text-blue-300">Voz em Inglês (Original)</label>
                        <button
                          onClick={() => testVoice('en')}
                          className="text-[11px] font-bold text-blue-400 hover:text-blue-300 cursor-pointer"
                        >
                          Testar EN
                        </button>
                      </div>
                      <select
                        value={voicePrefs.enVoiceURI}
                        onChange={(e) => updateVoicePrefs({ enVoiceURI: e.target.value })}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                      >
                        <option value="">Automática (Melhor voz EN disponível)</option>
                        {enVoices.map((v) => (
                          <option key={`${v.voiceURI}_${v.name}`} value={v.voiceURI}>
                            {formatVoiceLabel(v)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-semibold text-emerald-300">Voz em Português (PT-BR)</label>
                        <button
                          onClick={() => testVoice('pt')}
                          className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                        >
                          Testar PT
                        </button>
                      </div>
                      <select
                        value={voicePrefs.ptVoiceURI}
                        onChange={(e) => updateVoicePrefs({ ptVoiceURI: e.target.value })}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                      >
                        <option value="">Automática (Melhor voz PT-BR disponível)</option>
                        {ptVoices.map((v) => (
                          <option key={`${v.voiceURI}_${v.name}`} value={v.voiceURI}>
                            {formatVoiceLabel(v)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-xs font-bold text-slate-400 flex items-center gap-1.5">
                      <Sliders className="w-3.5 h-3.5 text-blue-400" />
                      <span>Velocidade da Voz:</span>
                    </span>
                    <div className="flex items-center gap-1 flex-wrap">
                      {[0.85, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0].map((spd) => (
                        <button
                          key={spd}
                          onClick={() => setTtsRate(spd)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer ${
                            ttsRate === spd ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {spd}x
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Legenda da Frase Atual */}
                  {(phoneTtsPlaying || qState.tts?.isPlaying) && (
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-200">
                      <div className="text-[10px] font-bold text-blue-400 uppercase mb-0.5">
                        Lendo frase{' '}
                        {audioTarget === 'phone'
                          ? `${phoneTtsIdx + 1} de ${phoneTtsPhrases.length}`
                          : `${(qState.tts?.currentPhraseIdx || 0) + 1} de ${qState.tts?.totalPhrases || 1}`}
                      </div>
                      <div className="italic">
                        {audioTarget === 'phone'
                          ? phoneTtsPhrases[phoneTtsIdx]
                          : qState.tts?.currentPhraseText}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* BARRA DE FERRAMENTAS EXTRAS DO Q-BANK (Favoritar, +Fila, Flashcard, Nota, Pacer) */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  onClick={() => sendCommand('TOGGLE_FAVORITE', {}, '⭐ Questão Favoritada/Marcada no Q-Bank')}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Star className="w-3.5 h-3.5" />
                  <span>Favoritar</span>
                </button>

                <button
                  onClick={() => sendCommand('ADD_TO_QUEUE', {}, '📌 Adicionada à Fila de Sessão!')}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>+Fila</span>
                </button>

                <button
                  onClick={() => sendCommand('CREATE_FLASHCARD', {}, '⚡ Gerador de Flashcard aberto no PC!')}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Criar Flashcard</span>
                </button>

                <button
                  onClick={() => sendCommand('CREATE_NOTE', {}, '📝 Criador de Nota aberto no PC!')}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-purple-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Criar Nota</span>
                </button>

                <button
                  onClick={() => sendCommand('REVEAL_HIDDEN', {}, '🔍 Elementos ocultos revelados!')}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Revelar</span>
                </button>
              </div>

              {qState.pacer && (
                <button
                  onClick={() => sendCommand('PACER_RESET_ACCUMULATED', {}, '⏱️ Saldo do Pacer zerado!')}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Zerar Saldo Pacer</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* DOCK INFERIOR FIXO NO CELULAR (Anterior | Responder | Próxima | TTS) */}
      <div className="fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 border-t border-slate-800 px-3 py-2.5 backdrop-blur-md">
        <div className="max-w-3xl mx-auto grid grid-cols-4 gap-2">
          <button
            onClick={() => sendCommand('PREV', {}, '⏮️ Questão Anterior')}
            className="py-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-extrabold text-xs flex items-center justify-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Anterior</span>
          </button>

          <button
            onClick={() => sendCommand('SUBMIT', {}, '✅ Resposta Enviada!')}
            className="py-3 rounded-xl bg-blue-600 hover:bg-blue-500 active:scale-95 text-white font-black text-xs flex items-center justify-center gap-1.5 shadow-md cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Responder</span>
          </button>

          <button
            onClick={() =>
              handlePlayTtsSection(qState?.isAnswered ? 'objective' : 'all', displayLang === 'pt' ? 'pt' : ttsLang)
            }
            className="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-extrabold text-xs flex items-center justify-center gap-1 cursor-pointer"
          >
            <Volume2 className="w-4 h-4" />
            <span>Ouvir {displayLang === 'pt' || ttsLang === 'pt' ? 'PT' : 'EN'}</span>
          </button>

          <button
            onClick={() => sendCommand('NEXT', {}, '⏭️ Próxima Questão')}
            className="py-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-white font-extrabold text-xs flex items-center justify-center gap-1 cursor-pointer"
          >
            <span>Próxima</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
