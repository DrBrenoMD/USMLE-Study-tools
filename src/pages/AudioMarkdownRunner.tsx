import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Headphones,
  Upload,
  Play,
  Pause,
  Square,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Flag,
  Languages,
  Volume2,
  Gamepad2,
  Shield,
  Lock,
  Unlock,
  FileText,
  Trash2,
  Sliders,
  ListChecks,
  Radio,
  BookOpen,
  ClipboardPaste,
  RefreshCw,
  Check
} from 'lucide-react';
import {
  ParsedMarkdownQuestion,
  SavedMarkdownPack,
  TranslatedMarkdownQuestion,
  parseMarkdownQuestions,
  splitIntoSpeechSentences,
  translateMedicalTextToPtBr,
  SAMPLE_USMLE_MARKDOWN
} from '../utils/markdownQuestionParser';
import { useBrowserVoices, formatVoiceLabel } from '../hooks/useBrowserVoices';
import { backgroundAudioEngine } from '../utils/backgroundAudioEngine';
import {
  CONTROLLER_ACTIONS,
  CONTROLLER_PRESETS,
  ControllerActionId,
  ControllerPresetId,
  formatInputCodeLabel,
  useBluetoothController
} from '../hooks/useBluetoothController';

const PACKS_STORAGE_KEY = 'usmle_audio_md_packs_v1';
const RUNNER_PREFS_KEY = 'usmle_audio_runner_prefs_v1';

type SpeechSection = 'all' | 'stem' | 'choices' | 'explanation' | 'objective' | 'single_choice' | 'feedback';
type LockScreenProfile = 'quiz_3btn' | 'nav_3btn';

interface QuestionAttempt {
  selectedChoice: string;
  isCorrect: boolean | null;
  flagged?: boolean;
}

interface RunnerSettings {
  audioLang: 'en' | 'pt';
  displayLang: 'en' | 'pt' | 'bilingual';
  autoReadOnNext: boolean;
  autoReadExplanation: boolean;
  readObjectiveOnlyOnAuto: boolean;
  audioCuesEnabled: boolean;
  backgroundKeepAlive: boolean;
  wakeLockEnabled: boolean;
  lockScreenProfile: LockScreenProfile;
}

const DEFAULT_RUNNER_SETTINGS: RunnerSettings = {
  audioLang: 'en',
  displayLang: 'en',
  autoReadOnNext: true,
  autoReadExplanation: true,
  readObjectiveOnlyOnAuto: false,
  audioCuesEnabled: true,
  backgroundKeepAlive: true,
  wakeLockEnabled: false,
  lockScreenProfile: 'quiz_3btn'
};

function loadSavedPacks(): SavedMarkdownPack[] {
  try {
    const raw = localStorage.getItem(PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadRunnerSettings(): RunnerSettings {
  try {
    const raw = localStorage.getItem(RUNNER_PREFS_KEY);
    if (!raw) return DEFAULT_RUNNER_SETTINGS;
    return { ...DEFAULT_RUNNER_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_RUNNER_SETTINGS;
  }
}

export default function AudioMarkdownRunner() {
  // Packs de questões Markdown salvos
  const [packs, setPacks] = useState<SavedMarkdownPack[]>(loadSavedPacks);
  const [activePackId, setActivePackId] = useState<string>(() => {
    const initial = loadSavedPacks();
    return initial[0]?.id || '';
  });

  // Navegação e estado da sessão de quiz
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [focusedChoiceIdx, setFocusedChoiceIdx] = useState<number>(-1);
  const [attempts, setAttempts] = useState<Record<string, QuestionAttempt>>({});
  const [queueFilter, setQueueFilter] = useState<'all' | 'unanswered' | 'wrong' | 'flagged'>('all');

  // Abas principais da interface
  const [activeTab, setActiveTab] = useState<'player' | 'voices' | 'controller' | 'queue'>('player');
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteContent, setPasteContent] = useState('');

  // Modo Bolso (Tela preta OLED anti-toque para correr com Gamepad @+B ativo)
  const [pocketShieldOpen, setPocketShieldOpen] = useState(false);
  const [pocketUnlockTapCount, setPocketUnlockTapCount] = useState(0);

  // Configurações do Runner
  const [settings, setSettings] = useState<RunnerSettings>(loadRunnerSettings);
  const [keepAliveRunning, setKeepAliveRunning] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Cache de traduções EN -> PT-BR
  const [translations, setTranslations] = useState<Record<string, TranslatedMarkdownQuestion>>({});
  const [isTranslating, setIsTranslating] = useState(false);

  // Vozes nativas do navegador (compartilhadas com o Controle Mobile)
  const {
    enVoices,
    ptVoices,
    prefs: voicePrefs,
    updatePrefs: updateVoicePrefs,
    resolveVoice,
    testVoice,
    refreshVoices
  } = useBrowserVoices();

  // Estado da fila de síntese de voz
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [activeSection, setActiveSection] = useState<SpeechSection>('all');
  const [phrases, setPhrases] = useState<string[]>([]);
  const [phraseIdx, setPhraseIdx] = useState<number>(0);

  const phrasesRef = useRef<string[]>([]);
  const phraseIdxRef = useRef<number>(0);
  const speakingActiveRef = useRef<boolean>(false);
  const activeLangRef = useRef<'en' | 'pt'>(settings.audioLang);
  const lastSpokenAtRef = useRef<number>(0);
  const speechSessionIdRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activePack = useMemo(
    () => packs.find((p) => p.id === activePackId) || packs[0] || null,
    [packs, activePackId]
  );

  const questions = activePack?.questions || [];
  const currentQuestion: ParsedMarkdownQuestion | null = questions[currentIdx] || null;
  const currentAttempt: QuestionAttempt | undefined = currentQuestion
    ? attempts[currentQuestion.id]
    : undefined;
  const isAnswered = Boolean(currentAttempt && currentAttempt.selectedChoice);

  // Salva packs no localStorage
  useEffect(() => {
    try {
      localStorage.setItem(PACKS_STORAGE_KEY, JSON.stringify(packs.slice(0, 12)));
    } catch {}
  }, [packs]);

  // Salva preferências no localStorage
  const updateSettings = useCallback((partial: Partial<RunnerSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      try {
        localStorage.setItem(RUNNER_PREFS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(t);
  }, [toastMsg]);

  // =========================================================================
  // TRADUÇÃO EN -> PT-BR EM CACHE
  // =========================================================================
  const ensureTranslated = useCallback(
    async (q: ParsedMarkdownQuestion | null): Promise<TranslatedMarkdownQuestion | null> => {
      if (!q) return null;
      if (translations[q.id]) return translations[q.id];

      setIsTranslating(true);
      try {
        const [stemPt, expPt, objPt] = await Promise.all([
          q.stem ? translateMedicalTextToPtBr(q.stem) : Promise.resolve(''),
          q.explanation ? translateMedicalTextToPtBr(q.explanation) : Promise.resolve(''),
          q.educationalObjective ? translateMedicalTextToPtBr(q.educationalObjective) : Promise.resolve('')
        ]);

        const choicesMap: Record<string, string> = {};
        await Promise.all(
          q.choices.map(async (c) => {
            choicesMap[c.letter] = (await translateMedicalTextToPtBr(c.text)) || c.text;
          })
        );

        const bundle: TranslatedMarkdownQuestion = {
          stem: stemPt || q.stem,
          choices: choicesMap,
          explanation: expPt || q.explanation,
          educationalObjective: objPt || q.educationalObjective
        };
        setTranslations((prev) => ({ ...prev, [q.id]: bundle }));
        return bundle;
      } catch {
        return null;
      } finally {
        setIsTranslating(false);
      }
    },
    [translations]
  );

  // Traduz automaticamente quando usuário escolhe exibição PT ou Bilíngue
  useEffect(() => {
    if ((settings.displayLang === 'pt' || settings.displayLang === 'bilingual') && currentQuestion) {
      ensureTranslated(currentQuestion);
    }
  }, [settings.displayLang, currentQuestion, ensureTranslated]);

  // Pré-traduz a próxima questão em segundo plano se o áudio estiver em PT-BR
  useEffect(() => {
    if (settings.audioLang === 'pt' && questions[currentIdx + 1]) {
      const nextQ = questions[currentIdx + 1];
      if (!translations[nextQ.id]) {
        ensureTranslated(nextQ);
      }
    }
  }, [settings.audioLang, currentIdx, questions, translations, ensureTranslated]);

  // =========================================================================
  // MOTOR DE NARRAÇÃO CONTÍNUA (VOZES DO NAVEGADOR + BACKGROUND KEEP-ALIVE)
  // =========================================================================
  const stopSpeaking = useCallback((stopKeepAliveAlso = false) => {
    speechSessionIdRef.current += 1;
    speakingActiveRef.current = false;
    try {
      window.speechSynthesis?.cancel();
    } catch {}
    setIsSpeaking(false);
    setIsPaused(false);
    if (stopKeepAliveAlso) {
      backgroundAudioEngine.stopKeepAlive();
      setKeepAliveRunning(false);
    }
  }, []);

  const speakPhraseAt = useCallback(
    (index: number, lang: 'en' | 'pt', sessionId: number, onCompleteQueue?: () => void) => {
      if (sessionId !== speechSessionIdRef.current) return;
      const list = phrasesRef.current;
      if (!list.length || index < 0 || index >= list.length) {
        speakingActiveRef.current = false;
        setIsSpeaking(false);
        setIsPaused(false);
        if (onCompleteQueue) onCompleteQueue();
        return;
      }

      speakingActiveRef.current = true;
      activeLangRef.current = lang;
      phraseIdxRef.current = index;
      lastSpokenAtRef.current = Date.now();
      setPhraseIdx(index);
      setIsSpeaking(true);
      setIsPaused(false);

      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(list[index]);
        utterance.lang = lang === 'pt' ? 'pt-BR' : 'en-US';
        utterance.rate = voicePrefs.rate;
        utterance.pitch = voicePrefs.pitch;

        const chosenVoice = resolveVoice(lang);
        if (chosenVoice) {
          utterance.voice = chosenVoice;
        }

        utterance.onstart = () => {
          lastSpokenAtRef.current = Date.now();
        };

        utterance.onend = () => {
          if (sessionId !== speechSessionIdRef.current || !speakingActiveRef.current) return;
          const next = index + 1;
          if (next < phrasesRef.current.length) {
            speakPhraseAt(next, lang, sessionId, onCompleteQueue);
          } else {
            speakingActiveRef.current = false;
            setIsSpeaking(false);
            setIsPaused(false);
            if (onCompleteQueue) onCompleteQueue();
          }
        };

        utterance.onerror = (ev: any) => {
          if (ev?.error === 'interrupted' || ev?.error === 'canceled') return;
          if (sessionId !== speechSessionIdRef.current) return;
          // Em alguns navegadores mobile, uma frase falha pontualmente — tenta avançar para a próxima
          const next = index + 1;
          if (next < phrasesRef.current.length) {
            setTimeout(() => speakPhraseAt(next, lang, sessionId, onCompleteQueue), 150);
          } else {
            speakingActiveRef.current = false;
            setIsSpeaking(false);
            setIsPaused(false);
          }
        };

        window.speechSynthesis.speak(utterance);
      } catch {
        speakingActiveRef.current = false;
        setIsSpeaking(false);
        setIsPaused(false);
      }
    },
    [voicePrefs.rate, voicePrefs.pitch, resolveVoice]
  );

  // Watchdog anti-travamento para Chrome Android / Safari iOS com tela bloqueada
  useEffect(() => {
    const watchdog = setInterval(() => {
      if (!speakingActiveRef.current || isPaused) return;
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        // Se passou mais de 22s sem disparar onend na mesma frase curta, reinicia a frase atual
        if (
          !window.speechSynthesis.speaking &&
          phrasesRef.current.length > 0 &&
          Date.now() - lastSpokenAtRef.current > 4000
        ) {
          const sid = speechSessionIdRef.current;
          speakPhraseAt(phraseIdxRef.current, activeLangRef.current, sid);
        }
      } catch {}
    }, 3000);
    return () => clearInterval(watchdog);
  }, [isPaused, speakPhraseAt]);

  // Limpa áudio ao sair da página
  useEffect(() => {
    return () => {
      try {
        window.speechSynthesis?.cancel();
      } catch {}
      backgroundAudioEngine.stopKeepAlive();
      backgroundAudioEngine.releaseWakeLock();
    };
  }, []);

  const ensureBackgroundActive = useCallback(async () => {
    if (settings.backgroundKeepAlive) {
      const ok = await backgroundAudioEngine.startKeepAlive();
      setKeepAliveRunning(ok);
    }
    if (settings.wakeLockEnabled) {
      const locked = await backgroundAudioEngine.requestWakeLock();
      setWakeLockActive(locked);
    }
  }, [settings.backgroundKeepAlive, settings.wakeLockEnabled]);

  const speakRawQueue = useCallback(
    async (
      rawText: string,
      lang: 'en' | 'pt',
      section: SpeechSection,
      onCompleteQueue?: () => void
    ) => {
      await ensureBackgroundActive();
      const sentences = splitIntoSpeechSentences(rawText, 195);
      if (sentences.length === 0) {
        showToast('Sem texto disponível para narrar nesta seção.');
        return;
      }

      speechSessionIdRef.current += 1;
      const sid = speechSessionIdRef.current;
      phrasesRef.current = sentences;
      setPhrases(sentences);
      setActiveSection(section);
      speakPhraseAt(0, lang, sid, onCompleteQueue);
    },
    [ensureBackgroundActive, speakPhraseAt, showToast]
  );

  const playSection = useCallback(
    async (
      section: 'all' | 'stem' | 'choices' | 'explanation' | 'objective',
      overrideLang?: 'en' | 'pt',
      overrideQuestion?: ParsedMarkdownQuestion
    ) => {
      const q = overrideQuestion || currentQuestion;
      if (!q) {
        showToast('Carregue um arquivo .MD primeiro para iniciar a narração.');
        return;
      }

      const lang = overrideLang || settings.audioLang;
      if (overrideLang && overrideLang !== settings.audioLang) {
        updateSettings({ audioLang: overrideLang });
      }

      let stemText = q.stem;
      let expText = q.explanation;
      let objText = q.educationalObjective;
      let choicesText = q.choices
        .map((c) => `${lang === 'pt' ? 'Alternativa' : 'Option'} ${c.letter}. ${c.text}`)
        .join('. ');

      if (lang === 'pt') {
        const bundle = await ensureTranslated(q);
        if (bundle) {
          stemText = bundle.stem || stemText;
          expText = bundle.explanation || expText;
          objText = bundle.educationalObjective || objText;
          choicesText = q.choices
            .map((c) => `Alternativa ${c.letter}. ${bundle.choices[c.letter] || c.text}`)
            .join('. ');
        }
      }

      const headerPrefix =
        lang === 'pt'
          ? `Questão ${q.index}. `
          : `Question ${q.index}. `;

      let combined = '';
      if (section === 'stem') {
        combined = `${headerPrefix}${stemText}`;
      } else if (section === 'choices') {
        combined = choicesText;
      } else if (section === 'objective') {
        combined = objText
          ? `${lang === 'pt' ? 'Objetivo Educacional.' : 'Educational Objective.'} ${objText}`
          : expText;
      } else if (section === 'explanation') {
        combined = [
          objText ? `${lang === 'pt' ? 'Objetivo Educacional.' : 'Educational Objective.'} ${objText}` : '',
          expText
        ]
          .filter(Boolean)
          .join('. ');
      } else {
        combined = [headerPrefix + stemText, choicesText].filter(Boolean).join('. ');
      }

      if (!combined.trim()) {
        showToast('Esta questão não possui conteúdo nesta seção.');
        return;
      }

      backgroundAudioEngine.playCue('play', settings.audioCuesEnabled);
      await speakRawQueue(combined, lang, section);
    },
    [
      currentQuestion,
      settings.audioLang,
      settings.audioCuesEnabled,
      updateSettings,
      ensureTranslated,
      speakRawQueue,
      showToast
    ]
  );

  const togglePlayPause = useCallback(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (isSpeaking && !isPaused) {
      window.speechSynthesis.pause();
      setIsPaused(true);
      backgroundAudioEngine.playCue('pause', settings.audioCuesEnabled);
    } else if (isSpeaking && isPaused) {
      window.speechSynthesis.resume();
      setIsPaused(false);
      backgroundAudioEngine.playCue('play', settings.audioCuesEnabled);
    } else {
      playSection(isAnswered ? 'explanation' : 'all');
    }
  }, [isSpeaking, isPaused, isAnswered, playSection, settings.audioCuesEnabled]);

  const jumpSentence = useCallback(
    (delta: number) => {
      if (phrasesRef.current.length === 0) return;
      const target = Math.max(0, Math.min(phrasesRef.current.length - 1, phraseIdxRef.current + delta));
      backgroundAudioEngine.playCue('tick', settings.audioCuesEnabled);
      speakPhraseAt(target, activeLangRef.current, speechSessionIdRef.current);
    },
    [speakPhraseAt, settings.audioCuesEnabled]
  );

  // =========================================================================
  // FLUXO INTERATIVO DE RESOLUÇÃO HANDS-FREE (ALTERNATIVAS + CONFIRMAÇÃO + NAVEGAÇÃO)
  // =========================================================================
  const speakSingleChoice = useCallback(
    async (choiceIdx: number) => {
      if (!currentQuestion || !currentQuestion.choices[choiceIdx]) return;
      const choice = currentQuestion.choices[choiceIdx];
      const lang = settings.audioLang;
      let text = choice.text;
      if (lang === 'pt') {
        const bundle = await ensureTranslated(currentQuestion);
        text = bundle?.choices[choice.letter] || text;
      }
      const line =
        lang === 'pt'
          ? `Alternativa ${choice.letter}. ${text}`
          : `Option ${choice.letter}. ${text}`;
      await speakRawQueue(line, lang, 'single_choice');
    },
    [currentQuestion, settings.audioLang, ensureTranslated, speakRawQueue]
  );

  const cycleChoiceFocus = useCallback(
    (delta: number) => {
      if (!currentQuestion || currentQuestion.choices.length === 0) return;
      const total = currentQuestion.choices.length;
      const nextIdx =
        focusedChoiceIdx < 0
          ? delta > 0
            ? 0
            : total - 1
          : (focusedChoiceIdx + delta + total) % total;

      setFocusedChoiceIdx(nextIdx);
      backgroundAudioEngine.playCue('focus', settings.audioCuesEnabled);
      speakSingleChoice(nextIdx);
    },
    [currentQuestion, focusedChoiceIdx, settings.audioCuesEnabled, speakSingleChoice]
  );

  const submitChoice = useCallback(
    async (explicitLetter?: string) => {
      if (!currentQuestion) return;
      const letter =
        explicitLetter ||
        (focusedChoiceIdx >= 0 && currentQuestion.choices[focusedChoiceIdx]?.letter) ||
        '';

      if (!letter) {
        showToast('Use as setas ou joystick para focar uma alternativa (A–E) antes de confirmar.');
        const hint =
          settings.audioLang === 'pt'
            ? 'Nenhuma alternativa selecionada. Use o joystick para escolher de A até E.'
            : 'No option selected. Use the controller to choose from A to E.';
        await speakRawQueue(hint, settings.audioLang, 'feedback');
        return;
      }

      const correctLetter = currentQuestion.correctChoice;
      const isCorrect = correctLetter ? letter === correctLetter : null;

      setAttempts((prev) => ({
        ...prev,
        [currentQuestion.id]: {
          ...prev[currentQuestion.id],
          selectedChoice: letter,
          isCorrect
        }
      }));

      // Feedback sonoro imediato
      if (isCorrect === true) {
        backgroundAudioEngine.playCue('correct', settings.audioCuesEnabled);
      } else if (isCorrect === false) {
        backgroundAudioEngine.playCue('wrong', settings.audioCuesEnabled);
      } else {
        backgroundAudioEngine.playCue('confirm', settings.audioCuesEnabled);
      }

      const lang = settings.audioLang;
      let correctChoiceObj = currentQuestion.choices.find((c) => c.letter === correctLetter);
      let correctChoiceText = correctChoiceObj?.text || '';
      let expToRead = '';

      if (lang === 'pt') {
        const bundle = await ensureTranslated(currentQuestion);
        if (correctLetter && bundle?.choices[correctLetter]) {
          correctChoiceText = bundle.choices[correctLetter];
        }
        if (settings.autoReadExplanation) {
          expToRead = settings.readObjectiveOnlyOnAuto
            ? bundle?.educationalObjective || bundle?.explanation || ''
            : [bundle?.educationalObjective, bundle?.explanation].filter(Boolean).join('. ');
        }
      } else if (settings.autoReadExplanation) {
        expToRead = settings.readObjectiveOnlyOnAuto
          ? currentQuestion.educationalObjective || currentQuestion.explanation
          : [currentQuestion.educationalObjective, currentQuestion.explanation].filter(Boolean).join('. ');
      }

      let announcement = '';
      if (lang === 'pt') {
        if (isCorrect === true) {
          announcement = `Correta! Alternativa ${letter}${correctChoiceText ? `, ${correctChoiceText}` : ''}.`;
        } else if (isCorrect === false) {
          announcement = `Incorreta. Você marcou ${letter}. O gabarito é alternativa ${correctLetter}${correctChoiceText ? `, ${correctChoiceText}` : ''}.`;
        } else {
          announcement = `Alternativa ${letter} registrada.`;
        }
      } else {
        if (isCorrect === true) {
          announcement = `Correct! Option ${letter}${correctChoiceText ? `, ${correctChoiceText}` : ''}.`;
        } else if (isCorrect === false) {
          announcement = `Incorrect. You selected ${letter}. The correct answer is option ${correctLetter}${correctChoiceText ? `, ${correctChoiceText}` : ''}.`;
        } else {
          announcement = `Option ${letter} recorded.`;
        }
      }

      const fullSpeech = [announcement, expToRead].filter(Boolean).join(' ');
      await speakRawQueue(fullSpeech, lang, 'feedback');
    },
    [
      currentQuestion,
      focusedChoiceIdx,
      settings.audioLang,
      settings.audioCuesEnabled,
      settings.autoReadExplanation,
      settings.readObjectiveOnlyOnAuto,
      ensureTranslated,
      speakRawQueue,
      showToast
    ]
  );

  const goToQuestion = useCallback(
    (targetIdx: number, triggerAutoRead = true) => {
      if (questions.length === 0) return;
      const clamped = Math.max(0, Math.min(questions.length - 1, targetIdx));
      const direction = clamped >= currentIdx ? 'next' : 'prev';
      stopSpeaking(false);
      setCurrentIdx(clamped);
      setFocusedChoiceIdx(-1);
      backgroundAudioEngine.playCue(direction, settings.audioCuesEnabled);

      const nextQ = questions[clamped];
      if (triggerAutoRead && settings.autoReadOnNext && nextQ) {
        setTimeout(() => {
          playSection('all', settings.audioLang, nextQ);
        }, 180);
      }
    },
    [questions, currentIdx, stopSpeaking, settings.audioCuesEnabled, settings.autoReadOnNext, settings.audioLang, playSection]
  );

  const toggleFlagCurrent = useCallback(() => {
    if (!currentQuestion) return;
    setAttempts((prev) => {
      const existing = prev[currentQuestion.id] || { selectedChoice: '', isCorrect: null };
      const nextFlagged = !existing.flagged;
      showToast(nextFlagged ? `Questão #${currentQuestion.index} sinalizada para revisão` : 'Sinalização removida');
      return {
        ...prev,
        [currentQuestion.id]: { ...existing, flagged: nextFlagged }
      };
    });
    backgroundAudioEngine.playCue('tick', settings.audioCuesEnabled);
  }, [currentQuestion, settings.audioCuesEnabled, showToast]);

  const toggleAudioLanguage = useCallback(() => {
    const nextLang = settings.audioLang === 'en' ? 'pt' : 'en';
    updateSettings({ audioLang: nextLang });
    showToast(nextLang === 'pt' ? 'Idioma da narração: Português (PT-BR)' : 'Idioma da narração: Original (Inglês)');
    if (currentQuestion) {
      playSection(isAnswered ? 'explanation' : 'all', nextLang, currentQuestion);
    }
  }, [settings.audioLang, updateSettings, showToast, currentQuestion, isAnswered, playSection]);

  // =========================================================================
  // INTEGRAÇÃO MEDIA SESSION (CONTROLES NA TELA BLOQUEADA / VR-BOX MODO @+A)
  // =========================================================================
  useEffect(() => {
    if (!currentQuestion) return;

    backgroundAudioEngine.updateMediaSession(
      {
        title: `Q${currentQuestion.index}/${questions.length} · QID ${currentQuestion.qid}`,
        artist: `${currentQuestion.subject} · ${currentQuestion.system}`,
        album: activePack?.name || 'USMLE Audio Runner'
      },
      isSpeaking ? (isPaused ? 'paused' : 'playing') : 'paused',
      {
        onPlay: () => {
          togglePlayPause();
        },
        onPause: () => {
          togglePlayPause();
        },
        onNextTrack: () => {
          if (settings.lockScreenProfile === 'quiz_3btn') {
            if (!isAnswered) {
              cycleChoiceFocus(1);
            } else {
              goToQuestion(currentIdx + 1, true);
            }
          } else {
            goToQuestion(currentIdx + 1, true);
          }
        },
        onPreviousTrack: () => {
          if (settings.lockScreenProfile === 'quiz_3btn') {
            if (!isAnswered && focusedChoiceIdx >= 0) {
              submitChoice();
            } else if (!isAnswered) {
              playSection('stem');
            } else {
              playSection('explanation');
            }
          } else {
            goToQuestion(currentIdx - 1, true);
          }
        },
        onSeekForward: () => jumpSentence(1),
        onSeekBackward: () => jumpSentence(-1),
        onStop: () => stopSpeaking(false)
      }
    );
  }, [
    currentQuestion,
    questions.length,
    activePack?.name,
    isSpeaking,
    isPaused,
    isAnswered,
    focusedChoiceIdx,
    currentIdx,
    settings.lockScreenProfile,
    togglePlayPause,
    cycleChoiceFocus,
    submitChoice,
    goToQuestion,
    playSection,
    jumpSentence,
    stopSpeaking
  ]);

  // =========================================================================
  // INTEGRAÇÃO CONTROLE BLUETOOTH (VR-BOX GAMEPAD + TECLADO HID)
  // =========================================================================
  const handleControllerAction = useCallback(
    (action: ControllerActionId) => {
      switch (action) {
        case 'playPause':
          togglePlayPause();
          break;
        case 'choiceNext':
          cycleChoiceFocus(1);
          break;
        case 'choicePrev':
          cycleChoiceFocus(-1);
          break;
        case 'confirmChoice':
          submitChoice();
          break;
        case 'repeatStem':
          playSection('stem');
          break;
        case 'repeatChoices':
          playSection('choices');
          break;
        case 'readExplanation':
          playSection('explanation');
          break;
        case 'nextQuestion':
          goToQuestion(currentIdx + 1, true);
          break;
        case 'prevQuestion':
          goToQuestion(currentIdx - 1, true);
          break;
        case 'toggleLanguage':
          toggleAudioLanguage();
          break;
        case 'prevSentence':
          jumpSentence(-1);
          break;
        case 'toggleFlag':
          toggleFlagCurrent();
          break;
      }
    },
    [
      togglePlayPause,
      cycleChoiceFocus,
      submitChoice,
      playSection,
      goToQuestion,
      currentIdx,
      toggleAudioLanguage,
      jumpSentence,
      toggleFlagCurrent
    ]
  );

  const controller = useBluetoothController({
    enabled: questions.length > 0,
    onAction: handleControllerAction
  });

  // =========================================================================
  // IMPORTAÇÃO DE ARQUIVOS .MD (UPLOAD, MULTI-ARQUIVO, COLAR OU AMOSTRA)
  // =========================================================================
  const importMarkdownContent = useCallback(
    (name: string, content: string) => {
      const parsed = parseMarkdownQuestions(content);
      if (parsed.length === 0) {
        showToast('Nenhuma questão encontrada no Markdown. Verifique se há enunciados e alternativas A–E.');
        return;
      }
      const newPack: SavedMarkdownPack = {
        id: `pack_${Date.now()}`,
        name: name.replace(/\.md$/i, '').trim() || `Bloco ${new Date().toLocaleDateString()}`,
        createdAt: Date.now(),
        questions: parsed
      };
      setPacks((prev) => [newPack, ...prev]);
      setActivePackId(newPack.id);
      setCurrentIdx(0);
      setFocusedChoiceIdx(-1);
      setAttempts({});
      stopSpeaking(false);
      setActiveTab('player');
      showToast(`${parsed.length} questões carregadas de "${newPack.name}".`);
    },
    [stopSpeaking, showToast]
  );

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const texts: string[] = [];
      for (const f of Array.from(files)) {
        texts.push(await f.text());
      }
      const combined = texts.join('\n\n---\n\n');
      const title =
        files.length === 1
          ? files[0].name
          : `${files[0].name.replace(/\.md$/i, '')} (+${files.length - 1} arquivos)`;
      importMarkdownContent(title, combined);
    } catch {
      showToast('Erro ao ler o arquivo Markdown selecionado.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeletePack = (packId: string) => {
    setPacks((prev) => {
      const remaining = prev.filter((p) => p.id !== packId);
      if (activePackId === packId) {
        setActivePackId(remaining[0]?.id || '');
        setCurrentIdx(0);
        setFocusedChoiceIdx(-1);
        stopSpeaking(true);
      }
      return remaining;
    });
  };

  const toggleWakeLock = async (enable: boolean) => {
    updateSettings({ wakeLockEnabled: enable });
    if (enable) {
      const ok = await backgroundAudioEngine.requestWakeLock();
      setWakeLockActive(ok);
      showToast(ok ? 'Wake Lock ativado (tela não suspenderá o controle Bluetooth).' : 'Wake Lock não suportado neste navegador.');
    } else {
      await backgroundAudioEngine.releaseWakeLock();
      setWakeLockActive(false);
    }
  };

  const activateRunningMode = async () => {
    await ensureBackgroundActive();
    if (!isSpeaking && currentQuestion) {
      await playSection('all');
    }
    showToast('Modo Corrida ativo: reprodução mantida mesmo com a tela desligada.');
  };

  // Estatísticas da sessão atual
  const sessionStats = useMemo(() => {
    let answered = 0;
    let correct = 0;
    let wrong = 0;
    let flagged = 0;
    questions.forEach((q) => {
      const a = attempts[q.id];
      if (a?.selectedChoice) {
        answered += 1;
        if (a.isCorrect === true) correct += 1;
        else if (a.isCorrect === false) wrong += 1;
      }
      if (a?.flagged) flagged += 1;
    });
    const accuracy = answered > 0 ? Math.round((correct / answered) * 100) : 0;
    return { answered, correct, wrong, flagged, accuracy };
  }, [questions, attempts]);

  const filteredQueue = useMemo(() => {
    return questions.filter((q) => {
      const a = attempts[q.id];
      if (queueFilter === 'unanswered') return !a?.selectedChoice;
      if (queueFilter === 'wrong') return a?.isCorrect === false;
      if (queueFilter === 'flagged') return Boolean(a?.flagged);
      return true;
    });
  }, [questions, attempts, queueFilter]);

  const currentTranslation = currentQuestion ? translations[currentQuestion.id] : undefined;

  return (
    <div className="flex-1 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 min-h-[calc(100vh-3.5rem)] pb-24 lg:pb-10">
      {/* Input de arquivo oculto */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.markdown,.txt"
        multiple
        className="hidden"
        onChange={(e) => handleFileUpload(e.target.files)}
      />

      {/* Feedback discreto */}
      {toastMsg && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium shadow-lg max-w-[90vw] truncate">
          {toastMsg}
        </div>
      )}

      {/* TELA PRETA "MODO BOLSO" (OLED Anti-Toque para correr com VR-Box @+B ativo) */}
      {pocketShieldOpen && (
        <div
          onClick={() => {
            const next = pocketUnlockTapCount + 1;
            if (next >= 3) {
              setPocketShieldOpen(false);
              setPocketUnlockTapCount(0);
            } else {
              setPocketUnlockTapCount(next);
              setTimeout(() => setPocketUnlockTapCount(0), 1200);
            }
          }}
          className="fixed inset-0 z-50 bg-black text-slate-500 flex flex-col items-center justify-center p-8 text-center select-none cursor-pointer"
        >
          <Lock className="w-8 h-8 text-slate-700 mb-4" />
          <p className="text-sm font-medium text-slate-400">
            Modo Bolso Ativo · Controle Bluetooth pronto
          </p>
          <p className="text-xs text-slate-600 mt-2 max-w-xs">
            Toque 3 vezes seguidas na tela para desbloquear ({pocketUnlockTapCount}/3)
          </p>
          {currentQuestion && (
            <div className="mt-8 text-xs text-slate-700 tabular-nums">
              Questão {currentQuestion.index} de {questions.length}
              {focusedChoiceIdx >= 0 && currentQuestion.choices[focusedChoiceIdx]
                ? ` · Foco: ${currentQuestion.choices[focusedChoiceIdx].letter}`
                : ''}
            </div>
          )}
        </div>
      )}

      {/* MODAL COLAR MARKDOWN */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Colar Questões em Markdown
              </h3>
              <button
                onClick={() => setShowPasteModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                ✕
              </button>
            </div>
            <input
              type="text"
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder="Nome do bloco (ex: Simulado Step 2 CK — Bloco 4)"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:outline-none focus:border-blue-500"
            />
            <textarea
              value={pasteContent}
              onChange={(e) => setPasteContent(e.target.value)}
              rows={10}
              placeholder="Cole aqui o conteúdo do arquivo .md exportado pela extensão..."
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3.5 text-xs font-mono focus:outline-none focus:border-blue-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowPasteModal(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                onClick={() => {
                  importMarkdownContent(pasteTitle || 'Bloco Colado', pasteContent);
                  setShowPasteModal(false);
                  setPasteContent('');
                  setPasteTitle('');
                }}
                disabled={!pasteContent.trim()}
                className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
              >
                Carregar Questões
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONTAINER PRINCIPAL RESPONSIVO (Mobile Thumb-First + Desktop 2 Colunas max-w-6xl) */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 space-y-5">
        {/* Cabeçalho da Ferramenta */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Áudio Quiz Markdown & Modo Corrida
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>Leitura hands-free com tela desligada</span>
              <span aria-hidden="true">·</span>
              <span>Vozes nativas do navegador (EN / PT-BR)</span>
              <span aria-hidden="true">·</span>
              <span>Mapeamento Bluetooth VR-Box</span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>Subir .MD</span>
            </button>
            <button
              onClick={() => setShowPasteModal(true)}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ClipboardPaste className="w-4 h-4" />
              <span>Colar</span>
            </button>
            <button
              onClick={async () => {
                await ensureBackgroundActive();
                if (!wakeLockActive) await toggleWakeLock(true);
                setPocketShieldOpen(true);
              }}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              title="Escurece a tela para evitar toques acidentais no bolso mantendo o controle Bluetooth ativo"
            >
              <Shield className="w-4 h-4" />
              <span>Modo Bolso</span>
            </button>
          </div>
        </div>

        {/* Barra de Navegação entre Abas (Segmented Control Limpo) */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full">
            {(
              [
                { id: 'player', label: 'Questão & Áudio', icon: Headphones },
                { id: 'voices', label: 'Vozes & Tela Off', icon: Volume2 },
                { id: 'controller', label: 'Controle VR-Box', icon: Gamepad2 },
                { id: 'queue', label: `Bloco (${questions.length})`, icon: ListChecks }
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Resumo de métricas limpo sem pills */}
          {questions.length > 0 && (
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              <span>
                Respondidas: <strong className="text-slate-900 dark:text-slate-100">{sessionStats.answered}/{questions.length}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Acertos: <strong className="text-emerald-600 dark:text-emerald-400">{sessionStats.accuracy}%</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Fundo: <strong className={keepAliveRunning ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'}>{keepAliveRunning ? 'Ativo' : 'Pronto'}</strong>
              </span>
            </div>
          )}
        </div>

        {/* =============================================================== */}
        {/* ABA 1: PLAYER E RESOLUÇÃO DE QUESTÕES                           */}
        {/* =============================================================== */}
        {activeTab === 'player' && (
          <>
            {questions.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 sm:p-12 text-center max-w-2xl mx-auto space-y-5">
                <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
                  <Headphones className="w-6 h-6" />
                </div>
                <div className="space-y-2">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                    Carregue seu arquivo .MD para resolver ouvindo
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-lg mx-auto">
                    Envie qualquer caderno <code className="font-mono text-xs">.md</code> exportado pela extensão Qbankly Automator. Você pode ouvir no original em inglês ou traduzido para português, escolher as alternativas com seu controle VR-Box e manter o áudio rodando com a tela desligada.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[46px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Selecionar Arquivo .MD</span>
                  </button>
                  <button
                    onClick={() => importMarkdownContent('Amostra USMLE Step 2 CK', SAMPLE_USMLE_MARKDOWN)}
                    className="min-h-[46px] px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>Testar com 2 Questões de Exemplo</span>
                  </button>
                </div>
              </div>
            ) : (
              currentQuestion && (
                <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">
                  {/* COLUNA PRINCIPAL: QUESTÃO ATUAL + ALTERNATIVAS + EXPLICAÇÃO */}
                  <div className="space-y-5">
                    {/* Cabeçalho da Questão + Idioma */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                        <div className="space-y-0.5">
                          <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                            Questão {currentQuestion.index} de {questions.length}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                            <span className="font-mono">QID {currentQuestion.qid}</span>
                            <span aria-hidden="true">·</span>
                            <span>{currentQuestion.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span>{currentQuestion.system}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {/* Idioma do Texto */}
                          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                            {(['en', 'pt', 'bilingual'] as const).map((mode) => (
                              <button
                                key={mode}
                                onClick={() => updateSettings({ displayLang: mode })}
                                className={`min-h-[34px] px-2.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                                  settings.displayLang === mode
                                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                                }`}
                              >
                                {mode === 'en' ? 'EN' : mode === 'pt' ? 'PT' : 'EN+PT'}
                              </button>
                            ))}
                          </div>

                          <button
                            onClick={toggleFlagCurrent}
                            className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                              currentAttempt?.flagged
                                ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 text-amber-600 dark:text-amber-400'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                            }`}
                            title="Sinalizar questão para revisão"
                          >
                            <Flag className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Frase sendo narrada no momento */}
                      {isSpeaking && phrases[phraseIdx] && (
                        <div className="rounded-xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 px-3.5 py-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between text-blue-700 dark:text-blue-300 font-semibold tabular-nums">
                            <span>
                              Narrando ({activeLangRef.current === 'pt' ? 'Português' : 'Inglês'}) · Frase {phraseIdx + 1} de {phrases.length}
                            </span>
                            <span>{voicePrefs.rate}x</span>
                          </div>
                          <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                            {phrases[phraseIdx]}
                          </p>
                        </div>
                      )}

                      {/* Enunciado */}
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                            Enunciado {isTranslating ? '· Traduzindo...' : ''}
                          </h2>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => playSection('stem', 'en')}
                              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              Ouvir EN
                            </button>
                            <span className="text-slate-300 dark:text-slate-700">/</span>
                            <button
                              onClick={() => playSection('stem', 'pt')}
                              className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                            >
                              Ouvir PT
                            </button>
                          </div>
                        </div>

                        {(settings.displayLang === 'en' || settings.displayLang === 'bilingual') && (
                          <div className="text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-line">
                            {currentQuestion.stem}
                          </div>
                        )}

                        {(settings.displayLang === 'pt' || settings.displayLang === 'bilingual') && (
                          <div
                            className={`text-[15px] leading-relaxed text-slate-800 dark:text-emerald-100 whitespace-pre-line ${
                              settings.displayLang === 'bilingual'
                                ? 'pt-3 border-t border-slate-200 dark:border-slate-800'
                                : ''
                            }`}
                          >
                            {currentTranslation?.stem || (isTranslating ? 'Traduzindo enunciado para português...' : currentQuestion.stem)}
                          </div>
                        )}
                      </div>

                      {/* Alternativas */}
                      <div className="space-y-2.5 pt-2">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                            Alternativas ({currentQuestion.choices.length})
                          </h3>
                          <button
                            onClick={() => playSection('choices')}
                            className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            Ouvir todas as alternativas
                          </button>
                        </div>

                        <div className="space-y-2">
                          {currentQuestion.choices.map((choice, cIdx) => {
                            const isFocused = focusedChoiceIdx === cIdx;
                            const isSelected = currentAttempt?.selectedChoice === choice.letter;
                            const isCorrectChoice = isAnswered && choice.letter === currentQuestion.correctChoice;
                            const isWrongChoice = isAnswered && isSelected && !isCorrectChoice;
                            const ptText = currentTranslation?.choices?.[choice.letter];

                            let rowClass =
                              'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-slate-300 dark:hover:border-slate-700';
                            if (isCorrectChoice) {
                              rowClass = 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40';
                            } else if (isWrongChoice) {
                              rowClass = 'border-rose-500 bg-rose-50 dark:bg-rose-950/40';
                            } else if (isFocused) {
                              rowClass = 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 ring-1 ring-blue-500/40';
                            }

                            return (
                              <button
                                key={choice.letter}
                                onClick={() => {
                                  setFocusedChoiceIdx(cIdx);
                                  if (!isAnswered) {
                                    backgroundAudioEngine.playCue('focus', settings.audioCuesEnabled);
                                    speakSingleChoice(cIdx);
                                  }
                                }}
                                onDoubleClick={() => {
                                  if (!isAnswered) submitChoice(choice.letter);
                                }}
                                className={`w-full min-h-[54px] text-left rounded-xl border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${rowClass}`}
                              >
                                <span
                                  className={`w-8 h-8 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${
                                    isCorrectChoice
                                      ? 'bg-emerald-600 text-white'
                                      : isWrongChoice
                                      ? 'bg-rose-600 text-white'
                                      : isFocused
                                      ? 'bg-blue-600 text-white'
                                      : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  {choice.letter}
                                </span>

                                <div className="flex-1 min-w-0 space-y-1">
                                  {(settings.displayLang === 'en' || settings.displayLang === 'bilingual') && (
                                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                                      {choice.text}
                                    </div>
                                  )}
                                  {(settings.displayLang === 'pt' || settings.displayLang === 'bilingual') && (
                                    <div className="text-sm text-slate-700 dark:text-emerald-200 leading-snug">
                                      {ptText || choice.text}
                                    </div>
                                  )}
                                  {isAnswered && (isCorrectChoice || isSelected || choice.percentage) && (
                                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums pt-0.5">
                                      {isCorrectChoice && (
                                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                          Correta
                                        </span>
                                      )}
                                      {isSelected && (
                                        <span className="font-semibold text-blue-700 dark:text-blue-400">
                                          Sua escolha
                                        </span>
                                      )}
                                      {choice.percentage && <span>{choice.percentage}</span>}
                                    </div>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        {/* Botão Confirmar Resposta */}
                        {!isAnswered ? (
                          <button
                            onClick={() => submitChoice()}
                            className="w-full min-h-[48px] mt-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                          >
                            <Check className="w-4 h-4" />
                            <span>
                              {focusedChoiceIdx >= 0 && currentQuestion.choices[focusedChoiceIdx]
                                ? `Confirmar Alternativa ${currentQuestion.choices[focusedChoiceIdx].letter}`
                                : 'Selecione uma Alternativa para Confirmar'}
                            </span>
                          </button>
                        ) : (
                          <div className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                              {currentAttempt?.isCorrect === true ? (
                                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                              ) : (
                                <XCircle className="w-5 h-5 text-rose-500 shrink-0" />
                              )}
                              <div className="text-sm">
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                  {currentAttempt?.isCorrect === true
                                    ? 'Resposta correta'
                                    : currentAttempt?.isCorrect === false
                                    ? 'Resposta incorreta'
                                    : 'Resposta registrada'}
                                </span>
                                <span className="text-slate-500 dark:text-slate-400 ml-2 text-xs">
                                  Sua: {currentAttempt?.selectedChoice} · Gabarito: {currentQuestion.correctChoice || 'N/A'}
                                </span>
                              </div>
                            </div>
                            <button
                              onClick={() => playSection('explanation')}
                              className="min-h-[40px] px-3.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                            >
                              Ouvir Explicação
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Explicação Oficial e Educational Objective (liberada após responder ou sob demanda) */}
                    {isAnswered && (currentQuestion.educationalObjective || currentQuestion.explanation) && (
                      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
                        {currentQuestion.educationalObjective && (
                          <div className="space-y-1.5 pb-4 border-b border-slate-200 dark:border-slate-800">
                            <div className="flex items-center justify-between">
                              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                Educational Objective / Bottom Line
                              </h3>
                              <button
                                onClick={() => playSection('objective')}
                                className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                              >
                                Ouvir Objetivo
                              </button>
                            </div>
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
                              {settings.displayLang === 'pt'
                                ? currentTranslation?.educationalObjective || currentQuestion.educationalObjective
                                : currentQuestion.educationalObjective}
                            </p>
                          </div>
                        )}

                        {currentQuestion.explanation && (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                Explicação Oficial
                              </h3>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => playSection('explanation', 'en')}
                                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                                >
                                  Ouvir EN
                                </button>
                                <span className="text-slate-300 dark:text-slate-700">/</span>
                                <button
                                  onClick={() => playSection('explanation', 'pt')}
                                  className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                                >
                                  Ouvir PT
                                </button>
                              </div>
                            </div>
                            <div className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-line">
                              {settings.displayLang === 'pt'
                                ? currentTranslation?.explanation || currentQuestion.explanation
                                : currentQuestion.explanation}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* COLUNA LATERAL (DESKTOP) / PAINEL DE TRANSPORTE & CORRIDA */}
                  <div className="space-y-4 lg:sticky lg:top-20">
                    {/* Console Principal de Áudio & Corrida */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          Console de Narração
                        </h3>
                        <button
                          onClick={toggleAudioLanguage}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Languages className="w-3.5 h-3.5 text-blue-500" />
                          <span>{settings.audioLang === 'pt' ? 'Áudio: PT-BR' : 'Áudio: EN'}</span>
                        </button>
                      </div>

                      {/* Botão Principal Modo Corrida / Tela Desligada */}
                      <button
                        onClick={activateRunningMode}
                        className={`w-full min-h-[48px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                          keepAliveRunning
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            : 'bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white'
                        }`}
                      >
                        <Radio className="w-4 h-4" />
                        <span>
                          {keepAliveRunning
                            ? 'Sessão de Fundo Ativa (Tela Off OK)'
                            : 'Iniciar Modo Corrida (Tela Desligada)'}
                        </span>
                      </button>

                      {/* Transporte Play / Pause / Frases / Stop */}
                      <div className="grid grid-cols-4 gap-2">
                        <button
                          onClick={() => jumpSentence(-1)}
                          className="min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                          title="Voltar 1 frase"
                        >
                          <SkipBack className="w-4 h-4" />
                        </button>
                        <button
                          onClick={togglePlayPause}
                          className="min-h-[46px] col-span-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                        >
                          {isSpeaking && !isPaused ? (
                            <>
                              <Pause className="w-4 h-4" />
                              <span>Pausar</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-4 h-4" />
                              <span>{isPaused ? 'Retomar' : 'Ouvir'}</span>
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => stopSpeaking(false)}
                          className="min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                          title="Parar narração"
                        >
                          <Square className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Ações Rápidas de Seção */}
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          onClick={() => playSection('stem')}
                          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Repetir Enunciado</span>
                        </button>
                        <button
                          onClick={() => playSection('choices')}
                          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <ListChecks className="w-3.5 h-3.5" />
                          <span>Ler Alternativas</span>
                        </button>
                        <button
                          onClick={() => playSection('objective')}
                          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>Objetivo (Resumo)</span>
                        </button>
                        <button
                          onClick={() => playSection('explanation')}
                          className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          <span>Explicação</span>
                        </button>
                      </div>

                      {/* Navegação Anterior / Próxima Questão */}
                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <button
                          onClick={() => goToQuestion(currentIdx - 1, true)}
                          disabled={currentIdx === 0}
                          className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-800 disabled:opacity-40 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Anterior</span>
                        </button>
                        <button
                          onClick={() => goToQuestion(currentIdx + 1, true)}
                          disabled={currentIdx >= questions.length - 1}
                          className="min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-40 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <span>Próxima</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Velocidade Rápida */}
                      <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                          <span>Velocidade</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                            {voicePrefs.rate.toFixed(2)}x
                          </span>
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                          {[0.9, 1.0, 1.15, 1.35, 1.6].map((r) => (
                            <button
                              key={r}
                              onClick={() => updateVoicePrefs({ rate: r })}
                              className={`min-h-[34px] rounded-lg text-xs font-semibold tabular-nums cursor-pointer ${
                                Math.abs(voicePrefs.rate - r) < 0.04
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {r}x
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Resumo do Controle Bluetooth Conectado */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Controle VR-Box Bluetooth
                        </span>
                        <button
                          onClick={() => setActiveTab('controller')}
                          className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Mapear botões
                        </button>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        {controller.connectedGamepads.length > 0
                          ? `Gamepad detectado: ${controller.connectedGamepads[0]}`
                          : 'Pronto para receber sinais via Gamepad (@+B), Teclado HID ou Mídia (@+A).'}
                      </p>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1 pt-1">
                        <div>
                          Opções A–E: <strong className="text-slate-800 dark:text-slate-200">{formatInputCodeLabel(controller.mapping.choiceNext[0])}</strong>
                        </div>
                        <div>
                          Confirmar: <strong className="text-slate-800 dark:text-slate-200">{formatInputCodeLabel(controller.mapping.confirmChoice[0])}</strong>
                        </div>
                        <div>
                          Próxima: <strong className="text-slate-800 dark:text-slate-200">{formatInputCodeLabel(controller.mapping.nextQuestion[0])}</strong>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )
            )}
          </>
        )}

        {/* =============================================================== */}
        {/* ABA 2: SELETOR DE VOZES DO NAVEGADOR & REPRODUÇÃO COM TELA OFF  */}
        {/* =============================================================== */}
        {activeTab === 'voices' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Seleção de Vozes Nativas */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Vozes Disponíveis no Navegador
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Prefira vozes marcadas como Neural ou Online (Edge/Chrome) para narração natural.
                  </p>
                </div>
                <button
                  onClick={refreshVoices}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Recarregar</span>
                </button>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={voicePrefs.showAllVoices}
                  onChange={(e) => updateVoicePrefs({ showAllVoices: e.target.checked })}
                  className="rounded border-slate-300 dark:border-slate-700"
                />
                <span>Mostrar todas as vozes instaladas no sistema (todos os idiomas)</span>
              </label>

              {/* Voz EN */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Voz em Inglês (Original USMLE)
                  </label>
                  <button
                    onClick={() => testVoice('en')}
                    className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Testar voz EN
                  </button>
                </div>
                <select
                  value={voicePrefs.enVoiceURI}
                  onChange={(e) => updateVoicePrefs({ enVoiceURI: e.target.value })}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">Automática (Melhor voz Neural/Online EN)</option>
                  {enVoices.map((v) => (
                    <option key={`en_${v.voiceURI}_${v.name}`} value={v.voiceURI}>
                      {formatVoiceLabel(v)}
                    </option>
                  ))}
                </select>
              </div>

              {/* Voz PT-BR */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Voz em Português (Tradução PT-BR)
                  </label>
                  <button
                    onClick={() => testVoice('pt')}
                    className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Testar voz PT-BR
                  </button>
                </div>
                <select
                  value={voicePrefs.ptVoiceURI}
                  onChange={(e) => updateVoicePrefs({ ptVoiceURI: e.target.value })}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">Automática (Melhor voz Neural/Online PT-BR)</option>
                  {ptVoices.map((v) => (
                    <option key={`pt_${v.voiceURI}_${v.name}`} value={v.voiceURI}>
                      {formatVoiceLabel(v)}
                    </option>
                  ))}
                </select>
              </div>

              {/* Velocidade e Tom */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="font-semibold text-slate-600 dark:text-slate-400">Velocidade</span>
                    <span className="font-mono tabular-nums font-semibold">{voicePrefs.rate.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min="0.7"
                    max="2.0"
                    step="0.05"
                    value={voicePrefs.rate}
                    onChange={(e) => updateVoicePrefs({ rate: parseFloat(e.target.value) })}
                    className="w-full accent-blue-600"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="font-semibold text-slate-600 dark:text-slate-400">Tom (Pitch)</span>
                    <span className="font-mono tabular-nums font-semibold">{voicePrefs.pitch.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min="0.75"
                    max="1.25"
                    step="0.05"
                    value={voicePrefs.pitch}
                    onChange={(e) => updateVoicePrefs({ pitch: parseFloat(e.target.value) })}
                    className="w-full accent-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* Comportamento em Segundo Plano & Corrida */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Reprodução com Tela Desligada & Fluxo Hands-Free
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Mantém a sessão de áudio ativa no Android/iOS quando você bloqueia o celular no bolso.
                </p>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {[
                  {
                    label: 'Manter áudio ativo com tela desligada (Media Session)',
                    desc: 'Usa canal de mídia HTML5 + Media Session API para impedir o sistema de pausar a voz.',
                    checked: settings.backgroundKeepAlive,
                    onChange: (v: boolean) => updateSettings({ backgroundKeepAlive: v })
                  },
                  {
                    label: 'Ler automaticamente ao ir para próxima questão',
                    desc: 'Inicia enunciado e alternativas assim que você avança.',
                    checked: settings.autoReadOnNext,
                    onChange: (v: boolean) => updateSettings({ autoReadOnNext: v })
                  },
                  {
                    label: 'Ler explicação automaticamente após responder',
                    desc: 'Anuncia se acertou/errou e já emenda na explicação oficial.',
                    checked: settings.autoReadExplanation,
                    onChange: (v: boolean) => updateSettings({ autoReadExplanation: v })
                  },
                  {
                    label: 'Na explicação automática, ler apenas o Educational Objective',
                    desc: 'Deixa o ritmo de corrida mais dinâmico e objetivo.',
                    checked: settings.readObjectiveOnlyOnAuto,
                    onChange: (v: boolean) => updateSettings({ readObjectiveOnlyOnAuto: v })
                  },
                  {
                    label: 'Sinais sonoros de confirmação (bipes suaves)',
                    desc: 'Tons distintos para foco de opção, acerto, erro e troca de questão.',
                    checked: settings.audioCuesEnabled,
                    onChange: (v: boolean) => updateSettings({ audioCuesEnabled: v })
                  },
                  {
                    label: 'Manter tela desperta (Wake Lock para Modo Bolso)',
                    desc: 'Necessário apenas se usar o VR-Box em Modo Jogo (@+B), pois o Android pausa Gamepads com a tela 100% apagada.',
                    checked: settings.wakeLockEnabled,
                    onChange: (v: boolean) => toggleWakeLock(v)
                  }
                ].map((opt) => (
                  <label
                    key={opt.label}
                    className="py-3 flex items-start justify-between gap-4 cursor-pointer"
                  >
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {opt.label}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {opt.desc}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={opt.checked}
                      onChange={(e) => opt.onChange(e.target.checked)}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 shrink-0"
                    />
                  </label>
                ))}
              </div>

              {/* Perfil dos 3 botões de mídia na tela bloqueada */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Comportamento dos botões de Mídia na Tela Bloqueada (VR-Box Modo @+A / Fone Bluetooth)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    onClick={() => updateSettings({ lockScreenProfile: 'quiz_3btn' })}
                    className={`p-3 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                      settings.lockScreenProfile === 'quiz_3btn'
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <div className="font-semibold">Resolver Quiz (3 Botões)</div>
                    <div className="text-[11px] opacity-80 mt-0.5">
                      Avançar = Alternativa A→E · Voltar = Confirmar Resposta · Play = Pausar
                    </div>
                  </button>
                  <button
                    onClick={() => updateSettings({ lockScreenProfile: 'nav_3btn' })}
                    className={`p-3 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                      settings.lockScreenProfile === 'nav_3btn'
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <div className="font-semibold">Navegação Direta</div>
                    <div className="text-[11px] opacity-80 mt-0.5">
                      Avançar = Próxima Questão · Voltar = Questão Anterior · Play = Pausar
                    </div>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =============================================================== */}
        {/* ABA 3: MAPEAMENTO DO CONTROLE BLUETOOTH VR-BOX                  */}
        {/* =============================================================== */}
        {activeTab === 'controller' && (
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 items-start">
            {/* Lista de Ações Mapeáveis */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Mapeamento de Botões do Controle VR-Box
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Clique em <strong>Mapear</strong> em qualquer ação e aperte o botão ou mova o joystick do seu controle Bluetooth.
                  </p>
                </div>
                {controller.capturingAction && (
                  <button
                    onClick={() => controller.setCapturingAction(null)}
                    className="min-h-[38px] px-3 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Cancelar captura
                  </button>
                )}
              </div>

              {/* Presets prontos */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(Object.keys(CONTROLLER_PRESETS) as ControllerPresetId[]).map((presetKey) => {
                  const p = CONTROLLER_PRESETS[presetKey];
                  return (
                    <button
                      key={presetKey}
                      onClick={() => {
                        controller.applyPreset(presetKey);
                        showToast(`Perfil "${p.name}" aplicado.`);
                      }}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-blue-500 bg-slate-50 dark:bg-slate-950 text-left transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {p.name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                        {p.subtitle}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Tabela de Ações */}
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {CONTROLLER_ACTIONS.map((act) => {
                  const isCapturing = controller.capturingAction === act.id;
                  const bindings = controller.mapping[act.id] || [];
                  return (
                    <div
                      key={act.id}
                      className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        isCapturing ? 'bg-blue-50/70 dark:bg-blue-950/30 -mx-3 px-3 rounded-xl' : ''
                      }`}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {act.label}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {act.shortDesc}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <span className="text-xs font-mono text-slate-700 dark:text-slate-300">
                          {bindings.length > 0
                            ? bindings.map(formatInputCodeLabel).join(' / ')
                            : 'Sem botão'}
                        </span>
                        <button
                          onClick={() =>
                            controller.setCapturingAction(isCapturing ? null : act.id)
                          }
                          className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            isCapturing
                              ? 'bg-blue-600 text-white'
                              : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:border-blue-500'
                          }`}
                        >
                          {isCapturing ? 'Aperte um botão...' : 'Mapear'}
                        </button>
                        {bindings.length > 0 && (
                          <button
                            onClick={() => controller.clearBindingsForAction(act.id)}
                            className="min-h-[38px] px-2 rounded-lg text-slate-400 hover:text-rose-500 cursor-pointer"
                            title="Limpar botões desta ação"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Coluna Direita: Guia do VR-Box + Monitor de Sinais em Tempo Real */}
            <div className="space-y-4">
              {/* Guia Prático VR-Box */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Como usar o VR-Box na corrida
                </h3>
                <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  <div>
                    <strong className="text-slate-900 dark:text-slate-100">1. Pareie no Bluetooth do celular</strong>{' '}
                    (geralmente aparece como <span className="font-mono">VR BOX</span> ou <span className="font-mono">MOCUTE</span>).
                  </div>
                  <div>
                    <strong className="text-slate-900 dark:text-slate-100">2. Opção A — Tela 100% desligada (@ + A):</strong>{' '}
                    Segure <span className="font-mono">@ + A</span> no VR-Box (Modo Música). Ative o perfil <em>Resolver Quiz (3 Botões)</em> na aba Vozes & Tela Off. Os botões de faixa avançam de A até E, confirmam a resposta e leem a explicação mesmo com o celular bloqueado no bolso.
                  </div>
                  <div>
                    <strong className="text-slate-900 dark:text-slate-100">3. Opção B — Todos os botões + Joystick (@ + B):</strong>{' '}
                    Segure <span className="font-mono">@ + B</span> no VR-Box (Modo Gamepad) e ative o botão <strong>Modo Bolso</strong> no topo. A tela fica toda preta (OLED, economia de bateria e zero toque acidental) e todos os botões + joystick funcionam instantaneamente.
                  </div>
                </div>
              </div>

              {/* Monitor de Sinais Recebidos */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Monitor de Sinais ao Vivo
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {controller.connectedGamepads.length > 0 ? 'Gamepad ativo' : 'Aguardando sinal'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Aperte qualquer botão no seu VR-Box para verificar exatamente qual sinal o navegador está recebendo:
                </p>

                {controller.recentSignals.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-4 text-center text-xs text-slate-400">
                    Nenhum botão pressionado ainda
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {controller.recentSignals.map((sig, i) => (
                      <div key={`${sig.timestamp}_${i}`} className="py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {sig.label}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {sig.code} · {sig.source}
                          </div>
                        </div>
                        <span className="text-[11px] text-blue-600 dark:text-blue-400 font-medium shrink-0">
                          {sig.matchedAction
                            ? CONTROLLER_ACTIONS.find((a) => a.id === sig.matchedAction)?.label.split(' ')[0]
                            : 'Sem ação'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* =============================================================== */}
        {/* ABA 4: FILA DE QUESTÕES DO BLOCO & BIBLIOTECA DE ARQUIVOS .MD   */}
        {/* =============================================================== */}
        {activeTab === 'queue' && (
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">
            {/* Lista de Questões */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {activePack ? activePack.name : 'Nenhum bloco carregado'}
                </h2>
                <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  {(
                    [
                      { id: 'all', label: `Todas (${questions.length})` },
                      { id: 'unanswered', label: 'Abertas' },
                      { id: 'wrong', label: `Erradas (${sessionStats.wrong})` },
                      { id: 'flagged', label: `Sinalizadas (${sessionStats.flagged})` }
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setQueueFilter(f.id)}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                        queueFilter === f.id
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredQueue.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Nenhuma questão neste filtro.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredQueue.map((q) => {
                    const realIdx = questions.findIndex((item) => item.id === q.id);
                    const att = attempts[q.id];
                    const isCurr = realIdx === currentIdx;
                    return (
                      <button
                        key={q.id}
                        onClick={() => {
                          goToQuestion(realIdx, false);
                          setActiveTab('player');
                        }}
                        className={`w-full py-3 px-2.5 text-left flex items-center justify-between gap-3 rounded-lg transition-colors cursor-pointer ${
                          isCurr
                            ? 'bg-blue-50 dark:bg-blue-950/40'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate tabular-nums">
                            #{q.index} · QID {q.qid} · {q.subject}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {q.stem.slice(0, 110)}...
                          </div>
                        </div>
                        <div className="text-xs font-semibold shrink-0 tabular-nums">
                          {att?.isCorrect === true ? (
                            <span className="text-emerald-600 dark:text-emerald-400">Correta ({att.selectedChoice})</span>
                          ) : att?.isCorrect === false ? (
                            <span className="text-rose-600 dark:text-rose-400">Erro ({att.selectedChoice}→{q.correctChoice})</span>
                          ) : (
                            <span className="text-slate-400">Pendente</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Biblioteca de Arquivos .MD Salvos */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Blocos .MD Salvos ({packs.length})
                </h3>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  + Adicionar
                </button>
              </div>

              {packs.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Nenhum arquivo salvo ainda. Suba um .MD para começar.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {packs.map((pack) => {
                    const isSelected = pack.id === activePack?.id;
                    return (
                      <div key={pack.id} className="py-2.5 flex items-center justify-between gap-2">
                        <button
                          onClick={() => {
                            setActivePackId(pack.id);
                            setCurrentIdx(0);
                            setFocusedChoiceIdx(-1);
                            setAttempts({});
                            stopSpeaking(false);
                            setActiveTab('player');
                          }}
                          className="flex-1 text-left min-w-0 cursor-pointer"
                        >
                          <div
                            className={`text-sm font-medium truncate ${
                              isSelected ? 'text-blue-600 dark:text-blue-400 font-semibold' : 'text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {pack.name}
                          </div>
                          <div className="text-xs text-slate-500 tabular-nums">
                            {pack.questions.length} questões
                          </div>
                        </button>
                        <button
                          onClick={() => handleDeletePack(pack.id)}
                          className="p-2 text-slate-400 hover:text-rose-500 cursor-pointer"
                          title="Excluir bloco"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
