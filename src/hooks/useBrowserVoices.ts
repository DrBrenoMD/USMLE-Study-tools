import { useState, useEffect, useCallback, useMemo } from 'react';

export interface BrowserVoicePreferences {
  enVoiceURI: string;
  ptVoiceURI: string;
  rate: number;
  pitch: number;
  showAllVoices: boolean;
}

const STORAGE_KEY = 'usmle_browser_tts_voice_prefs_v1';

const DEFAULT_PREFS: BrowserVoicePreferences = {
  enVoiceURI: '',
  ptVoiceURI: '',
  rate: 1.1,
  pitch: 1.0,
  showAllVoices: false
};

function loadStoredPrefs(): BrowserVoicePreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    return {
      enVoiceURI: typeof parsed.enVoiceURI === 'string' ? parsed.enVoiceURI : '',
      ptVoiceURI: typeof parsed.ptVoiceURI === 'string' ? parsed.ptVoiceURI : '',
      rate: typeof parsed.rate === 'number' && parsed.rate >= 0.5 && parsed.rate <= 2.5 ? parsed.rate : 1.1,
      pitch: typeof parsed.pitch === 'number' && parsed.pitch >= 0.5 && parsed.pitch <= 1.5 ? parsed.pitch : 1.0,
      showAllVoices: Boolean(parsed.showAllVoices)
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function scoreVoiceQuality(v: SpeechSynthesisVoice, targetLang: 'en' | 'pt'): number {
  let score = 0;
  const name = v.name || '';
  const lang = (v.lang || '').toLowerCase();

  if (targetLang === 'pt') {
    if (lang.startsWith('pt-br') || lang.startsWith('pt_br')) score += 60;
    else if (lang.startsWith('pt')) score += 30;
  } else {
    if (lang.startsWith('en-us') || lang.startsWith('en_us')) score += 60;
    else if (lang.startsWith('en-gb') || lang.startsWith('en_gb')) score += 45;
    else if (lang.startsWith('en')) score += 30;
  }

  if (/online.*natural|natural/i.test(name)) score += 50;
  if (/neural|enhanced|premium|siri/i.test(name)) score += 40;
  if (/google/i.test(name)) score += 35;
  if (/microsoft/i.test(name)) score += 28;
  if (/(aria|guy|jenny|andrew|ava|brian|emma|samantha|daniel|francisca|antonio|thalita|luciana|raquel)/i.test(name)) {
    score += 22;
  }
  if (!v.localService) score += 12; // Cloud / Online voices are usually far less robotic
  if (/espeak|festival|eloquence/i.test(name)) score -= 40;

  return score;
}

export function formatVoiceLabel(v: SpeechSynthesisVoice): string {
  const qualityTag = /natural|neural/i.test(v.name)
    ? 'Neural'
    : !v.localService
    ? 'Online'
    : 'Local';
  return `${v.name} (${v.lang}) · ${qualityTag}`;
}

export function useBrowserVoices() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [prefs, setPrefs] = useState<BrowserVoicePreferences>(loadStoredPrefs);

  const refreshVoices = useCallback(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const loaded = window.speechSynthesis.getVoices() || [];
    if (loaded.length > 0) {
      setVoices([...loaded]);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    refreshVoices();

    const handleVoicesChanged = () => refreshVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', handleVoicesChanged);
    if ('onvoiceschanged' in window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = handleVoicesChanged;
    }

    // Mobile Chrome / Safari sometimes populate voices asynchronously without firing onvoiceschanged
    const t1 = setTimeout(refreshVoices, 200);
    const t2 = setTimeout(refreshVoices, 800);
    const t3 = setTimeout(refreshVoices, 2000);

    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', handleVoicesChanged);
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [refreshVoices]);

  const updatePrefs = useCallback((partial: Partial<BrowserVoicePreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...partial };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const enVoices = useMemo(() => {
    const filtered = prefs.showAllVoices
      ? voices
      : voices.filter((v) => /^en/i.test(v.lang || ''));
    const list = filtered.length > 0 ? filtered : voices;
    return [...list].sort((a, b) => scoreVoiceQuality(b, 'en') - scoreVoiceQuality(a, 'en'));
  }, [voices, prefs.showAllVoices]);

  const ptVoices = useMemo(() => {
    const filtered = prefs.showAllVoices
      ? voices
      : voices.filter((v) => /^pt/i.test(v.lang || ''));
    const list = filtered.length > 0 ? filtered : voices;
    return [...list].sort((a, b) => scoreVoiceQuality(b, 'pt') - scoreVoiceQuality(a, 'pt'));
  }, [voices, prefs.showAllVoices]);

  const resolveVoice = useCallback(
    (lang: 'en' | 'pt'): SpeechSynthesisVoice | null => {
      const all =
        voices.length > 0
          ? voices
          : typeof window !== 'undefined' && 'speechSynthesis' in window
          ? window.speechSynthesis.getVoices() || []
          : [];
      if (all.length === 0) return null;

      const selectedUri = lang === 'pt' ? prefs.ptVoiceURI : prefs.enVoiceURI;
      if (selectedUri) {
        const exact = all.find((v) => v.voiceURI === selectedUri || v.name === selectedUri);
        if (exact) return exact;
      }

      const pool = all.filter((v) => (lang === 'pt' ? /^pt/i.test(v.lang) : /^en/i.test(v.lang)));
      const ranked = [...(pool.length > 0 ? pool : all)].sort(
        (a, b) => scoreVoiceQuality(b, lang) - scoreVoiceQuality(a, lang)
      );
      return ranked[0] || null;
    },
    [voices, prefs.enVoiceURI, prefs.ptVoiceURI]
  );

  const testVoice = useCallback(
    (lang: 'en' | 'pt') => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      try {
        window.speechSynthesis.cancel();
        const sample =
          lang === 'pt'
            ? 'Olá! Esta é a voz escolhida para narrar suas questões do USMLE em português.'
            : 'Hello! This is your selected browser voice for USMLE clinical vignettes in English.';
        const u = new SpeechSynthesisUtterance(sample);
        u.lang = lang === 'pt' ? 'pt-BR' : 'en-US';
        u.rate = prefs.rate;
        u.pitch = prefs.pitch;
        const chosen = resolveVoice(lang);
        if (chosen) u.voice = chosen;
        window.speechSynthesis.speak(u);
      } catch {}
    },
    [prefs.rate, prefs.pitch, resolveVoice]
  );

  return {
    voices,
    enVoices,
    ptVoices,
    prefs,
    updatePrefs,
    resolveVoice,
    testVoice,
    refreshVoices
  };
}
