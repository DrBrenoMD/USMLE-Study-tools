import { useState, useEffect, useRef, useCallback } from 'react';

// =========================================================================
// Mapeador Universal de Controle Bluetooth (VR-Box, Gamepad, Teclado HID & Media Keys)
// Suporta simultaneamente:
// 1. Gamepad API (VR-Box Modo Jogo @+B e Modo VR @+C: joystick + botões A/B/C/D/Gatilhos)
// 2. Keyboard HID (VR-Box Modo Música @+A, Selfie @+D, Teclado, Passador de Slides)
// 3. Modo "Aprender Botão" interativo com captura ao vivo e debounce para corrida
// =========================================================================

export type ControllerActionId =
  | 'playPause'
  | 'choiceNext'
  | 'choicePrev'
  | 'confirmChoice'
  | 'repeatStem'
  | 'repeatChoices'
  | 'readExplanation'
  | 'nextQuestion'
  | 'prevQuestion'
  | 'toggleLanguage'
  | 'prevSentence'
  | 'toggleFlag';

export interface ControllerActionMeta {
  id: ControllerActionId;
  label: string;
  shortDesc: string;
}

export const CONTROLLER_ACTIONS: ControllerActionMeta[] = [
  { id: 'playPause', label: 'Play / Pausar Narração', shortDesc: 'Inicia, pausa ou retoma a leitura atual' },
  { id: 'choiceNext', label: 'Próxima Alternativa (A → E)', shortDesc: 'Avança o foco entre A, B, C, D, E e lê a opção em voz alta' },
  { id: 'choicePrev', label: 'Alternativa Anterior (E → A)', shortDesc: 'Volta o foco para a alternativa anterior e lê em voz alta' },
  { id: 'confirmChoice', label: 'Confirmar Resposta (Submit)', shortDesc: 'Envia a alternativa focada e anuncia se acertou + gabarito' },
  { id: 'repeatStem', label: 'Repetir Enunciado', shortDesc: 'Recomeça a narração do caso clínico' },
  { id: 'repeatChoices', label: 'Ler Todas as Alternativas', shortDesc: 'Lê sequencialmente todas as opções A até E' },
  { id: 'readExplanation', label: 'Ouvir Explicação / Objetivo', shortDesc: 'Lê o Educational Objective e a explicação oficial' },
  { id: 'nextQuestion', label: 'Próxima Questão', shortDesc: 'Avança para a próxima questão do arquivo .MD' },
  { id: 'prevQuestion', label: 'Questão Anterior', shortDesc: 'Retorna para a questão anterior' },
  { id: 'toggleLanguage', label: 'Alternar EN ↔ PT-BR', shortDesc: 'Troca o idioma da narração entre Inglês e Português' },
  { id: 'prevSentence', label: 'Voltar 1 Frase', shortDesc: 'Repete a frase anterior caso tenha perdido um detalhe correndo' },
  { id: 'toggleFlag', label: 'Sinalizar p/ Revisar Depois', shortDesc: 'Marca/desmarca a questão atual na lista de revisão' }
];

// Mapa: ação -> lista de códigos de entrada (ex: 'key:Enter', 'gp:btn:0', 'gp:axis:1:+')
export type ControllerMapping = Record<ControllerActionId, string[]>;

export type ControllerPresetId = 'vrbox_game' | 'vrbox_music' | 'keyboard_default';

export const CONTROLLER_PRESETS: Record<ControllerPresetId, { name: string; subtitle: string; mapping: ControllerMapping }> = {
  vrbox_game: {
    name: 'VR-Box Modo Jogo (@ + B)',
    subtitle: 'Joystick escolhe A–E e muda questão · Botões confirmam, repetem e trocam EN/PT',
    mapping: {
      playPause: ['gp:btn:3', 'gp:btn:9', 'key:Space', 'key:MediaPlayPause'],
      choiceNext: ['gp:axis:1:+', 'gp:btn:13', 'key:ArrowDown', 'key:KeyS'],
      choicePrev: ['gp:axis:1:-', 'gp:btn:12', 'key:ArrowUp', 'key:KeyW'],
      confirmChoice: ['gp:btn:0', 'gp:btn:6', 'gp:btn:7', 'key:Enter'],
      repeatStem: ['gp:btn:1', 'key:KeyR'],
      repeatChoices: ['gp:btn:2', 'key:KeyO'],
      readExplanation: ['gp:btn:4', 'key:KeyE'],
      nextQuestion: ['gp:axis:0:+', 'gp:btn:15', 'key:ArrowRight', 'key:KeyD', 'key:MediaTrackNext'],
      prevQuestion: ['gp:axis:0:-', 'gp:btn:14', 'key:ArrowLeft', 'key:KeyA', 'key:MediaTrackPrevious'],
      toggleLanguage: ['gp:btn:5', 'key:KeyL'],
      prevSentence: ['gp:btn:8', 'key:Backspace'],
      toggleFlag: ['gp:btn:10', 'key:KeyF']
    }
  },
  vrbox_music: {
    name: 'VR-Box Modo Música / Bolso (@ + A)',
    subtitle: 'Usa teclas de mídia, setas e volume do controle — funciona melhor com tela bloqueada',
    mapping: {
      playPause: ['key:MediaPlayPause', 'key:Space', 'key:KeyP'],
      choiceNext: ['key:ArrowDown', 'key:AudioVolumeDown', 'key:PageDown'],
      choicePrev: ['key:ArrowUp', 'key:AudioVolumeUp', 'key:PageUp'],
      confirmChoice: ['key:Enter', 'key:NumpadEnter', 'key:KeyC'],
      repeatStem: ['key:Escape', 'key:Backspace', 'key:KeyR'],
      repeatChoices: ['key:KeyO', 'key:Tab'],
      readExplanation: ['key:KeyE', 'key:KeyX'],
      nextQuestion: ['key:ArrowRight', 'key:MediaTrackNext'],
      prevQuestion: ['key:ArrowLeft', 'key:MediaTrackPrevious'],
      toggleLanguage: ['key:KeyL', 'key:KeyT'],
      prevSentence: ['key:KeyB'],
      toggleFlag: ['key:KeyF']
    }
  },
  keyboard_default: {
    name: 'Teclado / Passador de Slides',
    subtitle: 'Atalhos diretos para desktop, notebook ou controles HID genéricos',
    mapping: {
      playPause: ['key:Space', 'key:MediaPlayPause'],
      choiceNext: ['key:ArrowDown', 'key:KeyJ'],
      choicePrev: ['key:ArrowUp', 'key:KeyK'],
      confirmChoice: ['key:Enter'],
      repeatStem: ['key:KeyR'],
      repeatChoices: ['key:KeyO'],
      readExplanation: ['key:KeyE'],
      nextQuestion: ['key:ArrowRight', 'key:KeyN'],
      prevQuestion: ['key:ArrowLeft', 'key:KeyP'],
      toggleLanguage: ['key:KeyL'],
      prevSentence: ['key:Backspace'],
      toggleFlag: ['key:KeyF']
    }
  }
};

const MAPPING_STORAGE_KEY = 'usmle_vrbox_controller_mapping_v1';

function loadSavedMapping(): ControllerMapping {
  try {
    const raw = localStorage.getItem(MAPPING_STORAGE_KEY);
    if (!raw) return CONTROLLER_PRESETS.vrbox_game.mapping;
    const parsed = JSON.parse(raw);
    const merged: ControllerMapping = { ...CONTROLLER_PRESETS.vrbox_game.mapping };
    for (const action of CONTROLLER_ACTIONS) {
      if (Array.isArray(parsed[action.id])) {
        merged[action.id] = parsed[action.id].filter((x: any) => typeof x === 'string');
      }
    }
    return merged;
  } catch {
    return CONTROLLER_PRESETS.vrbox_game.mapping;
  }
}

export function formatInputCodeLabel(code: string): string {
  if (!code) return '—';
  if (code.startsWith('gp:btn:')) {
    const idx = code.replace('gp:btn:', '');
    return `Gamepad Botão ${idx}`;
  }
  if (code.startsWith('gp:axis:')) {
    const parts = code.split(':');
    const axis = parts[2];
    const dir = parts[3];
    if (axis === '0') return dir === '+' ? 'Joystick Direita' : 'Joystick Esquerda';
    if (axis === '1') return dir === '+' ? 'Joystick Baixo' : 'Joystick Cima';
    return `Eixo ${axis} (${dir})`;
  }
  if (code.startsWith('key:')) {
    const raw = code.replace('key:', '');
    const map: Record<string, string> = {
      ArrowUp: 'Seta Cima',
      ArrowDown: 'Seta Baixo',
      ArrowLeft: 'Seta Esquerda',
      ArrowRight: 'Seta Direita',
      Enter: 'Enter / OK',
      Space: 'Espaço',
      Backspace: 'Voltar (Backspace)',
      Escape: 'Esc / Voltar',
      MediaPlayPause: 'Mídia Play/Pause',
      MediaTrackNext: 'Mídia Próxima',
      MediaTrackPrevious: 'Mídia Anterior',
      AudioVolumeUp: 'Volume +',
      AudioVolumeDown: 'Volume -'
    };
    return map[raw] || raw.replace(/^Key/, '');
  }
  return code;
}

export interface RawSignalLogItem {
  code: string;
  label: string;
  source: 'gamepad' | 'keyboard';
  matchedAction?: ControllerActionId;
  timestamp: number;
}

interface UseBluetoothControllerOptions {
  enabled: boolean;
  onAction: (action: ControllerActionId, rawCode: string) => void;
}

export function useBluetoothController({ enabled, onAction }: UseBluetoothControllerOptions) {
  const [mapping, setMapping] = useState<ControllerMapping>(loadSavedMapping);
  const [capturingAction, setCapturingAction] = useState<ControllerActionId | null>(null);
  const [connectedGamepads, setConnectedGamepads] = useState<string[]>([]);
  const [recentSignals, setRecentSignals] = useState<RawSignalLogItem[]>([]);

  const mappingRef = useRef(mapping);
  const capturingRef = useRef(capturingAction);
  const onActionRef = useRef(onAction);
  const lastTriggerAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    mappingRef.current = mapping;
  }, [mapping]);

  useEffect(() => {
    capturingRef.current = capturingAction;
  }, [capturingAction]);

  useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  const persistMapping = useCallback((next: ControllerMapping) => {
    setMapping(next);
    try {
      localStorage.setItem(MAPPING_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }, []);

  const applyPreset = useCallback(
    (presetId: ControllerPresetId) => {
      const preset = CONTROLLER_PRESETS[presetId];
      if (!preset) return;
      persistMapping(JSON.parse(JSON.stringify(preset.mapping)));
    },
    [persistMapping]
  );

  const assignBinding = useCallback(
    (actionId: ControllerActionId, code: string) => {
      const next: ControllerMapping = { ...mappingRef.current };
      // Remove este código de outras ações para evitar conflito
      for (const act of CONTROLLER_ACTIONS) {
        next[act.id] = (next[act.id] || []).filter((c) => c !== code);
      }
      // Coloca o novo código como primário mantendo até 2 adicionais
      const existing = next[actionId] || [];
      next[actionId] = [code, ...existing.filter((c) => c !== code)].slice(0, 3);
      persistMapping(next);
      setCapturingAction(null);
    },
    [persistMapping]
  );

  const clearBindingsForAction = useCallback(
    (actionId: ControllerActionId) => {
      const next: ControllerMapping = { ...mappingRef.current, [actionId]: [] };
      persistMapping(next);
    },
    [persistMapping]
  );

  const handleRawSignal = useCallback(
    (code: string, source: 'gamepad' | 'keyboard') => {
      const now = Date.now();
      const last = lastTriggerAtRef.current[code] || 0;
      // Debounce de 260ms para evitar disparos duplos enquanto corre
      if (now - last < 260) return;
      lastTriggerAtRef.current[code] = now;

      // Se estamos no modo "Aprender Botão", grava este botão na ação selecionada!
      if (capturingRef.current) {
        const target = capturingRef.current;
        assignBinding(target, code);
        setRecentSignals((prev) => [
          {
            code,
            label: formatInputCodeLabel(code),
            source,
            matchedAction: target,
            timestamp: now
          },
          ...prev.slice(0, 7)
        ]);
        return;
      }

      if (!enabled) return;

      // Procura qual ação está mapeada para este código
      let matched: ControllerActionId | undefined;
      for (const act of CONTROLLER_ACTIONS) {
        if ((mappingRef.current[act.id] || []).includes(code)) {
          matched = act.id;
          break;
        }
      }

      setRecentSignals((prev) => [
        {
          code,
          label: formatInputCodeLabel(code),
          source,
          matchedAction: matched,
          timestamp: now
        },
        ...prev.slice(0, 7)
      ]);

      if (matched) {
        onActionRef.current(matched, code);
      }
    },
    [enabled, assignBinding]
  );

  // 1. Listener de Teclado / HID Bluetooth (Modo Música @+A, Selfie @+D, Teclado, Media Keys)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName || '';
      const isTyping = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
      if (isTyping && !capturingRef.current) return;

      // Ignora teclas modificadoras isoladas
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;

      const normalizedCode =
        e.key.startsWith('Media') || e.key.startsWith('AudioVolume')
          ? `key:${e.key}`
          : `key:${e.code || e.key}`;

      const isBound =
        Boolean(capturingRef.current) ||
        CONTROLLER_ACTIONS.some((act) => (mappingRef.current[act.id] || []).includes(normalizedCode));

      if (isBound) {
        e.preventDefault();
        handleRawSignal(normalizedCode, 'keyboard');
      }
    };

    window.addEventListener('keydown', onKeyDown, { passive: false });
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRawSignal]);

  // 2. Polling da Gamepad API (VR-Box Modo Jogo @+B e Modo VR @+C)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;

    let rafId = 0;
    const prevPressed = new Map<string, boolean>();

    const updateGamepadList = () => {
      try {
        const pads = Array.from(navigator.getGamepads() || []).filter(Boolean) as Gamepad[];
        const names = pads.map((p) => p.id || `Gamepad #${p.index + 1}`);
        setConnectedGamepads((prev) =>
          prev.length === names.length && prev.every((v, i) => v === names[i]) ? prev : names
        );
      } catch {}
    };

    const onConnect = () => updateGamepadList();
    const onDisconnect = () => updateGamepadList();
    window.addEventListener('gamepadconnected', onConnect);
    window.addEventListener('gamepaddisconnected', onDisconnect);

    const poll = () => {
      try {
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const activeNames: string[] = [];

        for (let pIdx = 0; pIdx < pads.length; pIdx++) {
          const pad = pads[pIdx];
          if (!pad) continue;
          activeNames.push(pad.id || `Controle #${pIdx + 1}`);

          // Botões digitais / gatilhos
          pad.buttons.forEach((btn, bIdx) => {
            const key = `p${pIdx}:btn:${bIdx}`;
            const isDown = Boolean(btn && (btn.pressed || btn.value > 0.5));
            const wasDown = prevPressed.get(key) || false;
            if (isDown && !wasDown) {
              handleRawSignal(`gp:btn:${bIdx}`, 'gamepad');
            }
            prevPressed.set(key, isDown);
          });

          // Eixos do mini-joystick (deadzone 0.6 para não disparar com o balanço da corrida)
          pad.axes.forEach((val, aIdx) => {
            const posKey = `p${pIdx}:axis:${aIdx}:+`;
            const negKey = `p${pIdx}:axis:${aIdx}:-`;

            const isPos = val > 0.62;
            const wasPos = prevPressed.get(posKey) || false;
            if (isPos && !wasPos) {
              handleRawSignal(`gp:axis:${aIdx}:+`, 'gamepad');
            }
            prevPressed.set(posKey, isPos);

            const isNeg = val < -0.62;
            const wasNeg = prevPressed.get(negKey) || false;
            if (isNeg && !wasNeg) {
              handleRawSignal(`gp:axis:${aIdx}:-`, 'gamepad');
            }
            prevPressed.set(negKey, isNeg);
          });
        }

        if (activeNames.length > 0) {
          setConnectedGamepads((prev) =>
            prev.length === activeNames.length && prev.every((v, i) => v === activeNames[i])
              ? prev
              : activeNames
          );
        }
      } catch {}

      rafId = window.requestAnimationFrame(poll);
    };

    updateGamepadList();
    rafId = window.requestAnimationFrame(poll);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('gamepaddisconnected', onDisconnect);
    };
  }, [handleRawSignal]);

  return {
    mapping,
    capturingAction,
    setCapturingAction,
    connectedGamepads,
    recentSignals,
    applyPreset,
    assignBinding,
    clearBindingsForAction
  };
}
