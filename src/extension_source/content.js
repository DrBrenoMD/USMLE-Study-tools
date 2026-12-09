// =========================================================================
// Assistente de Questões por Voz + Integração Pacer (Cross-Tab Storage Sync)
// =========================================================================

// --- Configurações Iniciais ---
let configAtual = { 
    cmdLer: 'ler questão, read question', cmdRepEnunciado: 'repetir enunciado, read prompt',
    cmdRepAlt: 'repetir alternativas, read options', cmdProx: 'próxima, next', cmdAnt: 'anterior, previous',
    cmdSubmit: 'enviar, submit', cmdParar: 'parar, stop', cmdSel: 'selecionar, marcar, select',
    cmdExplicacao: 'explicação, explanation', cmdObjetivo: 'objetivo, objective',
    kbLer: 'alt+l', kbRepEnunciado: 'alt+e', kbRepAlt: 'alt+a', kbExp: 'alt+x', kbObj: 'alt+o',
    kbProx: 'alt+n', kbAnt: 'alt+b', kbSubmit: 'alt+enter', kbPlay: 'alt+p', kbStop: 'alt+s',
    kbPrevPhrase: 'alt+arrowleft', kbNextPhrase: 'alt+arrowright',
    vozEscolhida: 'default', velocidadeVoz: 1.1, autoRead: false,
    ocultarTodosFlutuantes: false,
    ocultarNotificacoes: false,
    ocultarBotoesFlutuantes: false,
    ocultarBarraTtsFlutuante: false,
    silenciarAvisosSonoros: false,
    ocultarDestaquesTts: false
};

let configCarregada = false;

function aplicarConfiguracoes(result) {
    configCarregada = true;
    Object.keys(configAtual).forEach(key => { if (result[key] !== undefined) configAtual[key] = result[key]; });
    if (typeof aplicarVisibilidadeElementosExtensao === 'function') {
        aplicarVisibilidadeElementosExtensao();
    }
}
chrome.storage.local.get(Object.keys(configAtual), aplicarConfiguracoes);

// --- Ponte Universal entre Abas (Sincronização com o Pacer) ---
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local') {
        let mudouVisibilidade = false;
        const visKeys = [
            'ocultarTodosFlutuantes',
            'ocultarNotificacoes',
            'ocultarBotoesFlutuantes',
            'ocultarBarraTtsFlutuante',
            'silenciarAvisosSonoros',
            'ocultarDestaquesTts'
        ];
        for (let [key, { newValue }] of Object.entries(changes)) {
            if (configAtual[key] !== undefined) {
                configAtual[key] = newValue;
                if (visKeys.includes(key)) mudouVisibilidade = true;
            }
        }
        if (mudouVisibilidade && typeof aplicarVisibilidadeElementosExtensao === 'function') {
            aplicarVisibilidadeElementosExtensao();
        }
        // Se este script estiver rodando na aba onde o Pacer está aberto, ele repassa o evento para a página
        if (changes.pacer_action && changes.pacer_action.newValue) {
            const act = changes.pacer_action.newValue;
            window.postMessage(act, "*");
            try {
                localStorage.setItem('pacer_action', JSON.stringify(act));
            } catch(e) {}
        }
    }
});

let pacerWindow = null;
let pacerLastTrigger = 0;
let lastDetectedQId = null;
let lastDetectedQIndex = null;
let lastDetectedPhase = null;

// Rastreamento contínuo de tempo por questão e revisão
let timestampInicioQuestao = Date.now();
let timestampInicioReview = null;
let currentTrackedQId = null;

function detectarDadosQuestaoQBank() {
    let qNumber = null;
    let totalQ = null;
    let qId = typeof extrairIdQuestaoAtual === 'function' ? extrairIdQuestaoAtual() : '';

    if (qId && qId !== currentTrackedQId) {
        currentTrackedQId = qId;
        timestampInicioQuestao = Date.now();
        timestampInicioReview = null;
    }

    // 1. Procura texto tipo "Question 5 of 40", "Item 5 of 40", "Questão 5 de 40", "5 / 40"
    const regexFull = /(?:Question|Item|Quest[aã]o)\s*[:#]?\s*(\d+)\s*(?:of|\/|de)\s*(\d+)/i;
    const regexShort = /\b(\d+)\s*(?:of|\/|de)\s*(\d+)\b/i;

    const candidateEls = Array.from(document.querySelectorAll('header, nav, [class*="header"], [class*="toolbar"], [class*="nav"], [class*="topbar"], [class*="status"], span, div, p, h1, h2, h3, h4, h5, h6'));
    
    for (const el of candidateEls) {
        if (el.children.length > 3) continue;
        const txt = (el.innerText || el.textContent || '').trim();
        if (txt.length > 60) continue;

        const mFull = txt.match(regexFull);
        if (mFull && mFull[1] && mFull[2]) {
            const num = parseInt(mFull[1], 10);
            const tot = parseInt(mFull[2], 10);
            if (num > 0 && tot >= num && tot < 500) {
                qNumber = num;
                totalQ = tot;
                break;
            }
        }
    }

    if (!qNumber) {
        for (const el of candidateEls) {
            if (el.children.length > 2) continue;
            const txt = (el.innerText || el.textContent || '').trim();
            if (txt.length > 20) continue;

            const mShort = txt.match(regexShort);
            if (mShort && mShort[1] && mShort[2]) {
                const num = parseInt(mShort[1], 10);
                const tot = parseInt(mShort[2], 10);
                if (num > 0 && tot >= num && tot <= 200) {
                    qNumber = num;
                    totalQ = tot;
                    break;
                }
            }
        }
    }

    // 2. Procura botões numéricos na barra de navegação de questões (Q1, Q2, ..., Q40)
    if (!qNumber) {
        const navItems = Array.from(document.querySelectorAll('[data-question-index], [data-q-index], .q-item, .question-number, button[class*="question-nav"], [class*="item-number"]'));
        if (navItems.length > 1) {
            totalQ = navItems.length;
            const activeItem = navItems.find(item => 
                item.classList.contains('active') || 
                item.classList.contains('selected') || 
                item.classList.contains('current') || 
                item.getAttribute('aria-current') === 'true' || 
                item.getAttribute('aria-selected') === 'true'
            );
            if (activeItem) {
                const numTxt = (activeItem.innerText || activeItem.textContent || '').replace(/\D/g, '');
                if (numTxt) {
                    qNumber = parseInt(numTxt, 10);
                } else {
                    qNumber = navItems.indexOf(activeItem) + 1;
                }
            }
        }
    }

    // 3. Detecção da Fase (Solve vs Review no modo Tutored)
    const expDirect = document.querySelector('.explanation, [class*="explanation" i], [id*="explanation" i], [data-testid*="explanation" i]');
    const hasExpDirect = Boolean(expDirect && (expDirect.innerText || '').trim().length > 30 && expDirect.offsetParent !== null);

    const hasExpHeader = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, span, strong, div.font-bold')).some(el => {
        const t = (el.textContent || '').trim();
        return /^(?:Explanation|Educational\s*Objective|Key\s*Points?|Gabarito\s*Comentado)$/i.test(t) && el.offsetParent !== null;
    });

    const alertDiv = document.querySelector('div[role="alert"], [class*="border-l-red"], [class*="border-l-green"], .result-banner');
    const hasAlert = Boolean(alertDiv && (alertDiv.innerText || '').trim().length > 0 && alertDiv.offsetParent !== null);

    const hasResultInChoices = Boolean(
        document.querySelector('.choices-container .text-emerald-600, .choices-container .text-rose-600, table.choices [class*="green"], table.choices [class*="red"], .choice-row [class*="green"], tr:has(.lucide-check), tr:has(.lucide-x)')
    );

    const allButtons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]'));
    const btnSubmit = allButtons.find(b => {
        const txt = (b.textContent || b.getAttribute('value') || b.getAttribute('title') || '').trim();
        return /^(?:Submit|Confirm|Confirmar|Check\s*Answer|Responder)$/i.test(txt);
    });
    const hasActiveSubmit = Boolean(btnSubmit && !btnSubmit.disabled && btnSubmit.offsetParent !== null);

    let phase = 'solve';
    if (hasExpDirect || hasExpHeader || hasAlert || hasResultInChoices) {
        phase = 'review';
    } else if (hasActiveSubmit) {
        phase = 'solve';
    }

    return {
        qId,
        questionIndex: qNumber || currentQNumberExt,
        totalQuestions: totalQ,
        phase
    };
}

function notificarPacer(isNext, isSubmit, isPrev, explicitQIndex = null) {
    // Só notifica o Pacer se a página atual for comprovadamente uma sessão de resolução do Q-Bank
    if (!isPaginaResolucaoQBank()) return;

    const now = Date.now();
    if (now - pacerLastTrigger > 300) {
        pacerLastTrigger = now;
        const qData = detectarDadosQuestaoQBank();
        const targetQ = explicitQIndex || qData.questionIndex;
        let phase = isSubmit ? 'review' : qData.phase;

        const actionId = `pacer-${now}-${Math.random().toString(36).substring(2, 7)}`;
        const payload = {
            type: "PACER_BTN_CLICK",
            actionId: actionId,
            id: actionId,
            isNext: Boolean(isNext),
            isSubmit: Boolean(isSubmit),
            isPrev: Boolean(isPrev),
            questionIndex: targetQ,
            totalQuestions: qData.totalQuestions,
            phase: phase,
            qId: qData.qId,
            ts: now,
            isQBankSession: true,
            sourceOrigin: window.location.origin,
            sourceHref: window.location.href
        };

        // 1. Canal direto via janela aberta
        if (pacerWindow && !pacerWindow.closed) {
            try { pacerWindow.postMessage(payload, "*"); } catch(e) {}
        }

        // 2. BroadcastChannel para comunicação instantânea entre abas
        try {
            const bc = new BroadcastChannel('usmle_pacer_sync');
            bc.postMessage(payload);
            setTimeout(() => bc.close(), 1000);
        } catch(e) {}

        // 3. Canal Universal via Storage da Extensão e LocalStorage
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({ pacer_action: payload });
        }
        try {
            localStorage.setItem('pacer_action', JSON.stringify(payload));
            window.dispatchEvent(new CustomEvent('pacer_action', { detail: payload }));
            window.postMessage(payload, '*');
        } catch(e) {}

        // 4. Notificar Background Worker para injetar e repassar a todas as abas abertas da aplicação
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
                type: 'DISPATCH_PACER_ACTION',
                action: payload
            }, () => {});
        }

        // 5. Atualizar Pacer embutido da Extensão em segundo plano
        atualizarPacerEmbutido(isNext, isSubmit, isPrev);
    }
}

function atualizarPacerEmbutido(isNext, isSubmit, isPrev) {
    if (!isPaginaResolucaoQBank()) return;
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.get(['pacer_state'], function(res) {
        let pState = res.pacer_state;
        if (!pState || !pState.isActive || pState.isPaused) return;

        const trig = pState.triggerMode || 'both';
        let shouldAdvance = false;
        let shouldGoBack = false;

        if (trig === 'next' && isNext) shouldAdvance = true;
        else if (trig === 'submit' && isSubmit) shouldAdvance = true;
        else if (trig === 'both' && (isNext || isSubmit)) shouldAdvance = true;

        if (isPrev) shouldGoBack = true;

        if (shouldAdvance) {
            pState.completedQuestionsTime = pState.completedQuestionsTime || [];
            pState.completedQuestionsTime.push(Math.max(1, pState.currentQuestionTime || 1));
            pState.currentQuestionTime = 0;

            if (pState.currentQ < pState.totalQ) {
                pState.currentQ += 1;
                chrome.storage.local.set({ pacer_state: pState });
                if (pState.soundEnabled !== false) {
                    tocarBipPacer(880);
                }
            } else {
                pState.isActive = false;
                pState.isFinished = true;
                chrome.storage.local.set({ pacer_state: pState });
                if (pState.soundEnabled !== false) {
                    tocarBipPacer(1040);
                }
            }
        } else if (shouldGoBack && pState.currentQ > 1) {
            pState.currentQ -= 1;
            if (pState.completedQuestionsTime && pState.completedQuestionsTime.length > 0) {
                pState.currentQuestionTime = pState.completedQuestionsTime.pop();
            } else {
                pState.currentQuestionTime = 0;
            }
            chrome.storage.local.set({ pacer_state: pState });
        }
    });
}

function tocarBipPacer(freq = 880) {
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.25, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.25);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.25);
    } catch(e) {}
}

// --- CSS da Barra Flutuante e Destaques ---
const styleCustom = document.createElement('style');
styleCustom.innerHTML = `
    .voz-highlight { background-color: #facc15 !important; color: #000 !important; border-radius: 2px; box-shadow: 0 0 3px #eab308; transition: background-color 0.05s ease-in-out; }
    #qbankly-tts-launcher {
        position: fixed; bottom: 20px; right: 20px; background: #004976; color: white; width: 45px; height: 45px;
        border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 20px; 
        cursor: pointer; z-index: 999998; box-shadow: 0 4px 10px rgba(0,0,0,0.3); transition: 0.2s;
    }
    #qbankly-tts-launcher:hover { transform: scale(1.1); }
    #qbankly-tts-bar {
        position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
        background: rgba(0, 73, 118, 0.95); color: white; display: none; gap: 15px; padding: 12px 20px;
        border-radius: 50px; z-index: 999999; box-shadow: 0 4px 15px rgba(0,0,0,0.5);
        align-items: center; justify-content: center; backdrop-filter: blur(5px); border: 1px solid #005f9e;
    }
    #qbankly-tts-bar button { background: none; border: none; color: white; font-size: 20px; cursor: pointer; transition: 0.2s; padding: 0; outline: none; }
    #qbankly-tts-bar button:hover { transform: scale(1.2); text-shadow: 0 0 10px rgba(255,255,255,0.8); }
    #tts-drag-handle { cursor: grab; padding-right: 5px; opacity: 0.7; user-select: none; font-size: 18px; display: flex; align-items: center; }
    #tts-drag-handle:active { cursor: grabbing; }
    #tts-btn-close { font-size: 14px !important; margin-left: 5px; opacity: 0.7; }
    #tts-btn-close:hover { opacity: 1; color: #ff4444 !important; }

    /* --- Botão Flutuante Discreto na Margem DIREITA e Aba Vertical (Flashcards) --- */
    #qbankly-card-launcher {
        position: fixed !important;
        top: 50% !important;
        right: 0px !important;
        left: auto !important;
        transform: translateY(-50%) !important;
        background: linear-gradient(180deg, #1d4ed8, #3b82f6) !important;
        color: white !important;
        padding: 12px 6px !important;
        border-radius: 12px 0 0 12px !important;
        display: none;
        flex-direction: column !important;
        align-items: center !important;
        justify-content: center !important;
        font-size: 11px !important;
        font-weight: bold !important;
        cursor: pointer !important;
        z-index: 2147483647 !important;
        box-shadow: -4px 0 16px rgba(0,0,0,0.35) !important;
        border: 1px solid rgba(255,255,255,0.4) !important;
        border-right: none !important;
        transition: 0.2s !important;
        user-select: none !important;
    }
    #qbankly-card-launcher:hover {
        padding-left: 10px !important;
        background: linear-gradient(180deg, #1e40af, #2563eb) !important;
    }
    #qbankly-card-launcher .card-icon { font-size: 14px; margin-bottom: 2px; }
    #qbankly-card-launcher .card-label {
        writing-mode: vertical-rl; text-orientation: mixed; letter-spacing: 2px;
        text-transform: uppercase; font-size: 9px; font-weight: 800; margin: 3px 0;
    }
    #qbankly-card-launcher .card-badge {
        font-size: 8px; font-family: monospace; background: rgba(255,255,255,0.25);
        padding: 2px 3px; border-radius: 4px;
    }

    #qbankly-card-drawer {
        position: fixed !important;
        top: 0px !important;
        right: 0px !important;
        left: auto !important;
        width: 360px !important;
        height: 100vh !important;
        background: #0f172a !important;
        color: #f8fafc !important;
        z-index: 2147483647 !important;
        box-shadow: -8px 0 35px rgba(0,0,0,0.6) !important;
        border-left: 2px solid #334155 !important;
        border-right: none !important;
        display: none;
        flex-direction: column !important;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important;
        box-sizing: border-box !important;
        text-align: left !important;
    }
    #qbankly-card-drawer * { box-sizing: border-box; }
    #qbankly-card-drawer.open { display: flex !important; }
`;
document.head.appendChild(styleCustom);

// --- Criação da Barra Flutuante Arrastável ---
function criarBarraUI() {
    if (document.getElementById('qbankly-tts-bar')) return;

    const launcher = document.createElement('div');
    launcher.id = 'qbankly-tts-launcher';
    launcher.innerHTML = '🔊';
    launcher.title = 'Abrir Leitor';
    launcher.style.display = 'none';
    document.body.appendChild(launcher);

    const bar = document.createElement('div');
    bar.id = 'qbankly-tts-bar';
    bar.innerHTML = `
        <div id="tts-drag-handle" title="Arraste para mover">⠿</div>
        <button id="tts-btn-prev" title="Frase Anterior">⏮️</button>
        <button id="tts-btn-play" title="Play / Pause">⏸️</button>
        <button id="tts-btn-stop" title="Parar Leitura">⏹️</button>
        <button id="tts-btn-next" title="Próxima Frase">⏭️</button>
        <button id="tts-btn-close" title="Minimizar">✖</button>
    `;
    document.body.appendChild(bar);

    launcher.addEventListener('click', () => { launcher.style.display = 'none'; bar.style.display = 'flex'; });
    document.getElementById('tts-btn-close').addEventListener('click', () => { bar.style.display = 'none'; launcher.style.display = 'flex'; });

    const handle = document.getElementById('tts-drag-handle');
    handle.onmousedown = function(event) {
        event.preventDefault();
        let shiftX = event.clientX - bar.getBoundingClientRect().left;
        let shiftY = event.clientY - bar.getBoundingClientRect().top;
        function moveAt(pageX, pageY) {
            bar.style.left = pageX - shiftX + 'px';
            bar.style.top = pageY - shiftY + 'px';
            bar.style.transform = 'none'; bar.style.bottom = 'auto'; bar.style.right = 'auto';
        }
        function onMouseMove(event) { moveAt(event.pageX, event.pageY); }
        document.addEventListener('mousemove', onMouseMove);
        document.onmouseup = function() { document.removeEventListener('mousemove', onMouseMove); document.onmouseup = null; };
    };
    handle.ondragstart = () => false;

    document.getElementById('tts-btn-prev').addEventListener('click', () => navegarFrase(-1));
    document.getElementById('tts-btn-play').addEventListener('click', () => alternarPlayPause());
    document.getElementById('tts-btn-stop').addEventListener('click', () => pararLeitura());
    document.getElementById('tts-btn-next').addEventListener('click', () => navegarFrase(1));
}

function atualizarBarraUI(estado) {
    if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarBarraTtsFlutuante) {
        esconderBarraUI();
        return;
    }
    const bar = document.getElementById('qbankly-tts-bar');
    const launcher = document.getElementById('qbankly-tts-launcher');
    if (!bar) criarBarraUI();
    const finalBar = document.getElementById('qbankly-tts-bar');
    const finalLauncher = document.getElementById('qbankly-tts-launcher');
    if (finalBar && finalLauncher && finalLauncher.style.display !== 'flex') {
        finalBar.style.display = 'flex';
    }
    const btnPlay = document.getElementById('tts-btn-play');
    if (btnPlay) btnPlay.innerText = estado === 'pausado' ? '▶️' : '⏸️';
}

function esconderBarraUI() {
    const bar = document.getElementById('qbankly-tts-bar');
    const launcher = document.getElementById('qbankly-tts-launcher');
    if (bar) bar.style.display = 'none';
    if (launcher) launcher.style.display = 'none';
}

// =========================================================================
// Módulo de Flashcards Q-Bank & Qbankly API Bridge
// =========================================================================
let flashcardWindowRef = null;
let currentQNumberExt = 1;
let lastImportedQId = null;

// Cache em memória separado por namespace (qid de exibição vs internalQuestionId de banco) para impedir colisões entre questões distintas
const liveApiByQid = new Map();
const liveApiByInternalId = new Map();
let lastInterceptedApiQuestion = null;
let lastQueuedWrongQid = null;
let interceptorBufferAcknowledged = false;

function isRealNumericQid(val) {
    if (val === undefined || val === null) return false;
    const s = String(val).trim();
    if (!s || s === 'N/A' || s === 'null' || s === 'undefined') return false;
    if (/^Q-\d+$/i.test(s)) return false;
    return true;
}

function isInsideExtensionUi(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
        el.closest(
            '#qbankly-card-drawer, #qbankly-card-launcher, #qbankly-tts-bar, #qbankly-tts-launcher, #qbankly-toast-container, #qbankly-remote-qr-modal, [data-qbankly-ext-ui]'
        )
    );
}

function storeLiveApiQuestion(q, options = {}) {
    if (!q || typeof q !== 'object') return;
    const hasExplicitTitle = q.hasExplicitTitle !== false;
    if (isRealNumericQid(q.qid) && (hasExplicitTitle || !q.internalQuestionId || String(q.qid) !== String(q.internalQuestionId))) {
        liveApiByQid.set(String(q.qid), q);
    }
    if (isRealNumericQid(q.internalQuestionId)) {
        liveApiByInternalId.set(String(q.internalQuestionId), q);
    }
    if (!options.isReplay || options.isLastReplay) {
        lastInterceptedApiQuestion = q;
    }
}

function lookupLiveApiQuestion(domQId) {
    if (isRealNumericQid(domQId)) {
        const key = String(domQId).trim();
        const byQid = liveApiByQid.get(key);
        if (byQid) return byQid;

        const byInt = liveApiByInternalId.get(key);
        if (
            byInt &&
            !(byInt.hasExplicitTitle && isRealNumericQid(byInt.qid) && String(byInt.qid) !== key)
        ) {
            return byInt;
        }

        if (
            lastInterceptedApiQuestion &&
            (String(lastInterceptedApiQuestion.qid) === key ||
                (!lastInterceptedApiQuestion.hasExplicitTitle &&
                    String(lastInterceptedApiQuestion.internalQuestionId) === key))
        ) {
            return lastInterceptedApiQuestion;
        }
        return null;
    }

    return lastInterceptedApiQuestion || null;
}

// Escuta mensagens vindas do interceptor.js (world: "MAIN")
window.addEventListener('message', (event) => {
    if (!event.data || event.data.source !== 'QBANKLY_MAIN_INTERCEPTOR') return;

    if (event.data.type === 'QBANKLY_BUFFER_REPLAY_DONE') {
        interceptorBufferAcknowledged = true;
        return;
    }

    if (event.data.type === 'QBANKLY_AUTH_TOKEN' && event.data.payload && event.data.payload.token) {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
                type: 'SAVE_QBANKLY_AUTH_TOKEN',
                token: event.data.payload.token,
                url: event.data.href || window.location.href
            }, () => {});
        }
    }

    if (event.data.type === 'QBANKLY_API_RESPONSE' && event.data.payload) {
        interceptorBufferAcknowledged = true;
        const isReplay = Boolean(event.data.isReplay);
        const isLastReplay = Boolean(event.data.isLastReplay);
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
                type: 'PROCESS_INTERCEPTED_QBANKLY_PAYLOAD',
                url: event.data.payload.url,
                data: event.data.payload.data,
                questionNumber: currentQNumberExt,
                isReplay: isReplay
            }, (resp) => {
                if (resp && resp.success && resp.kind === 'question_content' && resp.question) {
                    const q = resp.question;
                    storeLiveApiQuestion(q, { isReplay, isLastReplay });

                    if (!isReplay || isLastReplay) {
                        setTimeout(() => {
                            if (typeof atualizarStatusCardQuestaoAtual === 'function') {
                                atualizarStatusCardQuestaoAtual();
                            }
                            if (typeof autoImportarQuestaoSeNavegou === 'function') {
                                autoImportarQuestaoSeNavegou(true);
                            }
                        }, 120);
                    }
                }
            });
        }
    }
});

// Solicita ao interceptor.js (que roda em document_start) o replay de quaisquer tokens/payloads capturados antes do content.js carregar
function solicitarBufferInterceptor() {
    if (interceptorBufferAcknowledged) return;
    try {
        window.postMessage(
            {
                source: 'QBANKLY_CONTENT_SCRIPT',
                type: 'QBANKLY_REQUEST_INTERCEPTOR_BUFFER'
            },
            '*'
        );
    } catch (e) {}
}
solicitarBufferInterceptor();
setTimeout(solicitarBufferInterceptor, 350);
setTimeout(solicitarBufferInterceptor, 1200);

// Verifica se o domínio atual é um site de Q-Bank externo (nunca deve ser confundido com o Web App)
function isDominioQBankExterno() {
    try {
        const host = (window.location.hostname || window.location.host || '').toLowerCase();
        return (
            host.includes('qbankly') ||
            host.includes('uworld') ||
            host.includes('amboss') ||
            host.includes('nbme') ||
            host.includes('usmle.org')
        );
    } catch (e) {
        return false;
    }
}

// Verifica se está na página de relatório do simulado do Qbankly (/history/details?id=...)
function isPaginaRelatorioQbankly() {
    try {
        const host = (window.location.hostname || '').toLowerCase();
        const path = (window.location.pathname || '').toLowerCase();
        return host.includes('qbankly') && path.includes('/history');
    } catch (e) {}
    return false;
}

// Extrai o testId da URL do Qbankly se presente (?id=..., /history/123, /test/123)
function extrairTestIdDaUrlAtual() {
    try {
        const params = new URLSearchParams(window.location.search);
        const idParam = params.get('id') || params.get('testId') || params.get('historyId') || params.get('examId');
        if (idParam) return idParam;
        const mHist = window.location.pathname.match(/\/history\/(?:details\/)?([a-zA-Z0-9_-]+)/i);
        if (mHist && mHist[1] && mHist[1] !== 'details') return mHist[1];
        const mTest = window.location.pathname.match(/\/tests?\/([a-zA-Z0-9_-]+)/i);
        if (mTest && mTest[1] && mTest[1] !== 'questions') return mTest[1];
    } catch (e) {}
    return null;
}

// Verifica se a página atual é o próprio aplicativo USMLE Study Tools / CardBlocks
function isPaginaApplet() {
    try {
        if (isDominioQBankExterno()) return false;
        const host = (window.location.host || '').toLowerCase();
        const path = (window.location.pathname || '').toLowerCase();
        const title = (document.title || '').toLowerCase();
        if (
            host.includes('localhost') ||
            host.includes('run.app') ||
            host.includes('webcontainer') ||
            host.includes('127.0.0.1') ||
            host.includes('aistudio.google.com')
        ) {
            if (
                path.includes('/flashcards') ||
                path.includes('/pacer') ||
                path.includes('/tracker') ||
                path.includes('/calculator') ||
                path.includes('/predictor') ||
                path.includes('/questions') ||
                path.includes('/extensao') ||
                path.includes('/remote') ||
                path.includes('/controle') ||
                path === '/' ||
                title.includes('usmle') ||
                title.includes('cardblocks')
            ) {
                return true;
            }
        }
    } catch (e) {}
    return false;
}

// Verifica estritamente se a página atual é uma página de resolução de questões do Q-Bank
function isPaginaResolucaoQBank() {
    // Nunca executa na página do próprio aplicativo para não interferir nas abas internas
    if (isPaginaApplet()) return false;

    const host = (window.location.hostname || '').toLowerCase();
    const path = (window.location.pathname || '').toLowerCase();
    if (host.includes('qbankly') && (path.includes('/test') || path.includes('/question') || path.includes('/exam'))) {
        return true;
    }

    // 1. Containers típicos de enunciado / stem de caso clínico
    const hasStemEl = Boolean(
        document.querySelector('[id*="question-id"], [class*="question-id"], [data-question-id], .question-stem, .q-stem, [class*="questionBody"], [class*="question-content"], div[class*="case-study"], [id*="qStem"], [class*="vignette"], [class*="case-description"], [data-testid*="question"]')
    );
    // 2. Alternativas / opções de múltipla escolha
    const hasChoicesEl = Boolean(
        document.querySelector('.choices-container, .answer-choices, table.choices, .choice-row, input[type="radio"][name*="question"], input[type="radio"][name*="choice"], tr.cursor-pointer:has(input), .option-text, [class*="choice"], [class*="option-row"], [class*="answer-option"], [role="radio"]')
    );
    // 3. Botões de navegação e resolução
    const hasNavButtons = Boolean(
        document.querySelector('button[title*="Next" i], button[title*="Previous" i], button[title*="Submit" i], .submit-btn, button[class*="next" i], button[class*="prev" i], button[aria-label*="Next" i], button[aria-label*="Previous" i]')
    );
    // 4. Texto típico de questão no corpo da página (Suporta QIDs de 1 a 8 dígitos)
    const bodyText = document.body ? (document.body.innerText || '') : '';
    const hasQIdPattern = /(?:Question\s*Id|Item|Quest[aã]o|Q\s*ID|QID)\s*[:#]?\s*(\d{1,8})/i.test(bodyText);
    const hasChoiceLetters = /(?:^|\n)\s*[A-F]\s*[\.\)]\s+/m.test(bodyText);
    const hasExplanationOrObjective = /(?:Explanation|Educational\s*Objective|Bottom\s*[-_]?\s*line)/i.test(bodyText);

    return (hasStemEl && (hasChoicesEl || hasNavButtons || hasChoiceLetters)) || 
           (hasQIdPattern && (hasChoicesEl || hasChoiceLetters || hasNavButtons || hasExplanationOrObjective)) ||
           (hasChoicesEl && (hasNavButtons || hasChoiceLetters));
}

function atualizarVisibilidadeBotaoQBank() {
    const launcher = document.getElementById('qbankly-card-launcher');
    const drawer = document.getElementById('qbankly-card-drawer');
    if (!launcher) return;

    if (!configCarregada) {
        launcher.style.setProperty('display', 'none', 'important');
        return;
    }

    const ocultarLateral = Boolean(configAtual.ocultarTodosFlutuantes || configAtual.ocultarBotoesFlutuantes);
    if (ocultarLateral) {
        launcher.style.setProperty('display', 'none', 'important');
        if (drawer) {
            drawer.classList.remove('open');
            drawer.style.setProperty('display', 'none', 'important');
        }
        return;
    }

    if (drawer) {
        drawer.style.removeProperty('display');
    }

    const estaEmResolucao = isPaginaResolucaoQBank() || isPaginaRelatorioQbankly();
    if (estaEmResolucao) {
        if (!drawer || !drawer.classList.contains('open')) {
            launcher.style.setProperty('display', 'flex', 'important');
        }
    } else {
        launcher.style.setProperty('display', 'none', 'important');
        if (drawer && drawer.classList.contains('open')) {
            drawer.classList.remove('open');
        }
    }
}

function extrairIdQuestaoAtual() {
    let qId = '';

    // 1. Procura label "Q ID", "QID", "Question ID", "ID" e seu irmão adjacente (ignorando a própria UI injetada pela extensão)
    const allLabels = Array.from(document.querySelectorAll('span, button, div, dt, td, p, strong, b, label'));
    for (let el of allLabels) {
        if (isInsideExtensionUi(el)) continue;
        const txt = (el.innerText || el.textContent || '').trim();
        if (/^(?:Q\s*ID|QID|Question\s*ID|ID)$/i.test(txt)) {
            const next = el.nextElementSibling || (el.parentElement ? el.parentElement.querySelector('span:nth-child(2), [title], [class*="semibold"], strong, b') : null);
            if (next && next !== el && !isInsideExtensionUi(next)) {
                const val = (next.getAttribute('title') || next.innerText || next.textContent || '').replace(/[^0-9]/g, '');
                if (val && val.length >= 1 && val.length <= 8) { qId = val; break; }
            }
        }
    }

    // 2. Procura Question Id / QID na navbar ou cabeçalho: "Question Id: 4262", "QID: 752", "Question ID: 701"
    if (!qId) {
        const headerEl = Array.from(document.querySelectorAll('span, div, p, strong, b, h1, h2, h3, h4, h5, h6, dt, dd')).find(el =>
            !isInsideExtensionUi(el) &&
            /(?:Question\s*Id|Q\s*ID|QID)\s*[:#]?\s*\d+/i.test(el.textContent || '')
        );
        if (headerEl) {
            const m = headerEl.textContent.match(/(?:Question\s*Id|Q\s*ID|QID)\s*[:#]?\s*(\d{1,8})/i);
            if (m && m[1]) qId = m[1];
        }
    }

    // 3. Atualiza o número da questão pelo item (ex: "Item 51 of 60", "Item 5 of 40" ou "51 / 60")
    const itemEl = Array.from(document.querySelectorAll('span, div, p, b, strong')).find(el =>
        !isInsideExtensionUi(el) &&
        (/Item\s*\d+\s*(?:of|\/|de)\s*\d+/i.test(el.textContent || '') || /^\s*\d+\s*\/\s*\d+\s*$/.test(el.textContent || ''))
    );
    if (itemEl) {
        const m = itemEl.textContent.match(/(?:Item\s*)?(\d+)\s*(?:of|\/|de)\s*(\d+)/i);
        if (m) currentQNumberExt = parseInt(m[1], 10);
    }

    // 4. Fallback no texto principal da página (evitando ler elementos da gaveta da extensão)
    if (!qId) {
        const mainRoot = document.querySelector('main, [role="main"], .max-w-5xl') || document.body;
        const bodyText = mainRoot ? mainRoot.innerText : '';
        const matchQId = bodyText.match(/(?:Question\s*Id|Quest[aã]o|Q\s*ID|QID)\s*[:#]?\s*(\d{1,8})/i);
        if (matchQId && matchQId[1]) qId = matchQId[1];
    }

    if (!qId) {
        qId = 'Q-' + currentQNumberExt;
    }
    return qId;
}

// Extração dos novos campos: Subject e System com detecção de 'Click to Show'
function extrairSubjectESystem() {
    let subject = '';
    let system = '';

    // 1. Busca específica por pares de label/valor (como no QBankly / UWorld)
    const allLabels = Array.from(document.querySelectorAll('span, button, div, dt, td, label, b, strong'));
    for (let el of allLabels) {
        const txt = (el.innerText || el.textContent || '').trim();
        
        if (!subject && /^Subject$/i.test(txt)) {
            const next = el.nextElementSibling || (el.parentElement ? el.parentElement.querySelector('span:nth-child(2), button, [title], [class*="semibold"]') : null);
            if (next && next !== el) {
                const val = (next.getAttribute('title') || next.innerText || next.textContent || '').trim();
                if (!/click\s*to\s*show/i.test(val)) {
                    subject = val;
                }
            }
        }
        
        if (!system && /^System$/i.test(txt)) {
            const next = el.nextElementSibling || (el.parentElement ? el.parentElement.querySelector('button, span:nth-child(2), [title], [class*="semibold"]') : null);
            if (next && next !== el) {
                const val = (next.getAttribute('title') || next.innerText || next.textContent || '').trim();
                if (!/click\s*to\s*show/i.test(val)) {
                    system = val;
                }
            }
        }
    }

    // 2. Fallbacks com seletores conhecidos
    if (!subject) {
        const subEl = document.querySelector('[data-subject], .subject-name, [class*="subject"]');
        if (subEl) {
            const val = subEl.getAttribute('title') || subEl.innerText.trim();
            if (!/click\s*to\s*show/i.test(val)) subject = val;
        }
    }
    if (!system) {
        const sysEl = document.querySelector('[data-system], .system-name, [class*="system"]');
        if (sysEl) {
            const val = sysEl.getAttribute('title') || sysEl.innerText.trim();
            if (!/click\s*to\s*show/i.test(val)) system = val;
        }
    }

    // 3. Fallback por regex no body text
    const bodyText = document.body ? document.body.innerText : '';
    if (!subject) {
        const matchSub = bodyText.match(/Subject\s*[\n\r:]+\s*([^\n\r<|]{2,60})/i);
        if (matchSub && matchSub[1] && !/click\s*to\s*show/i.test(matchSub[1])) {
            subject = matchSub[1].trim();
        }
    }
    if (!system) {
        const matchSys = bodyText.match(/System\s*[\n\r:]+\s*([^\n\r<|]{2,80})/i);
        if (matchSys && matchSys[1] && !/click\s*to\s*show/i.test(matchSys[1])) {
            system = matchSys[1].trim();
        }
    }

    return { subject, system };
}

// Clica automaticamente em qualquer botão 'Click to Show' ou 'Show System' na tela
function revelarCamposOcultos() {
    let count = 0;
    const clickables = Array.from(document.querySelectorAll('button, a, span[role="button"], div[role="button"], [class*="cursor-pointer"]'));
    clickables.forEach(el => {
        const txt = (el.innerText || el.textContent || '').trim();
        const title = (el.getAttribute('title') || '').trim();
        const aria = (el.getAttribute('aria-label') || '').trim();
        if (
            /click\s*to\s*show/i.test(txt) ||
            /click\s*to\s*show/i.test(title) ||
            /click\s*to\s*show/i.test(aria) ||
            /show\s*system/i.test(txt) ||
            /show\s*subject/i.test(txt) ||
            /reveal\s*system/i.test(txt)
        ) {
            try {
                el.click();
                count++;
            } catch(e) {}
        }
    });
    return count;
}

// Validador de integridade com auto-recuperação
function validarDadosCompletosQuestao(cardData) {
    // Tenta revelar campos ocultos se algum estiver pendente
    revelarCamposOcultos();

    // Se o system ainda estiver com "Click to show", tenta preencher com o subject ou geral
    if (!cardData.system || /click\s*to\s*show/i.test(cardData.system)) {
        const subSys = extrairSubjectESystem();
        if (subSys.system && !/click\s*to\s*show/i.test(subSys.system)) {
            cardData.system = subSys.system;
        } else if (cardData.subject) {
            cardData.system = cardData.subject;
        } else {
            cardData.system = 'General';
        }
    }

    if (!cardData.subject || /click\s*to\s*show/i.test(cardData.subject)) {
        const subSys = extrairSubjectESystem();
        if (subSys.subject && !/click\s*to\s*show/i.test(subSys.subject)) {
            cardData.subject = subSys.subject;
            cardData.subjective = subSys.subject;
        } else {
            cardData.subject = 'General';
            cardData.subjective = 'General';
        }
    }

    const pendencias = [];
    const status = {
        qid: Boolean(cardData.questionId && cardData.questionId !== 'Q-0'),
        stem: Boolean(cardData.questionStem && !cardData.questionStem.startsWith('Questão #') && cardData.questionStem.trim().length > 10 && cardData.questionStem !== 'Question text not found.' && cardData.questionStem !== 'Texto do enunciado não identificado.'),
        choices: Boolean(cardData.questionChoices && cardData.questionChoices.trim().length > 0 && cardData.questionChoices !== 'Options:'),
        explanation: Boolean(cardData.explanation && cardData.explanation !== 'Explanation not found.' && cardData.explanation.trim().length > 10),
        objective: Boolean(cardData.educationalObjective && cardData.educationalObjective !== 'Educational objective not found.' && cardData.educationalObjective.trim().length > 10),
        system: Boolean(cardData.system && cardData.system.trim().length > 0),
        subject: Boolean(cardData.subject && cardData.subject.trim().length > 0)
    };

    if (!status.stem) pendencias.push('Enunciado não identificado');
    if (!status.choices) pendencias.push('Alternativas não identificadas');
    if (!status.explanation) pendencias.push('Explicação oculta (responda a questão para liberar)');
    if (!status.objective) pendencias.push('Educational Objective / Bottom Line oculto');

    return {
        completo: Boolean(status.qid && status.stem && status.choices),
        pendencias,
        status
    };
}

function removerToastFlutuante() {
    if (window._qbanklyToastTimer) {
        clearTimeout(window._qbanklyToastTimer);
        window._qbanklyToastTimer = null;
    }
    const toast = document.getElementById('qbankly-toast');
    if (toast) toast.remove();
}

function aplicarVisibilidadeElementosExtensao(forceClearModal = false) {
    if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarNotificacoes) {
        removerToastFlutuante();
        const fb = document.getElementById('drawer-feedback');
        if (fb) fb.style.display = 'none';
    }
    if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarBarraTtsFlutuante) {
        esconderBarraUI();
    } else if (typeof filaDeLeitura !== 'undefined' && filaDeLeitura.length > 0) {
        atualizarBarraUI(typeof isPaused !== 'undefined' && isPaused ? 'pausado' : 'tocando');
    }
    if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarDestaquesTts) {
        if (typeof limparDestaques === 'function') limparDestaques();
    }
    if (forceClearModal) {
        const modal = document.getElementById('qbankly-remote-qr-modal');
        if (modal) modal.style.display = 'none';
    }
    atualizarVisibilidadeBotaoQBank();
    if (document.getElementById('drawer-status-card') && typeof atualizarStatusCardQuestaoAtual === 'function') {
        atualizarStatusCardQuestaoAtual();
    }
}

// Toast flutuante na tela para informar o usuário imediatamente caso dados estejam incompletos
function mostrarToastFlutuante(msg, tipo = 'aviso') {
    if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarNotificacoes) {
        removerToastFlutuante();
        return;
    }
    let toast = document.getElementById('qbankly-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'qbankly-toast';
        toast.style.cssText = `
            position: fixed !important;
            bottom: 24px !important;
            left: 50% !important;
            transform: translateX(-50%) translateY(100px) !important;
            z-index: 2147483647 !important;
            padding: 12px 20px !important;
            border-radius: 12px !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
            font-size: 13px !important;
            font-weight: 600 !important;
            box-shadow: 0 10px 30px rgba(0,0,0,0.5) !important;
            transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.3s ease !important;
            opacity: 0 !important;
            pointer-events: auto !important;
            max-width: 90vw !important;
            text-align: center !important;
            display: flex !important;
            align-items: center !important;
            gap: 10px !important;
        `;
        document.body.appendChild(toast);
    }

    if (tipo === 'aviso' || tipo === 'erro') {
        toast.style.background = '#7f1d1d';
        toast.style.color = '#fecaca';
        toast.style.border = '1px solid #dc2626';
    } else if (tipo === 'sucesso') {
        toast.style.background = '#064e3b';
        toast.style.color = '#a7f3d0';
        toast.style.border = '1px solid #059669';
    } else {
        toast.style.background = '#1e293b';
        toast.style.color = '#e2e8f0';
        toast.style.border = '1px solid #475569';
    }

    toast.innerHTML = msg;
    toast.style.transform = 'translateX(-50%) translateY(0)';
    toast.style.opacity = '1';

    if (window._qbanklyToastTimer) clearTimeout(window._qbanklyToastTimer);
    window._qbanklyToastTimer = setTimeout(() => {
        toast.style.transform = 'translateX(-50%) translateY(100px)';
        toast.style.opacity = '0';
    }, 6000);
}

// Extração de imagens presentes no enunciado, nas alternativas, na explicação ou em links no texto
function extrairTodasImagensQuestao() {
    const imagesSet = new Set();
    
    // 1. Imagens no Enunciado (Stem)
    const stemEls = document.querySelectorAll('.question-stem, .q-stem, .stem, div[id*="qStem"], [class*="questionBody"], #questionBody, div[class*="question-content"], .max-w-5xl, article.question, .case-study');
    stemEls.forEach(container => {
        container.querySelectorAll('img').forEach(img => {
            const src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-zoom-src') || img.getAttribute('data-original-src') || img.src;
            if (src && !src.includes('data:image/svg') && !src.includes('favicon') && !src.includes('avatar') && !src.includes('logo')) {
                try {
                    imagesSet.add(new URL(src, window.location.href).href);
                } catch(e) {
                    imagesSet.add(src);
                }
            }
        });
    });

    // 2. Imagens no Container de Explicação e Educational Objective
    const expContainer = typeof obterContainerExplicacao === 'function' ? obterContainerExplicacao() : document.querySelector('.explanation, [class*="explanation" i]');
    if (expContainer) {
        expContainer.querySelectorAll('img').forEach(img => {
            const src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-zoom-src') || img.getAttribute('data-original-src') || img.src;
            if (src && !src.includes('data:image/svg') && !src.includes('favicon') && !src.includes('avatar') && !src.includes('logo')) {
                try {
                    imagesSet.add(new URL(src, window.location.href).href);
                } catch(e) {
                    imagesSet.add(src);
                }
            }
        });
    }

    // 3. Imagens dentro das Alternativas
    const choiceEls = document.querySelectorAll('table tbody tr, table.choices tr, .choice-row, [class*="alternative"]');
    choiceEls.forEach(container => {
        container.querySelectorAll('img').forEach(img => {
            const src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-zoom-src') || img.src;
            if (src && !src.includes('data:image/svg') && !src.includes('favicon')) {
                try {
                    imagesSet.add(new URL(src, window.location.href).href);
                } catch(e) {
                    imagesSet.add(src);
                }
            }
        });
    });

    // 4. Todas as imagens da página com filtros médicos ou tamanho representativo
    const imgs = document.querySelectorAll('img');
    imgs.forEach(img => {
        const src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-zoom-src') || img.getAttribute('data-original-src') || img.src;
        if (!src || src.includes('data:image/svg')) return;

        const isMedicalImage = src.includes('/media/') || 
                               src.includes('/webi/') ||
                               src.includes('qbankly.app') || 
                               src.includes('uworld') || 
                               src.includes('amboss') ||
                               src.includes('Thumbnail') || 
                               img.alt?.includes('Thumbnail') ||
                               img.closest('button[aria-label*="Enlarge" i]') ||
                               img.closest('div[class*="aspect-square"]') ||
                               img.closest('.choices-container, .answer-choices, table.choices, tr') ||
                               img.closest('.explanation, article, main, section') ||
                               (img.width > 40 || img.height > 40);

        if (isMedicalImage && !src.includes('favicon') && !src.includes('avatar') && !src.includes('logo')) {
            try {
                const absUrl = new URL(src, window.location.href).href;
                imagesSet.add(absUrl);
            } catch(e) {
                imagesSet.add(src);
            }
        }
    });

    // 5. Links <a> apontando para imagens ao longo do texto da explicação
    const links = document.querySelectorAll('a[href]');
    links.forEach(a => {
        const href = a.getAttribute('href');
        if (!href) return;
        const isImgLink = /\.(png|jpe?g|webp|gif|svg|bmp)(\?.*)?$/i.test(href) ||
                          href.includes('/media/') ||
                          href.includes('/images/') ||
                          href.includes('/webi/');
        if (isImgLink) {
            try {
                const absUrl = new URL(href, window.location.href).href;
                imagesSet.add(absUrl);
            } catch(e) {
                imagesSet.add(href);
            }
        }
    });

    return Array.from(imagesSet);
}

// Gera tags sem duplicações de qid ou qbank-sync
function gerarTagsUnicas(qId, subject, system) {
    const tags = new Set();
    if (qId) tags.add(`qid:${qId}`);
    if (system) {
        const cleanSys = system.toLowerCase().replace(/[^a-z0-9]/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        if (cleanSys) tags.add(`system:${cleanSys}`);
    }
    if (subject) {
        const cleanSub = subject.toLowerCase().replace(/[^a-z0-9]/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        if (cleanSub) tags.add(`subject:${cleanSub}`);
    }
    tags.add('qbank-sync');
    return Array.from(tags);
}

function extrairDadosCompletosQuestao() {
    const domQId = extrairIdQuestaoAtual();
    const apiQ = lookupLiveApiQuestion(domQId);

    const apiHasCoherentContent = Boolean(
        apiQ &&
        (apiQ.source === 'qbankly-api-content' || apiQ.source === 'qbankly-api' || apiQ.hasFullContent) &&
        apiQ.questionStem &&
        apiQ.questionStem.trim().length > 15 &&
        Array.isArray(apiQ.alternatives) &&
        apiQ.alternatives.length > 0
    );

    const domMatchesApi = Boolean(
        apiQ &&
        (!isRealNumericQid(domQId) ||
            String(apiQ.qid) === String(domQId) ||
            (!apiQ.hasExplicitTitle && String(apiQ.internalQuestionId) === String(domQId)))
    );

    const qId =
        (apiQ && apiQ.hasExplicitTitle && isRealNumericQid(apiQ.qid) ? String(apiQ.qid) : '') ||
        (isRealNumericQid(domQId) ? String(domQId) : '') ||
        (apiQ && apiQ.qid) ||
        domQId;

    const stemArr = extrairEnunciadoParaFila();
    const domStem = stemArr
        .filter((i) => i.text !== 'Question text not found.' && i.text !== 'Texto do enunciado não identificado.')
        .map((i) => i.text)
        .join('\n\n');

    const resultado = extrairResultadoResolucaoQuestao();
    const resumoBloco = extrairResumoBlocoCompleto();
    const domAlternatives = extrairAlternativasDetalhadas();
    const domByLetter = new Map();
    domAlternatives.forEach((da) => {
        if (da && da.letter) domByLetter.set(String(da.letter).toUpperCase(), da);
    });

    // REGRA ANTI-MISTURA:
    // Quando a API já forneceu o pacote completo (enunciado + alternativas) para este QID,
    // usamos enunciado, alternativas e explicação COERENTEMENTE da API (nunca misturando
    // domStem de uma questão com apiQ.alternatives de outra). O DOM apenas complementa o estado
    // ao vivo (seleção/gabarito/porcentagem) quando domQId corresponde ao mesmo QID.
    const questionStem = apiHasCoherentContent
        ? apiQ.questionStem
        : domStem || (apiQ && domMatchesApi && apiQ.questionStem) || `Questão #${currentQNumberExt}`;

    const rawBaseAlternatives = apiHasCoherentContent
        ? [...apiQ.alternatives].sort((a, b) => (Number(a.answerid) || 0) - (Number(b.answerid) || 0))
        : domAlternatives.length > 0
        ? domAlternatives
        : apiQ && domMatchesApi && Array.isArray(apiQ.alternatives)
        ? [...apiQ.alternatives].sort((a, b) => (Number(a.answerid) || 0) - (Number(b.answerid) || 0))
        : [];

    const allowDomStatusOverlay = !apiHasCoherentContent || domMatchesApi;

    const selectedChoiceFromDomOrApi =
        (allowDomStatusOverlay && (resultado.selectedChoice || (domAlternatives.find((a) => a.isSelected)?.letter || ''))) ||
        (apiQ && apiQ.selectedChoice) ||
        '';
    const correctChoiceFromDomOrApi =
        (apiQ && apiQ.correctChoice) ||
        (allowDomStatusOverlay && (resultado.correctChoice || (domAlternatives.find((a) => a.isCorrect)?.letter || ''))) ||
        '';

    const detailedAlternatives = rawBaseAlternatives.map((a, idx) => {
        const letter = (a.letter || String.fromCharCode(65 + idx)).toUpperCase();
        const domMatch = allowDomStatusOverlay ? domByLetter.get(letter) : null;
        const isCorrect = Boolean(
            a.isCorrect ||
            (domMatch && domMatch.isCorrect) ||
            (correctChoiceFromDomOrApi && letter === correctChoiceFromDomOrApi)
        );
        const isSelected = Boolean(
            a.isSelected ||
            (domMatch && domMatch.isSelected) ||
            (selectedChoiceFromDomOrApi && letter === selectedChoiceFromDomOrApi)
        );
        const pct =
            a.correctPercentage !== undefined && a.correctPercentage !== null
                ? a.correctPercentage
                : domMatch && domMatch.correctPercentage !== undefined
                ? domMatch.correctPercentage
                : undefined;
        return {
            ...a,
            id: a.id || `alt-${idx + 1}`,
            answerid: a.answerid || idx + 1,
            letter,
            text: apiHasCoherentContent ? (a.text || '') : (a.text || (domMatch && domMatch.text) || ''),
            isCorrect,
            isSelected,
            correctPercentage: pct,
            percentage: pct !== undefined && pct !== null ? `${pct}%` : (domMatch && domMatch.percentage) || undefined
        };
    });

    const questionChoices = detailedAlternatives.map((a) => `${a.letter}. ${a.text}`).join('\n');

    const expArr = extrairExplicacaoParaFila();
    const domExp = expArr
        .filter((i) => i.text !== 'Explanation not found.')
        .map((i) => i.text)
        .join('\n\n');
    const explanation = apiHasCoherentContent
        ? (apiQ.explanation && apiQ.explanation.trim().length > 10 ? apiQ.explanation : (domMatchesApi ? domExp : ''))
        : domExp || (apiQ && domMatchesApi && apiQ.explanation) || '';

    const objArr = extrairObjetivoParaFila();
    const domObj = objArr
        .filter((i) => i.text !== 'Educational objective not found.')
        .map((i) => i.text)
        .join('\n\n');
    const educationalObjective = apiHasCoherentContent
        ? (apiQ.educationalObjective || (domMatchesApi ? domObj : ''))
        : domObj || (apiQ && domMatchesApi && apiQ.educationalObjective) || '';

    const subSys = extrairSubjectESystem();
    const finalSubject =
        (apiQ && apiQ.subject) ||
        (subSys.subject && !/click\s*to\s*show/i.test(subSys.subject) ? subSys.subject : '') ||
        subSys.subject ||
        '';
    const finalSystem =
        (apiQ && apiQ.system) ||
        (subSys.system && !/click\s*to\s*show/i.test(subSys.system) ? subSys.system : '') ||
        subSys.system ||
        '';

    const domImages = allowDomStatusOverlay ? extrairTodasImagensQuestao() : [];
    const apiImages = (apiQ && Array.isArray(apiQ.questionImages) ? apiQ.questionImages : []);
    const questionImages = Array.from(new Set([...apiImages, ...domImages]));

    const tags = gerarTagsUnicas(qId, finalSubject, finalSystem);

    const selectedChoice = selectedChoiceFromDomOrApi;
    const correctChoice =
        correctChoiceFromDomOrApi ||
        (detailedAlternatives.find((a) => a.isCorrect)?.letter || '');

    const isAnswered = Boolean(
        (allowDomStatusOverlay && resultado.isAnswered) ||
        (apiQ && apiQ.isAnswered) ||
        Boolean(explanation && explanation.trim().length > 25) ||
        Boolean(correctChoice)
    );
    let isCorrect = allowDomStatusOverlay && resultado.isAnswered ? resultado.isCorrect : apiQ ? apiQ.isCorrect : undefined;

    if (isAnswered && isCorrect === undefined && selectedChoice && correctChoice) {
        isCorrect = selectedChoice === correctChoice;
    }

    // Se o usuário acabou de errar a questão em Tutor Mode (/test), adiciona/atualiza automaticamente na Fila de Sessão
    if (isAnswered && isCorrect === false && qId && qId !== lastQueuedWrongQid) {
        lastQueuedWrongQid = qId;
        setTimeout(() => {
            adicionarQuestaoAtualNaFila(true);
        }, 250);
    }

    // Calcula tempo de revisão com precisão
    const reviewTimeSeconds = timestampInicioReview
        ? Math.max(0, Math.round((Date.now() - timestampInicioReview) / 1000))
        : 0;

    return {
        questionId: qId,
        qid: qId,
        internalQuestionId: (apiQ && apiQ.internalQuestionId) || undefined,
        hasExplicitTitle: Boolean((apiQ && apiQ.hasExplicitTitle) || isRealNumericQid(domQId)),
        source: apiHasCoherentContent ? (apiQ.source || 'qbankly-api') : 'dom',
        testId: (apiQ && apiQ.testId) || extrairTestIdDaUrlAtual() || undefined,
        questionNumber: currentQNumberExt,
        title: (apiQ && apiQ.title) || `Questão #${currentQNumberExt} (QID ${qId})`,
        questionStem: questionStem,
        stemMarkdown: (apiHasCoherentContent && apiQ.stemMarkdown) || '',
        alternatives: detailedAlternatives,
        choices: detailedAlternatives,
        questionChoices: questionChoices || '',
        explanation: explanation,
        explanationMarkdown: (apiHasCoherentContent && apiQ.explanationMarkdown) || '',
        educationalObjective: educationalObjective,
        subject: finalSubject,
        subjective: finalSubject,
        system: finalSystem,
        questionImages: questionImages,
        images: questionImages,
        notes: (apiQ && apiQ.notes) || [],
        markdown: (apiHasCoherentContent && apiQ.markdown) || '',
        hasFullContent: Boolean(questionStem && (explanation || detailedAlternatives.length > 0)),
        // Resultados da Resolução do QBank Externo
        isAnswered: isAnswered,
        isCorrect: isAnswered ? isCorrect : undefined,
        selectedChoice: selectedChoice,
        correctChoice: correctChoice,
        corrans: (apiQ && apiQ.corrans) || (correctChoice ? correctChoice.charCodeAt(0) - 64 : undefined),
        selectedAnswerId: (apiQ && apiQ.selectedAnswerId) || (selectedChoice ? selectedChoice.charCodeAt(0) - 64 : undefined),
        resolutionTimeSeconds: (allowDomStatusOverlay && resultado.resolutionTimeSeconds) || (apiQ && apiQ.resolutionTimeSeconds) || 60,
        reviewTimeSeconds: reviewTimeSeconds,
        globalCorrectPercent:
            allowDomStatusOverlay && resultado.globalCorrectPercent !== null
                ? resultado.globalCorrectPercent
                : apiQ && apiQ.globalCorrectPercent !== undefined
                ? apiQ.globalCorrectPercent
                : null,
        blockSummary: resumoBloco,
        // Regra: Frente e verso devem permanecer vazios para preenchimento manual do usuário
        front: '',
        back: '',
        tags: tags
    };
}

function adicionarQuestaoAtualNaFila(isAutoWrong = false) {
    revelarCamposOcultos();
    const qData = extrairDadosCompletosQuestao();
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage(
            {
                type: 'ADD_TO_QBANKLY_QUEUE',
                question: qData
            },
            (resp) => {
                if (resp && resp.question) {
                    storeLiveApiQuestion(resp.question);
                }
                if (isAutoWrong) {
                    mostrarToastFlutuante(
                        `📌 <b>Auto-Fila (Errada):</b> Questão #${currentQNumberExt} (QID: ${qData.qid}) salva com Markdown completo na Fila de Sessão!`,
                        'aviso'
                    );
                } else {
                    mostrarToastFlutuante(
                        `📌 <b>Adicionada à Fila!</b> Questão #${currentQNumberExt} (QID: ${qData.qid}) pronta para exportar em .MD no Side Panel.`,
                        'sucesso'
                    );
                    mostrarFeedbackDrawer(`📌 Questão #${currentQNumberExt} sincronizada na Fila de Sessão (.MD pronto)!`);
                }
            }
        );
    }
}

function copiarMarkdownQuestaoAtual() {
    revelarCamposOcultos();
    const qData = extrairDadosCompletosQuestao();
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage(
            {
                type: 'SYNC_LIVE_TEST_QUESTION',
                question: qData
            },
            async (resp) => {
                const finalQ = (resp && resp.question) || qData;
                if (finalQ && finalQ.qid) {
                    storeLiveApiQuestion(finalQ);
                }
                const mdText =
                    (finalQ && finalQ.markdown) ||
                    `## Questão ${currentQNumberExt} (QID: ${qData.qid})\n\n${qData.questionStem || ''}\n\n${qData.questionChoices || ''}\n\n${qData.explanation || ''}`;
                try {
                    await navigator.clipboard.writeText(mdText);
                    mostrarToastFlutuante(
                        `📋 <b>Markdown (.MD) copiado!</b> Questão #${currentQNumberExt} (QID: ${qData.qid}) pronta para colar.`,
                        'sucesso'
                    );
                    mostrarFeedbackDrawer(`📋 Markdown da Questão #${currentQNumberExt} copiado!`);
                } catch (e) {
                    mostrarFeedbackDrawer('⚠️ Não foi possível copiar para a área de transferência.');
                }
            }
        );
    }
}

function abrirSidePanelAutomator() {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }, (resp) => {
            if (!resp || !resp.success) {
                mostrarToastFlutuante(
                    '💡 Clique no ícone da extensão na barra do navegador para abrir o painel Captura & Fila.',
                    'info'
                );
            }
        });
    }
}

function extrairResultadoResolucaoQuestao() {
    let isAnswered = false;
    let isCorrect = undefined;
    let selectedChoice = '';
    let correctChoice = '';
    let resolutionTimeSeconds = 0;
    let globalCorrectPercent = null;

    // 1. Result banner (ex: role="alert", border-l-red, border-l-green, .result-banner)
    const alertBanner = document.querySelector('div[role="alert"], [class*="border-l-red"], [class*="border-l-green"], [class*="border-l-[#f60001]"], .result-banner');
    if (alertBanner && alertBanner.offsetParent !== null) {
        isAnswered = true;
        const bannerTxt = (alertBanner.innerText || alertBanner.textContent || '').trim();
        if (/Incorrect|Incorreta|Wrong|Erro/i.test(bannerTxt)) {
            isCorrect = false;
        } else if (/Correct|Correta|Right|Acerto/i.test(bannerTxt)) {
            isCorrect = true;
        }

        // Correct answer letter: "Correct answer\n D"
        const mCorr = bannerTxt.match(/Correct\s*answer\s*[:\n\r\s]+([A-H])/i);
        if (mCorr && mCorr[1]) {
            correctChoice = mCorr[1].toUpperCase();
        }

        // Global percentage: "52% Answered correctly"
        const mPercent = bannerTxt.match(/(\d+)%\s*(?:Answered\s*correctly|de\s*acertos?)/i);
        if (mPercent && mPercent[1]) {
            globalCorrectPercent = parseInt(mPercent[1], 10);
        }

        // Time spent: "01 mins, 59 secs" or "59 secs" or "01:59"
        const mTimeMinsSecs = bannerTxt.match(/(\d+)\s*mins?,\s*(\d+)\s*secs?/i);
        if (mTimeMinsSecs) {
            resolutionTimeSeconds = parseInt(mTimeMinsSecs[1], 10) * 60 + parseInt(mTimeMinsSecs[2], 10);
        } else {
            const mSecsOnly = bannerTxt.match(/(\d+)\s*secs?/i);
            if (mSecsOnly) {
                resolutionTimeSeconds = parseInt(mSecsOnly[1], 10);
            } else {
                const mDigital = bannerTxt.match(/(\d+):(\d+)/);
                if (mDigital) {
                    resolutionTimeSeconds = parseInt(mDigital[1], 10) * 60 + parseInt(mDigital[2], 10);
                }
            }
        }
    }

    // 2. Left Question Status list (<ol> with <li>)
    const activeItem = document.querySelector('ol li.bg-\\[\\#004976\\], ol li[class*="outline-\\[\\#004976\\]"], ol li.active, ol li[aria-current="true"]');
    if (activeItem) {
        const hasRedX = activeItem.querySelector('svg[class*="text-red"], svg.fill-red-600, path[d*="M4.646 4.646"]');
        const hasGreenCheck = activeItem.querySelector('svg[class*="text-green"], path[d*="M10.97 4.97"]');
        if (hasRedX) {
            isAnswered = true;
            isCorrect = false;
        } else if (hasGreenCheck) {
            isAnswered = true;
            isCorrect = true;
        }
    }

    // 3. Choice table for selected and correct letters
    const rows = Array.from(document.querySelectorAll('table tr, .choices-container [class*="choice"], tr[class*="cursor-default"]'));
    rows.forEach(r => {
        const rowTxt = (r.innerText || '').trim();
        const letterMatch = rowTxt.match(/^([A-H])[\.\)]/i);
        const letter = letterMatch ? letterMatch[1].toUpperCase() : '';

        // Check if selected by user
        const isSelected = r.querySelector('[role="radio"][aria-checked="true"], input[type="radio"]:checked, div.bg-red-600, [class*="bg-red"], svg.lucide-x, svg[class*="text-red"], path[d*="M18 6 6 18"]');
        if (isSelected && letter) {
            selectedChoice = letter;
            isAnswered = true;
        }

        // Check if correct option
        const isCorrectRow = r.querySelector('svg.lucide-check, svg[class*="text-green"], svg[class*="fill-green"], path[d*="M20 6 9 17l-5-5"], path[d*="M10.97 4.97"]');
        if (isCorrectRow && letter) {
            correctChoice = letter;
            isAnswered = true;
        }
    });

    if (isAnswered && isCorrect === undefined && selectedChoice && correctChoice) {
        isCorrect = selectedChoice === correctChoice;
    }

    // Se a questão foi respondida, registra início da fase de revisão e calcula o tempo de resolução
    if (isAnswered) {
        if (!timestampInicioReview) {
            timestampInicioReview = Date.now();
        }
        if (resolutionTimeSeconds <= 0) {
            const elapsed = Math.round(((timestampInicioReview || Date.now()) - timestampInicioQuestao) / 1000);
            resolutionTimeSeconds = Math.max(1, elapsed);
        }
    }

    return {
        isAnswered,
        isCorrect: isAnswered ? Boolean(isCorrect) : undefined,
        selectedChoice,
        correctChoice,
        resolutionTimeSeconds,
        globalCorrectPercent
    };
}

function extrairResumoBlocoCompleto() {
    const listItems = Array.from(document.querySelectorAll('ol li'));
    if (listItems.length < 2) return null;

    let total = 0;
    let correct = 0;
    let incorrect = 0;
    let unanswered = 0;
    const questionsStatus = [];

    listItems.forEach((li, idx) => {
        const numTxt = (li.innerText || li.textContent || '').replace(/\D/g, '');
        const qNum = parseInt(numTxt, 10) || (idx + 1);
        total++;

        const isGreen = li.querySelector('svg[class*="text-green"], path[d*="M10.97 4.97"]') !== null;
        const isRed = li.querySelector('svg[class*="text-red"], svg.fill-red-600, path[d*="M4.646 4.646"]') !== null;

        let status = 'unanswered';
        if (isGreen) {
            status = 'correct';
            correct++;
        } else if (isRed) {
            status = 'incorrect';
            incorrect++;
        } else {
            unanswered++;
        }

        questionsStatus.push({
            questionNumber: qNum,
            status,
            isCorrect: isGreen
        });
    });

    // Block elapsed time (ex: "Block Time Elapsed 47:29")
    let blockElapsedSeconds = 0;
    const blockTimeEl = Array.from(document.querySelectorAll('div, span, p')).find(el => 
        /Block\s*Time\s*Elapsed/i.test(el.innerText || '')
    );
    if (blockTimeEl) {
        const txt = blockTimeEl.innerText || '';
        const m = txt.match(/(\d+):(\d+)/);
        if (m) {
            blockElapsedSeconds = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
        }
    }

    const accuracy = total > 0 ? Math.round((correct / (correct + incorrect || 1)) * 100) : 0;

    return {
        totalQuestions: total,
        correctCount: correct,
        incorrectCount: incorrect,
        unansweredCount: unanswered,
        accuracyPercent: accuracy,
        blockElapsedSeconds,
        questionsStatus
    };
}

// Despacha os dados aproveitando abas já abertas com conexão ultra confiável
function despacharDadosParaFlashcards(cardData) {
    if (!cardData) cardData = extrairDadosCompletosQuestao();
    revelarCamposOcultos();

    // Garante identificadores mínimos
    if (!cardData.questionId || cardData.questionId === 'Q-0') {
        const detectedQid = extrairIdQuestaoAtual();
        if (detectedQid) {
            cardData.questionId = detectedQid;
            cardData.qid = detectedQid;
        }
    }
    if (!cardData.questionStem || cardData.questionStem.startsWith('Questão #')) {
        cardData.questionStem = `Questão QID: ${cardData.qid || cardData.questionId || currentQNumberExt}`;
    }

    mostrarFeedbackDrawer('⚡ Sincronizando com o editor de Flashcards...');

    // Salva no storage local da extensão para consumo resiliente
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({
            pending_flashcard_import: cardData,
            pending_flashcard_timestamp: Date.now()
        });
    }

    try {
        localStorage.setItem('pending_flashcard_import', JSON.stringify(cardData));
    } catch(e) {}

    // 1. BroadcastChannel para comunicação instantânea entre abas
    try {
        const bc = new BroadcastChannel('usmle_flashcards_sync');
        bc.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: cardData });
        setTimeout(() => bc.close(), 1500);
    } catch(e) {}

    // 2. Mensagem para o background worker (foca aba existente ou abre no app)
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
            type: 'DISPATCH_FLASHCARD_DATA',
            cardData: cardData
        }, (response) => {
            if (response && response.openedNew === false) {
                mostrarFeedbackDrawer('✅ Aba do App localizada e focada! Flashcard carregado.');
            } else if (response && response.openedNew === true) {
                mostrarFeedbackDrawer('🌐 Abrindo o editor de Flashcards...');
            } else {
                mostrarFeedbackDrawer('✅ Flashcard da questão sincronizado com sucesso!');
            }
        });
    }

    // 3. Fallback se janela já foi aberta diretamente
    if (flashcardWindowRef && !flashcardWindowRef.closed) {
        try {
            flashcardWindowRef.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: cardData }, '*');
            flashcardWindowRef.focus();
            mostrarFeedbackDrawer('✅ Flashcard sincronizado com a janela aberta!');
        } catch(e) {}
    }

    // 4. CustomEvent local se app estiver na mesma janela
    try {
        window.dispatchEvent(new CustomEvent('usmle_generate_flashcard', { detail: cardData }));
    } catch(e) {}

    mostrarToastFlutuante(`✅ <b>Flashcard pronto!</b> Dados da questão #${currentQNumberExt || cardData.qid} exportados.`, 'sucesso');
    return true;
}

// Criação de Nota no Caderno de Estudos a partir da questão externa
function executarCriacaoNota() {
    revelarCamposOcultos();
    const cardData = extrairDadosCompletosQuestao();

    // Garante identificadores mínimos
    if (!cardData.questionId || cardData.questionId === 'Q-0') {
        const detectedQid = extrairIdQuestaoAtual();
        if (detectedQid) {
            cardData.questionId = detectedQid;
            cardData.qid = detectedQid;
        }
    }
    if (!cardData.questionStem || cardData.questionStem.startsWith('Questão #')) {
        cardData.questionStem = `Questão QID: ${cardData.qid || cardData.questionId || currentQNumberExt}`;
    }

    mostrarFeedbackDrawer('📝 Criando nota de estudo vinculada...');

    // Salva no storage local da extensão e localStorage
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({
            pending_note_import: cardData,
            pending_note_timestamp: Date.now()
        });
    }

    try {
        localStorage.setItem('pending_note_import', JSON.stringify(cardData));
    } catch(e) {}

    // 1. BroadcastChannel para comunicação instantânea com abas abertas do app
    try {
        const bc = new BroadcastChannel('usmle_qbank_sync');
        bc.postMessage({ type: 'CREATE_NOTE_FROM_QUESTION', question: cardData });
        setTimeout(() => bc.close(), 1500);
    } catch(e) {}

    // 2. CustomEvent se estiver na mesma janela
    try {
        window.dispatchEvent(new CustomEvent('usmle_create_note', {
            detail: { type: 'CREATE_NOTE_FROM_QUESTION', question: cardData }
        }));
    } catch(e) {}

    // 3. Notificação via Background Worker
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
            type: 'DISPATCH_NOTE_DATA',
            questionData: cardData
        }, (response) => {
            if (response && response.openedNew === false) {
                mostrarFeedbackDrawer('✅ Nota de estudo criada e focada no Caderno!');
            } else {
                mostrarFeedbackDrawer('🌐 Abrindo Cadernos de Estudo...');
            }
        });
    }

    mostrarToastFlutuante(`📝 <b>Nota Criada!</b> Vinculada à questão #${currentQNumberExt || cardData.qid} (QID: ${cardData.questionId || cardData.qid}).`, 'sucesso');
    return true;
}

let lastImportedQuestionSignatures = new Map();

// Auto-importação durante a navegação pelas questões:
// Cada questão pela qual o usuário passar é importada. Se for respondida ou dados forem revelados posteriormente (modo Tutored),
// uma nova captura é realizada automaticamente garantindo a integridade dos dados (enunciado, alternativas com gabarito, explicação e educational objective).
function autoImportarQuestaoSeNavegou(force = false) {
    if (!isPaginaResolucaoQBank()) return;
    const currentQId = extrairIdQuestaoAtual();
    if (!currentQId) return;

    const cardData = extrairDadosCompletosQuestao();
    const val = validarDadosCompletosQuestao(cardData);

    // Regra: Não importa se a questão for completamente ilegível
    if (!val.completo) {
        return;
    }

    // Calcula assinatura de completude dos dados (detecta se resposta/explicação/objective foi liberada no modo Tutored)
    const hasExp = Boolean(cardData.explanation && cardData.explanation.length > 15 && cardData.explanation !== 'Explanation not found.');
    const hasObj = Boolean(cardData.educationalObjective && cardData.educationalObjective.length > 10 && cardData.educationalObjective !== 'Educational objective not found.');
    const hasCorrect = Boolean(cardData.alternatives && cardData.alternatives.some(a => a.isCorrect));
    const imgCount = (cardData.questionImages || []).length;
    const sys = (cardData.system || '').replace(/click\s*to\s*show/i, '').trim();
    const sub = (cardData.subject || '').replace(/click\s*to\s*show/i, '').trim();
    // Não inclui resTime por segundo para evitar broadcast contínuo a cada segundo
    const signature = `qid:${currentQId}|exp:${hasExp ? cardData.explanation.length : 0}|obj:${hasObj ? cardData.educationalObjective.length : 0}|corr:${hasCorrect}|img:${imgCount}|sys:${sys}|sub:${sub}|ans:${cardData.isAnswered}|isCorr:${cardData.isCorrect}`;

    const prevSignature = lastImportedQuestionSignatures.get(currentQId);

    // Se já foi importada com exatamente essa mesma assinatura e não foi forçado, não reimporta
    if (!force && prevSignature === signature) {
        return;
    }

    lastImportedQuestionSignatures.set(currentQId, signature);
    lastImportedQId = currentQId;

    // Obtém o banco de destino configurado pelo usuário no popup
    const finishSync = (targetBank) => {
        cardData.bankName = targetBank;
        cardData.targetBankName = targetBank;

        // 1. Storage local da extensão e página
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({
                pending_question_import: cardData,
                last_synced_question: cardData,
                pending_question_timestamp: Date.now()
            });
        }
        try {
            localStorage.setItem('pending_question_import', JSON.stringify(cardData));
            localStorage.setItem('last_synced_question', JSON.stringify(cardData));
        } catch(e) {}

        // 2. BroadcastChannel para comunicação direta com abas do app
        try {
            const qbSync = new BroadcastChannel('usmle_qbank_sync');
            qbSync.postMessage({
                type: 'QBANK_QUESTION_SYNC',
                question: cardData,
                bankName: targetBank,
                qid: currentQId,
                timestamp: Date.now()
            });
            setTimeout(() => qbSync.close(), 1500);
        } catch(e) {}

        // 3. Notificação via Background Worker (injeção em abas, sincronização do Extrator .MD ao vivo e proxy para API do app)
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
                type: 'SYNC_LIVE_TEST_QUESTION',
                question: cardData
            }, (syncResp) => {
                if (syncResp && syncResp.question) {
                    storeLiveApiQuestion(syncResp.question);
                }
            });

            chrome.runtime.sendMessage({
                type: 'DISPATCH_QUESTION_DATA',
                questionData: cardData,
                bankName: targetBank
            }, () => {});
        }

        // 4. CustomEvent local se app estiver na mesma janela
        try {
            window.dispatchEvent(new CustomEvent('usmle_import_question', {
                detail: {
                    type: 'QBANK_QUESTION_SYNC',
                    question: cardData,
                    bankName: targetBank,
                    qid: currentQId
                }
            }));
        } catch(e) {}

        mostrarFeedbackDrawer(`✅ Questão #${currentQNumberExt} (QID: ${currentQId}) ${hasExp ? 'completa (.MD atualizado)' : 'sincronizada'}!`);
    };

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(['target_qbank_name', 'auto_sync_all_questions'], (res) => {
            const targetBank = res.target_qbank_name || 'UWorld Step 1';
            finishSync(targetBank);
        });
    } else {
        finishSync('UWorld Step 1');
    }
}

function criarFlashcardUI() {
    if (document.getElementById('qbankly-card-launcher')) return;

    // 1. Botão Flutuante Discreto na Margem Direita (com botão rápido +Fila e 📱 Remoto integrados)
    const launcher = document.createElement('div');
    launcher.id = 'qbankly-card-launcher';
    launcher.title = 'Abrir Painel Lateral da Questão, Adicionar à Fila ou Parear Celular';
    launcher.style.setProperty('position', 'fixed', 'important');
    launcher.style.setProperty('top', '50%', 'important');
    launcher.style.setProperty('right', '0px', 'important');
    launcher.style.setProperty('left', 'auto', 'important');
    launcher.style.setProperty('transform', 'translateY(-50%)', 'important');
    launcher.style.setProperty('border-radius', '12px 0 0 12px', 'important');
    launcher.style.setProperty('border-right', 'none', 'important');
    launcher.style.setProperty('border-left', '2px solid rgba(255,255,255,0.4)', 'important');
    launcher.style.setProperty('z-index', '2147483647', 'important');
    launcher.innerHTML = `
        <div id="qbankly-launcher-open-drawer" style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding-bottom:6px;" title="Abrir Gaveta de Flashcards & Captura">
            <span class="card-icon">⚡</span>
            <span class="card-label">Q-Bank</span>
            <span class="card-badge" id="qbankly-launcher-badge">Q1</span>
        </div>
        <button id="qbankly-launcher-add-queue" title="Adicionar questão atual à Fila de Sessão (+ Fila)" style="margin-top:4px; padding:4px 3px; border-radius:6px; border:1px solid rgba(255,255,255,0.45); background:rgba(15,23,42,0.55); color:#fde047; font-size:8px; font-weight:900; cursor:pointer; line-height:1.1; width:100%;">
            +Fila
        </button>
        <button id="qbankly-launcher-open-remote" title="Controle Remoto pelo Celular (QR Code)" style="margin-top:4px; padding:4px 3px; border-radius:6px; border:1px solid rgba(255,255,255,0.45); background:rgba(16,185,129,0.35); color:#fff; font-size:11px; font-weight:900; cursor:pointer; line-height:1.1; width:100%;">
            📱
        </button>
    `;
    document.body.appendChild(launcher);

    // 2. Aba Vertical na Margem Direita (Drawer Retrátil com estilos forçados)
    const drawer = document.createElement('div');
    drawer.id = 'qbankly-card-drawer';
    drawer.style.setProperty('position', 'fixed', 'important');
    drawer.style.setProperty('top', '0px', 'important');
    drawer.style.setProperty('right', '0px', 'important');
    drawer.style.setProperty('left', 'auto', 'important');
    drawer.style.setProperty('width', '360px', 'important');
    drawer.style.setProperty('height', '100vh', 'important');
    drawer.style.setProperty('border-left', '2px solid #334155', 'important');
    drawer.style.setProperty('border-right', 'none', 'important');
    drawer.style.setProperty('z-index', '2147483647', 'important');
    drawer.innerHTML = `
        <div style="padding: 14px 16px; border-bottom: 1px solid #1e293b; display: flex; align-items: center; justify-content: space-between; background: #1e293b;">
            <div style="display: flex; align-items: center; gap: 10px;">
                <div style="width: 32px; height: 32px; border-radius: 8px; background: #2563eb; display: flex; align-items: center; justify-content: center; font-size: 16px;">⚡</div>
                <div>
                    <div style="font-weight: 800; font-size: 13px; color: #fff; display: flex; align-items: center; gap: 6px;">
                        <span>Q-Bank & Automator</span>
                        <span id="drawer-header-qid" style="font-family: monospace; font-size: 10px; background: rgba(59,130,246,0.3); color: #93c5fd; padding: 2px 5px; border-radius: 4px;">Q-1</span>
                    </div>
                    <div style="font-size: 11px; color: #94a3b8;">API + Controle Mobile • v3.1</div>
                </div>
            </div>
            <div style="display:flex; align-items:center; gap:4px;">
                <button id="qbankly-drawer-open-remote" title="Conectar Celular via QR Code" style="background: rgba(16,185,129,0.2); border: 1px solid #10b981; color: #6ee7b7; font-size: 10px; font-weight: 800; cursor: pointer; padding: 4px 7px; border-radius: 6px;">📱 QR</button>
                <button id="qbankly-drawer-open-sidepanel" title="Abrir Side Panel Nativo (Lotes & Simulados)" style="background: rgba(59,130,246,0.2); border: 1px solid #3b82f6; color: #93c5fd; font-size: 10px; font-weight: 700; cursor: pointer; padding: 4px 7px; border-radius: 6px;">📐 Painel</button>
                <button id="qbankly-drawer-close" style="background: none; border: none; color: #94a3b8; font-size: 18px; cursor: pointer; padding: 4px 8px; border-radius: 6px;">✕</button>
            </div>
        </div>

        <div id="drawer-feedback" style="display: none; margin: 12px 14px 0 14px; padding: 8px 12px; background: rgba(16,185,129,0.15); border: 1px solid #10b981; border-radius: 8px; color: #6ee7b7; font-size: 11px; font-weight: 600;"></div>

        <div style="flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 12px;">
            <!-- Card de Controle Remoto Mobile (QR Code) + TTS Bilíngue (EN / PT-BR) -->
            <div style="padding: 12px; border-radius: 12px; background: linear-gradient(135deg, rgba(15,23,42,0.95), rgba(30,41,59,0.95)); border: 1px solid #3b82f6; box-shadow: 0 4px 12px rgba(37,99,235,0.15);">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <span style="font-size: 14px;">📱</span>
                        <span style="font-size: 11px; font-weight: 800; color: #fff; text-transform: uppercase; letter-spacing: 0.4px;">Controle pelo Celular & TTS</span>
                    </div>
                    <span id="drawer-remote-status-pill" style="font-size: 9px; font-weight: 800; padding: 2px 7px; border-radius: 999px; background: rgba(59,130,246,0.2); color: #93c5fd;">
                        Sala Pronta
                    </span>
                </div>

                <button id="btn-drawer-show-qr-modal" style="width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid #10b981; background: rgba(16,185,129,0.18); color: #6ee7b7; font-size: 11px; font-weight: 800; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; margin-bottom: 10px;">
                    📷 Escanear QR Code no Celular (100% Remoto)
                </button>

                <!-- TTS Bilíngue: Original (EN) vs Tradução (PT-BR) -->
                <div style="font-size: 10px; font-weight: 700; color: #94a3b8; margin-bottom: 5px; display: flex; align-items: center; justify-content: space-between;">
                    <span>🔊 Ouvir TTS (Voz Neural):</span>
                    <div style="display: flex; gap: 4px;">
                        <button id="btn-tts-lang-en" style="padding: 2px 7px; border-radius: 5px; border: 1px solid #3b82f6; background: #2563eb; color: #fff; font-size: 9.5px; font-weight: 800; cursor: pointer;">🇺🇸 Original EN</button>
                        <button id="btn-tts-lang-pt" style="padding: 2px 7px; border-radius: 5px; border: 1px solid #475569; background: #0f172a; color: #cbd5e1; font-size: 9.5px; font-weight: 800; cursor: pointer;">🇧🇷 Traduzir PT</button>
                    </div>
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 5px;">
                    <button class="btn-drawer-tts-play" data-sec="all" style="padding: 6px 4px; border-radius: 6px; border: 1px solid #334155; background: #0f172a; color: #e2e8f0; font-size: 10px; font-weight: 700; cursor: pointer;">▶️ Tudo</button>
                    <button class="btn-drawer-tts-play" data-sec="stem" style="padding: 6px 4px; border-radius: 6px; border: 1px solid #334155; background: #0f172a; color: #e2e8f0; font-size: 10px; font-weight: 700; cursor: pointer;">▶️ Enunc.</button>
                    <button class="btn-drawer-tts-play" data-sec="choices" style="padding: 6px 4px; border-radius: 6px; border: 1px solid #334155; background: #0f172a; color: #e2e8f0; font-size: 10px; font-weight: 700; cursor: pointer;">▶️ Opções</button>
                    <button class="btn-drawer-tts-play" data-sec="explanation" style="padding: 6px 4px; border-radius: 6px; border: 1px solid #334155; background: #0f172a; color: #e2e8f0; font-size: 10px; font-weight: 700; cursor: pointer;">▶️ Explic.</button>
                    <button class="btn-drawer-tts-play" data-sec="objective" style="padding: 6px 4px; border-radius: 6px; border: 1px solid #334155; background: #0f172a; color: #e2e8f0; font-size: 10px; font-weight: 700; cursor: pointer;">▶️ Object.</button>
                    <button id="btn-drawer-tts-stop" style="padding: 6px 4px; border-radius: 6px; border: 1px solid #7f1d1d; background: rgba(239,68,68,0.15); color: #fca5a5; font-size: 10px; font-weight: 700; cursor: pointer;">⏹️ Parar</button>
                </div>
            </div>

            <div id="drawer-status-card" style="padding: 14px; border-radius: 12px; background: #1e293b; border: 1px solid #334155;">
                <!-- Preenchido dinamicamente por atualizarStatusCardQuestaoAtual() -->
            </div>

            <!-- Seção Dinâmica de Flashcards Sugeridos da Questão (AnKing e Criados) -->
            <div id="drawer-suggested-cards-section" style="display: flex; flex-direction: column; gap: 10px;">
                <!-- Preenchido dinamicamente por renderizarCardsSugeridosQuestao() -->
            </div>
        </div>

        <div style="padding: 12px 14px; border-top: 1px solid #1e293b; background: #1e293b; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
            <button id="drawer-btn-prev" style="flex: 1; padding: 8px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #e2e8f0; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px;">⏮️ Anterior</button>
            <span id="drawer-q-counter" style="font-family: monospace; font-size: 12px; font-weight: bold; color: #94a3b8; padding: 0 4px;">Q1</span>
            <button id="drawer-btn-next" style="flex: 1; padding: 8px 12px; border-radius: 8px; border: 1px solid #2563eb; background: #2563eb; color: #fff; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px;">Próxima ⏭️</button>
        </div>
    `;
    document.body.appendChild(drawer);

    // Eventos
    const openDrawerTrigger = document.getElementById('qbankly-launcher-open-drawer');
    if (openDrawerTrigger) {
        openDrawerTrigger.addEventListener('click', (e) => {
            e.stopPropagation();
            drawer.classList.add('open');
            launcher.style.display = 'none';
            atualizarStatusCardQuestaoAtual();
        });
    }

    const addQueueTrigger = document.getElementById('qbankly-launcher-add-queue');
    if (addQueueTrigger) {
        addQueueTrigger.addEventListener('click', (e) => {
            e.stopPropagation();
            adicionarQuestaoAtualNaFila(false);
        });
    }

    const openRemoteLauncherBtn = document.getElementById('qbankly-launcher-open-remote');
    if (openRemoteLauncherBtn) {
        openRemoteLauncherBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            abrirModalQrCodeRemoto();
        });
    }

    const openRemoteDrawerHeaderBtn = document.getElementById('qbankly-drawer-open-remote');
    if (openRemoteDrawerHeaderBtn) {
        openRemoteDrawerHeaderBtn.addEventListener('click', () => {
            abrirModalQrCodeRemoto();
        });
    }

    const showQrModalBtn = document.getElementById('btn-drawer-show-qr-modal');
    if (showQrModalBtn) {
        showQrModalBtn.addEventListener('click', () => {
            abrirModalQrCodeRemoto();
        });
    }

    const btnLangEn = document.getElementById('btn-tts-lang-en');
    const btnLangPt = document.getElementById('btn-tts-lang-pt');
    if (btnLangEn && btnLangPt) {
        btnLangEn.addEventListener('click', () => {
            definirIdiomaTts('en');
        });
        btnLangPt.addEventListener('click', () => {
            definirIdiomaTts('pt');
        });
    }

    drawer.querySelectorAll('.btn-drawer-tts-play').forEach((btn) => {
        btn.addEventListener('click', () => {
            const sec = btn.getAttribute('data-sec') || 'all';
            lerSecaoBilingue(sec, ttsIdiomaAtual);
        });
    });

    const btnTtsStopDrawer = document.getElementById('btn-drawer-tts-stop');
    if (btnTtsStopDrawer) {
        btnTtsStopDrawer.addEventListener('click', () => pararLeitura());
    }

    const openSidePanelBtn = document.getElementById('qbankly-drawer-open-sidepanel');
    if (openSidePanelBtn) {
        openSidePanelBtn.addEventListener('click', () => {
            abrirSidePanelAutomator();
        });
    }

    document.getElementById('qbankly-drawer-close').addEventListener('click', () => {
        drawer.classList.remove('open');
        atualizarVisibilidadeBotaoQBank();
    });

    document.getElementById('drawer-btn-prev').addEventListener('click', () => navegarQuestaoDrawer(-1));
    document.getElementById('drawer-btn-next').addEventListener('click', () => navegarQuestaoDrawer(1));

    atualizarVisibilidadeBotaoQBank();
    atualizarStatusCardQuestaoAtual();
}

function mostrarFeedbackDrawer(texto) {
    if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarNotificacoes || configAtual.ocultarBotoesFlutuantes) {
        const fb = document.getElementById('drawer-feedback');
        if (fb) fb.style.display = 'none';
        return;
    }
    const fb = document.getElementById('drawer-feedback');
    if (fb) {
        fb.innerText = texto;
        fb.style.display = 'block';
        if (window._qbanklyDrawerFbTimer) clearTimeout(window._qbanklyDrawerFbTimer);
        window._qbanklyDrawerFbTimer = setTimeout(() => { fb.style.display = 'none'; }, 4000);
    }
}

function atualizarStatusCardQuestaoAtual() {
    const cardData = extrairDadosCompletosQuestao();
    const qId = cardData.qid || extrairIdQuestaoAtual();
    const hasApiHit = Boolean(lookupLiveApiQuestion(qId));

    const badgeLauncher = document.getElementById('qbankly-launcher-badge');
    if (badgeLauncher) badgeLauncher.innerText = 'Q' + currentQNumberExt;

    const headerQid = document.getElementById('drawer-header-qid');
    if (headerQid) headerQid.innerText = qId;

    const counter = document.getElementById('drawer-q-counter');
    if (counter) counter.innerText = 'Q' + currentQNumberExt;

    const statusCard = document.getElementById('drawer-status-card');
    if (!statusCard) return;

    chrome.storage.local.get(['saved_question_cards', 'qbankly_session_queue'], function(res) {
        const cardsMap = res.saved_question_cards || {};
        const cardExistente = cardsMap[qId];
        const queue = Array.isArray(res.qbankly_session_queue) ? res.qbankly_session_queue : [];
        const isQueued = queue.some((item) => String(item.qid) === String(qId));

        const val = validarDadosCompletosQuestao(cardData);
        
        // Checklist visual de integridade
        const checklistHtml = `
            <div style="margin-top: 8px; margin-bottom: 8px; padding: 10px; background: rgba(15,23,42,0.9); border-radius: 8px; border: 1px solid #334155; font-size: 11px; line-height: 1.6; color: #94a3b8;">
                <div style="font-weight: 700; color: #cbd5e1; font-size: 10px; text-transform: uppercase; margin-bottom: 6px; letter-spacing: 0.5px; display: flex; justify-content: space-between; align-items: center;">
                    <span>Fonte: <b style="color:${hasApiHit ? '#38bdf8' : '#a78bfa'}">${hasApiHit ? '⚡ API Qbankly JSON' : '🔍 DOM Inteligente'}</b></span>
                    <span style="font-size: 9px; padding: 2px 6px; border-radius: 4px; font-weight: bold; background: ${val.completo ? 'rgba(16,185,129,0.2); color: #34d399;' : 'rgba(239,68,68,0.2); color: #f87171;'}">
                        ${val.completo ? 'Pronto' : 'Campos Ocultos'}
                    </span>
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px 8px;">
                    <div><span style="color: ${val.status.stem ? '#34d399' : '#f87171'}">${val.status.stem ? '✓' : '✗'}</span> Enunciado</div>
                    <div><span style="color: ${val.status.choices ? '#34d399' : '#f87171'}">${val.status.choices ? '✓' : '✗'}</span> Alternativas</div>
                    <div><span style="color: ${val.status.explanation ? '#34d399' : '#f87171'}">${val.status.explanation ? '✓' : '✗'}</span> Explicação</div>
                    <div><span style="color: ${val.status.objective ? '#34d399' : '#f87171'}">${val.status.objective ? '✓' : '✗'}</span> Objective</div>
                    <div><span style="color: ${val.status.subject ? '#34d399' : '#f87171'}">${val.status.subject ? '✓' : '✗'}</span> Subj: <b style="color:#60a5fa">${cardData.subject || '---'}</b></div>
                    <div><span style="color: ${val.status.system ? '#34d399' : '#f87171'}">${val.status.system ? '✓' : '✗'}</span> Syst: <b style="color:#60a5fa">${cardData.system || 'Oculto'}</b></div>
                </div>
            </div>
        `;

        const queueActionsHtml = `
            <div style="display: flex; gap: 5px; margin-top: 6px;">
                <button id="btn-drawer-add-queue" style="flex: 1; padding: 8px 8px; border-radius: 8px; border: 1px solid ${isQueued ? '#10b981' : '#eab308'}; background: ${isQueued ? 'rgba(16,185,129,0.15)' : 'rgba(234,179,8,0.15)'}; color: ${isQueued ? '#34d399' : '#fde047'}; font-size: 10.5px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;">
                    ${isQueued ? `✓ Na Fila (${queue.length})` : `📌 + Fila (${queue.length})`}
                </button>
                <button id="btn-drawer-copy-md" style="padding: 8px 9px; border-radius: 8px; border: 1px solid #38bdf8; background: rgba(14,165,233,0.15); color: #7dd3fc; font-size: 10.5px; font-weight: 800; cursor: pointer;" title="Copiar Markdown (.MD) completo desta questão agora">
                    📋 Copiar .MD
                </button>
                <button id="btn-drawer-sidepanel-batch" style="padding: 8px 9px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #e2e8f0; font-size: 10.5px; font-weight: 700; cursor: pointer;" title="Abrir Exportação em Lote (.md)">
                    📥 Lote
                </button>
            </div>
        `;

        if (cardExistente) {
            statusCard.innerHTML = `
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                    <span style="font-size: 11px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Questão #${currentQNumberExt}</span>
                    <span style="font-size: 10px; font-weight: 700; background: rgba(16,185,129,0.2); color: #34d399; padding: 2px 8px; border-radius: 12px; display: inline-flex; align-items: center; gap: 4px;">
                        ● Flashcard Salvo
                    </span>
                </div>
                ${checklistHtml}
                <div style="font-size: 11px; color: #cbd5e1; background: #0f172a; padding: 8px; border-radius: 8px; border: 1px solid #1e293b; margin-bottom: 10px; max-height: 80px; overflow: hidden; text-overflow: ellipsis;">
                    <b>Frente:</b> ${(cardExistente.front || '').replace(/<[^>]+>/g, '').substring(0, 100)}...
                </div>
                <div style="display: flex; gap: 6px; margin-top: 8px;">
                    <button id="btn-gerar-card" style="flex: 1; padding: 9px 12px; border-radius: 8px; border: none; background: #2563eb; color: #fff; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 2px 8px rgba(37,99,235,0.4);">
                        ⚡ Abrir Flashcard
                    </button>
                    <button id="btn-criar-nota" style="flex: 1; padding: 9px 12px; border-radius: 8px; border: 1px solid #3b82f6; background: rgba(59,130,246,0.15); color: #60a5fa; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px;">
                        📝 Criar Nota
                    </button>
                </div>
                ${queueActionsHtml}
            `;
        } else {
            statusCard.innerHTML = `
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                    <span style="font-size: 11px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Questão #${currentQNumberExt}</span>
                    <span style="font-size: 10px; font-weight: 700; background: rgba(148,163,184,0.2); color: #94a3b8; padding: 2px 8px; border-radius: 12px;">
                        Sem Flashcard
                    </span>
                </div>
                ${checklistHtml}

                ${!val.completo && !configAtual.ocultarTodosFlutuantes && !configAtual.ocultarNotificacoes ? `
                    <div style="margin-bottom: 10px; padding: 8px 10px; background: rgba(239,68,68,0.1); border: 1px solid rgba(239,68,68,0.3); border-radius: 8px; font-size: 10px; color: #fca5a5; line-height: 1.4;">
                        ⚠️ <b>Aviso:</b> Responda a questão ou clique em "Click to Show" para liberar os dados.
                    </div>
                ` : ''}

                <div style="display: flex; gap: 6px; margin-bottom: 4px;">
                    ${!val.status.system ? `
                        <button id="btn-revelar-campos" style="flex: 1; padding: 8px 10px; border-radius: 8px; border: 1px solid #475569; background: #1e293b; color: #38bdf8; font-size: 11px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;">
                            🔍 Revelar
                        </button>
                    ` : ''}
                    <button id="btn-gerar-card" style="flex: 1; padding: 10px 12px; border-radius: 8px; border: none; background: ${val.completo ? 'linear-gradient(135deg, #2563eb, #4f46e5)' : '#334155'}; color: ${val.completo ? '#fff' : '#94a3b8'}; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 4px 12px rgba(37,99,235,0.3);">
                        ⚡ Flashcard
                    </button>
                    <button id="btn-criar-nota" style="flex: 1; padding: 10px 12px; border-radius: 8px; border: 1px solid #3b82f6; background: rgba(59,130,246,0.2); color: #93c5fd; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px;">
                        📝 Criar Nota
                    </button>
                </div>
                ${queueActionsHtml}
            `;
        }

        const btnRevelar = document.getElementById('btn-revelar-campos');
        if (btnRevelar) {
            btnRevelar.addEventListener('click', () => {
                const count = revelarCamposOcultos();
                mostrarFeedbackDrawer(`🔍 Botões 'Click to Show' acionados (${count}). Atualizando...`);
                setTimeout(() => {
                    atualizarStatusCardQuestaoAtual();
                    autoImportarQuestaoSeNavegou(true);
                }, 400);
            });
        }

        const btnGerar = document.getElementById('btn-gerar-card');
        if (btnGerar) {
            btnGerar.addEventListener('click', executarGeracaoFlashcard);
        }

        const btnCriarNota = document.getElementById('btn-criar-nota');
        if (btnCriarNota) {
            btnCriarNota.addEventListener('click', executarCriacaoNota);
        }

        const btnAddQueue = document.getElementById('btn-drawer-add-queue');
        if (btnAddQueue) {
            btnAddQueue.addEventListener('click', () => {
                adicionarQuestaoAtualNaFila(false);
                setTimeout(() => atualizarStatusCardQuestaoAtual(), 250);
            });
        }

        const btnCopyMd = document.getElementById('btn-drawer-copy-md');
        if (btnCopyMd) {
            btnCopyMd.addEventListener('click', () => {
                copiarMarkdownQuestaoAtual();
            });
        }

        const btnOpenBatch = document.getElementById('btn-drawer-sidepanel-batch');
        if (btnOpenBatch) {
            btnOpenBatch.addEventListener('click', abrirSidePanelAutomator);
        }

        // Renderiza cards sugeridos (AnKing / Criados) para a questão atual
        renderizarCardsSugeridosQuestao(qId);
    });
}

// =========================================================================
// Sincronização e Indexação O(1) de Flashcards por Tags/QID (AnKing & Criados)
// =========================================================================

let cachedExtensionCardsCatalog = [];
let cachedExtensionCardsIndex = new Map(); // QID limpo -> Array de cards
let hasInitializedCardsSync = false;

function extrairDigitosFinais(str) {
    if (!str || typeof str !== 'string') return null;
    const clean = str.trim().replace(/[)\]}>"';]+$/, '');
    let digits = '';
    for (let i = clean.length - 1; i >= 0; i--) {
        const ch = clean[i];
        if (ch >= '0' && ch <= '9') {
            digits = ch + digits;
        } else {
            break;
        }
    }
    if (digits.length >= 1) {
        const beforeIndex = clean.length - digits.length;
        const prefix = clean.substring(Math.max(0, beforeIndex - 5), beforeIndex).toLowerCase();
        if (prefix.endsWith('v') || prefix.endsWith('vol') || prefix.endsWith('step') || prefix.endsWith('pt')) {
            return null;
        }
        return digits;
    }
    return null;
}

function extrairQidsDeTexto(text) {
    if (!text || typeof text !== 'string') return [];
    const trimmed = text.trim();
    if (!trimmed) return [];
    const found = new Set();

    // 1. Extração por varredura reversa de dígitos finais (ex: "##AK_Step2_v12::#UWorld::Step::17499" -> "17499", "QID::752" -> "752")
    const fullTrailing = extrairDigitosFinais(trimmed);
    if (fullTrailing) {
        found.add(fullTrailing);
        const cleanNum = fullTrailing.replace(/^0+/, '') || fullTrailing;
        found.add(cleanNum);
    }

    // 2. Hierarquia AnKing / Decks com "::" (ex: "##AK_Step2_v12::#UWorld::Step::17499" ou "AnKing::Step 1::#UWorld::17499")
    if (trimmed.includes('::')) {
        const segs = trimmed.split('::').map(s => s.trim()).filter(Boolean);
        for (const seg of segs) {
            const segTrailing = extrairDigitosFinais(seg);
            if (segTrailing) {
                found.add(segTrailing);
                const cleanNum = segTrailing.replace(/^0+/, '') || segTrailing;
                found.add(cleanNum);
            }
            const sub = extrairQidsDeTexto(seg);
            sub.forEach(q => found.add(q));
        }
    }

    // 3. Padrões com prefixos conhecidos (qid:17499, #UWorld::17499, #COMLEX::24210, uworld-17499, #17499, qid:752, #752)
    const prefixRegex = /(?:^|[^\w])(?:qid|id|uworld|amboss|comlex|combank|usmle|nbme|step|question|item)?[:\s\-_#]*(\d{1,8})(?=[^\w]|$)/gi;
    let match;
    while ((match = prefixRegex.exec(trimmed)) !== null) {
        if (match[1]) {
            const rawNum = match[1];
            const matchIndex = match.index + (match[0].length - rawNum.length);
            const prefix = trimmed.substring(Math.max(0, matchIndex - 4), matchIndex).toLowerCase();
            if (prefix.endsWith('v') || prefix.endsWith('vol')) {
                continue;
            }
            const cleanNum = rawNum.replace(/^0+/, '') || rawNum;
            found.add(rawNum);
            found.add(cleanNum);
        }
    }

    // 4. Qualquer sequência isolada de 1 a 8 dígitos
    const listMatches = trimmed.match(/\b\d{1,8}\b/g);
    if (listMatches) {
        for (const num of listMatches) {
            const cleanNum = num.replace(/^0+/, '') || num;
            found.add(num);
            found.add(cleanNum);
        }
    }

    // 5. String puramente numérica ou com hashtag/qid (#17499, 17499, 752, #752)
    const stripped = trimmed.replace(/^[#\s\-_:qQidID]+|[#\s\-_:qQidID]+$/gi, '');
    if (/^\d{1,8}$/.test(stripped)) {
        found.add(stripped);
        const cleanNum = stripped.replace(/^0+/, '') || stripped;
        found.add(cleanNum);
    }

    return Array.from(found);
}

function extrairQidsDeTag(tag) {
    return extrairQidsDeTexto(tag);
}

function rebuildExtensionCardsIndex(cards) {
    if (!Array.isArray(cards)) return;
    cachedExtensionCardsCatalog = cards;
    cachedExtensionCardsIndex = new Map();

    const addCardToQid = (card, qidVal) => {
        if (!qidVal) return;
        const qStr = qidVal.toString().trim();
        const cleanQid = qStr.replace(/^(?:qid|id|q|#)[:\-_]*/i, '').trim();
        if (!cleanQid) return;
        const numQid = cleanQid.replace(/^0+/, '') || cleanQid;

        [cleanQid, numQid, qStr].forEach(q => {
            if (!q) return;
            if (!cachedExtensionCardsIndex.has(q)) {
                cachedExtensionCardsIndex.set(q, []);
            }
            const list = cachedExtensionCardsIndex.get(q);
            if (!list.includes(card)) {
                list.push(card);
            }
        });
    };

    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (!card) continue;

        // 1. Direct questionId and sourceQuestionId
        if (card.questionId) addCardToQid(card, card.questionId);
        if (card.sourceQuestionId) addCardToQid(card, card.sourceQuestionId);

        // 2. Array qids
        if (card.qids && Array.isArray(card.qids)) {
            card.qids.forEach(q => addCardToQid(card, q));
        }

        // 3. Tags (hierárquicas AnKing, platform tags, hashtags, números)
        if (card.tags && Array.isArray(card.tags)) {
            for (const tag of card.tags) {
                const extracted = extrairQidsDeTexto(tag);
                extracted.forEach(q => addCardToQid(card, q));
            }
        }

        // 4. Deck Name (subdecks e hierarquia como "AnKing::Step 1::#UWorld::17499")
        if (card.deckName) {
            const extracted = extrairQidsDeTexto(card.deckName);
            extracted.forEach(q => addCardToQid(card, q));
        }

        // 5. Card Fields (UWorld QIDs, AMBOSS, Question ID)
        if (Array.isArray(card.fields)) {
            for (const f of card.fields) {
                if (f && f.value) {
                    const extracted = extrairQidsDeTexto(f.value);
                    extracted.forEach(q => addCardToQid(card, q));
                }
            }
        }

        // 6. Texto do Front / Back / Details
        const fullTxt = `${card.frontPreview || card.front || ''} ${card.backPreview || card.back || ''} ${card.details || ''}`;
        const embeddedMatches = fullTxt.matchAll(/(?:Question\s*ID|Dados da Questão|QID|UWorld(?:\s*ID)?)[:\s\-_#]*\(?(?:ID:\s*)?(\d{1,8})\)?/gi);
        for (const m of embeddedMatches) {
            if (m[1]) addCardToQid(card, m[1]);
        }
    }
}

function initExtensionCardsSync() {
    if (hasInitializedCardsSync) return;
    hasInitializedCardsSync = true;

    // 1. Carrega do chrome.storage.local
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(['cardblocks_qbank_cards'], (res) => {
            if (res && Array.isArray(res.cardblocks_qbank_cards)) {
                rebuildExtensionCardsIndex(res.cardblocks_qbank_cards);
                renderizarCardsSugeridosQuestao();
            }
        });

        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.cardblocks_qbank_cards) {
                rebuildExtensionCardsIndex(changes.cardblocks_qbank_cards.newValue || []);
                renderizarCardsSugeridosQuestao();
            }
        });
    }

    // 2. BroadcastChannel para comunicação direta com a aba aberta do CardBlocks
    try {
        const bc = new BroadcastChannel('usmle_flashcards_sync');
        bc.onmessage = (event) => {
            if (!event.data) return;
            if (event.data.type === 'USMLE_CARDS_CATALOG_SYNC' && Array.isArray(event.data.cards)) {
                rebuildExtensionCardsIndex(event.data.cards);
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    const updateObj = { cardblocks_qbank_cards: event.data.cards };
                    if (isPaginaApplet() && !isDominioQBankExterno()) {
                        updateObj.last_connected_app_url = window.location.origin;
                    }
                    chrome.storage.local.set(updateObj);
                }
                renderizarCardsSugeridosQuestao();
            }
        };
    } catch (e) {}

    // 3. Listener para eventos diretos de janela emitidos pela aba do app
    window.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'USMLE_CARDS_CATALOG_SYNC' && Array.isArray(event.data.cards)) {
            rebuildExtensionCardsIndex(event.data.cards);
            const validAppOrigin = isPaginaApplet() && !isDominioQBankExterno() ? window.location.origin : undefined;
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                const updateObj = { cardblocks_qbank_cards: event.data.cards };
                if (validAppOrigin) updateObj.last_connected_app_url = validAppOrigin;
                chrome.storage.local.set(updateObj);
            }
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                try {
                    chrome.runtime.sendMessage({
                        type: 'STORE_CARDS_CATALOG',
                        cards: event.data.cards,
                        appUrl: validAppOrigin
                    }, () => {});
                } catch(e) {}
            }
            renderizarCardsSugeridosQuestao();
        }
    });

    window.addEventListener('usmle_cards_catalog_sync', (event) => {
        const detail = event.detail;
        if (detail && Array.isArray(detail.cards)) {
            rebuildExtensionCardsIndex(detail.cards);
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                const updateObj = { cardblocks_qbank_cards: detail.cards };
                if (isPaginaApplet() && !isDominioQBankExterno()) {
                    updateObj.last_connected_app_url = window.location.origin;
                }
                chrome.storage.local.set(updateObj);
            }
            renderizarCardsSugeridosQuestao();
        }
    });

    // 4. Se o catálogo local estiver vazio, pede ao background worker
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        setTimeout(() => {
            if (cachedExtensionCardsCatalog.length === 0) {
                chrome.runtime.sendMessage({ type: 'FETCH_MATCHING_CARDS', qid: extrairIdQuestaoAtual() }, (resp) => {
                    if (resp && resp.cards && resp.cards.length > 0) {
                        rebuildExtensionCardsIndex(resp.cards);
                        renderizarCardsSugeridosQuestao();
                    }
                });
            }
        }, 500);
    }
}

initExtensionCardsSync();

async function renderizarCardsSugeridosQuestao(overrideQid) {
    const container = document.getElementById('drawer-suggested-cards-section');
    if (!container) return;

    const rawQid = (overrideQid || extrairIdQuestaoAtual() || '').toString().trim();
    const cleanQid = rawQid.replace(/^(?:qid|id|q|#)[:\-_]*/i, '').trim();
    const numQid = cleanQid.replace(/^0+/, '') || cleanQid;

    if (!cleanQid) {
        container.innerHTML = '';
        return;
    }

    // 1. Busca no índice local de alta performance
    let matchedSet = new Set();
    const list1 = cachedExtensionCardsIndex.get(cleanQid);
    if (list1) list1.forEach(c => matchedSet.add(c));

    if (numQid !== cleanQid) {
        const list2 = cachedExtensionCardsIndex.get(numQid);
        if (list2) list2.forEach(c => matchedSet.add(c));
    }

    const listRaw = cachedExtensionCardsIndex.get(rawQid);
    if (listRaw) listRaw.forEach(c => matchedSet.add(c));

    // 2. Se vazio no índice, faz varredura linear de fallback
    if (matchedSet.size === 0 && cachedExtensionCardsCatalog.length > 0) {
        for (const c of cachedExtensionCardsCatalog) {
            const dn = (c.deckName || '').toLowerCase();
            const qStr = (c.questionId || '').toString();
            const tags = (c.tags || []).join(' ');
            if (
                dn.includes(cleanQid.toLowerCase()) ||
                dn.includes(numQid.toLowerCase()) ||
                qStr.includes(cleanQid) ||
                tags.includes(cleanQid) ||
                tags.includes(numQid)
            ) {
                matchedSet.add(c);
            }
        }
    }

    let matching = Array.from(matchedSet);

    // 3. Se ainda vazio, consulta o background service worker / backend
    if (matching.length === 0 && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        try {
            const resp = await new Promise(resolve => {
                chrome.runtime.sendMessage({ type: 'FETCH_MATCHING_CARDS', qid: cleanQid }, resolve);
            });
            if (resp && Array.isArray(resp.cards) && resp.cards.length > 0) {
                matching = resp.cards;
            }
        } catch (e) {}
    }

    if (matching.length === 0) {
        container.innerHTML = `
            <div style="padding: 12px; border-radius: 12px; background: rgba(30,41,59,0.5); border: 1px solid #334155; font-size: 11px; color: #94a3b8; text-align: center;">
                <div style="display: flex; align-items: center; justify-content: center; gap: 6px; font-weight: 700; color: #cbd5e1; margin-bottom: 4px;">
                    <span>🏷️ Nenhum Card AnKing / Criado com Tag #${cleanQid}</span>
                </div>
                <div style="font-size: 10px; color: #64748b;">
                    Ao criar um flashcard para esta questão, ele será vinculado automaticamente a esta QID.
                </div>
            </div>
        `;
        return;
    }

    const now = Date.now();
    const allSuspended = matching.every(c => c.isSuspended);

    let cardsHtml = `
        <div style="padding: 12px; border-radius: 12px; background: #1e293b; border: 1px solid #3b82f6; box-shadow: 0 4px 14px rgba(37,99,235,0.15);">
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid #334155;">
                <div style="display: flex; align-items: center; gap: 6px;">
                    <span style="font-size: 13px;">⚡</span>
                    <span style="font-size: 11px; font-weight: 800; color: #93c5fd; text-transform: uppercase; letter-spacing: 0.5px;">
                        Cards Sugeridos (${matching.length})
                    </span>
                </div>
                <span style="font-size: 10px; font-family: monospace; background: rgba(59,130,246,0.25); color: #60a5fa; padding: 2px 6px; border-radius: 4px; font-weight: bold;">
                    QID: ${cleanQid}
                </span>
            </div>

            <div style="font-size: 10px; color: #94a3b8; margin-bottom: 10px; line-height: 1.4;">
                Estes flashcards possuem tags, baralho ou associação direta com a questão <b>#${cleanQid}</b> (AnKing / Banco).
            </div>

            ${matching.length > 1 ? `
                <button id="btn-drawer-activate-all" style="width: 100%; margin-bottom: 10px; padding: 8px 10px; border-radius: 8px; border: none; background: linear-gradient(135deg, #2563eb, #3b82f6); color: #fff; font-size: 11px; font-weight: 800; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 2px 8px rgba(37,99,235,0.3);">
                    ⚡ Ativar Todos (${matching.length}) e Revisar Hoje
                </button>
            ` : ''}

            <div style="display: flex; flex-direction: column; gap: 8px;">
    `;

    matching.forEach((card, idx) => {
        const isSuspended = Boolean(card.isSuspended);
        const isDue = (card.nextReviewDate || 0) <= now && !isSuspended;
        const deckName = card.deckName || 'Baralho';
        const frontSnippet = (card.frontPreview || card.front || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\{\{c\d+::(.*?)\}\}/gi, '[$1]')
            .trim()
            .substring(0, 95);

        let statusBadge = '';
        if (isSuspended) {
            statusBadge = `<span style="font-size: 9px; padding: 2px 6px; border-radius: 4px; background: rgba(239,68,68,0.2); color: #f87171; font-weight: bold;">Inativo (Suspenso)</span>`;
        } else if (isDue) {
            statusBadge = `<span style="font-size: 9px; padding: 2px 6px; border-radius: 4px; background: rgba(245,158,11,0.2); color: #fbbf24; font-weight: bold;">Para Revisar Hoje</span>`;
        } else {
            const d = new Date(card.nextReviewDate || Date.now());
            const dStr = `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}`;
            statusBadge = `<span style="font-size: 9px; padding: 2px 6px; border-radius: 4px; background: rgba(16,185,129,0.2); color: #34d399; font-weight: bold;">Agendado (${dStr})</span>`;
        }

        cardsHtml += `
            <div style="background: #0f172a; border: 1px solid ${isSuspended ? '#7f1d1d' : isDue ? '#78350f' : '#1e293b'}; border-radius: 8px; padding: 9px; display: flex; flex-direction: column; gap: 6px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                    <span style="font-size: 9px; font-weight: 700; color: #94a3b8; text-transform: uppercase; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px;">
                        ${deckName}
                    </span>
                    ${statusBadge}
                </div>

                <div style="font-size: 11px; color: #e2e8f0; line-height: 1.35; font-weight: 500;">
                    ${frontSnippet || 'Flashcard relacionado'}...
                </div>

                <div style="display: flex; gap: 6px; margin-top: 4px;">
                    <button class="btn-card-act-today" data-card-id="${card.id}" style="flex: 1; padding: 6px 8px; border-radius: 6px; border: none; background: #059669; color: #fff; font-size: 10px; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px; box-shadow: 0 1px 4px rgba(5,150,105,0.3);">
                        ⚡ Ativar & Revisar Hoje
                    </button>
                    ${isSuspended ? `
                        <button class="btn-card-unsuspend" data-card-id="${card.id}" style="padding: 6px 8px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #e2e8f0; font-size: 10px; font-weight: 600; cursor: pointer;">
                            Ativar
                        </button>
                    ` : `
                        <button class="btn-card-schedule-today" data-card-id="${card.id}" style="padding: 6px 8px; border-radius: 6px; border: 1px solid #3b82f6; background: rgba(59,130,246,0.15); color: #93c5fd; font-size: 10px; font-weight: 600; cursor: pointer;">
                            Revisar Hoje
                        </button>
                    `}
                </div>
            </div>
        `;
    });

    cardsHtml += `
            </div>
        </div>
    `;

    container.innerHTML = cardsHtml;

    // Vincula Eventos
    const btnActivateAll = document.getElementById('btn-drawer-activate-all');
    if (btnActivateAll) {
        btnActivateAll.addEventListener('click', () => {
            matching.forEach(c => executarAcaoCardDrawer(c.id, 'activate_today', cleanQid));
            mostrarFeedbackDrawer(`⚡ Todos os ${matching.length} flashcards foram ativados e agendados para hoje!`);
            setTimeout(() => renderizarCardsSugeridosQuestao(cleanQid), 200);
        });
    }

    container.querySelectorAll('.btn-card-act-today').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const cardId = btn.getAttribute('data-card-id');
            executarAcaoCardDrawer(cardId, 'activate_today', cleanQid);
            mostrarFeedbackDrawer('⚡ Flashcard ativado e adicionado à fila de hoje!');
            setTimeout(() => renderizarCardsSugeridosQuestao(cleanQid), 200);
        });
    });

    container.querySelectorAll('.btn-card-unsuspend').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const cardId = btn.getAttribute('data-card-id');
            executarAcaoCardDrawer(cardId, 'unsuspend', cleanQid);
            mostrarFeedbackDrawer('🟢 Flashcard ativado!');
            setTimeout(() => renderizarCardsSugeridosQuestao(cleanQid), 200);
        });
    });

    container.querySelectorAll('.btn-card-schedule-today').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const cardId = btn.getAttribute('data-card-id');
            executarAcaoCardDrawer(cardId, 'schedule_today', cleanQid);
            mostrarFeedbackDrawer('📅 Flashcard agendado para revisão hoje!');
            setTimeout(() => renderizarCardsSugeridosQuestao(cleanQid), 200);
        });
    });
}

function executarAcaoCardDrawer(cardId, action, qid) {
    if (!cardId) return;

    // 1. Atualização otimista imediata na memória para feedback instantâneo (0ms)
    const card = cachedExtensionCardsCatalog.find(c => c.id === cardId);
    if (card) {
        if (action === 'activate_today' || action === 'activate_and_schedule_today') {
            card.isSuspended = false;
            card.nextReviewDate = Date.now() - 1000;
            card.isDue = true;
            if (qid) {
                card.questionId = qid;
                if (!card.qids) card.qids = [];
                if (!card.qids.includes(qid)) card.qids.push(qid);
            }
        } else if (action === 'unsuspend') {
            card.isSuspended = false;
        } else if (action === 'schedule_today') {
            card.nextReviewDate = Date.now() - 1000;
            card.isDue = true;
            card.isSuspended = false;
        }
        rebuildExtensionCardsIndex(cachedExtensionCardsCatalog);
    }

    // 2. Notifica Background Service Worker da extensão
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
            type: 'DISPATCH_CARD_ACTION',
            payload: { cardId, action, qid }
        }, () => {});
    }

    // 3. BroadcastChannel para abas no mesmo domínio
    try {
        const bc = new BroadcastChannel('usmle_flashcards_sync');
        bc.postMessage({
            type: 'CARD_ACTION',
            payload: { cardId, action, qid }
        });
        setTimeout(() => bc.close(), 1000);
    } catch (e) {}

    // 4. Salva no chrome.storage.local
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ cardblocks_qbank_cards: cachedExtensionCardsCatalog });
    }
}

function executarGeracaoFlashcard() {
    revelarCamposOcultos();
    const cardData = extrairDadosCompletosQuestao();
    despacharDadosParaFlashcards(cardData);
    autoImportarQuestaoSeNavegou();
    if (typeof atualizarStatusCardQuestaoAtual === 'function') {
        atualizarStatusCardQuestaoAtual();
    }
}

// Handshake: Se a janela aberta informar que está pronta para receber os dados
window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'USMLE_FLASHCARD_TAB_READY') {
        if (event.source) {
            flashcardWindowRef = event.source;
            const cardData = extrairDadosCompletosQuestao();
            try {
                event.source.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: cardData }, '*');
                mostrarFeedbackDrawer('Sessão conectada! Dados importados com sucesso.');
            } catch (e) {}
        }
    }
});

function navegarQuestaoDrawer(direcao) {
    if (direcao > 0) {
        acionarBotao('next');
        currentQNumberExt++;
    } else if (direcao < 0 && currentQNumberExt > 1) {
        acionarBotao('previous');
        currentQNumberExt--;
    }
    setTimeout(() => {
        atualizarVisibilidadeBotaoQBank();
        atualizarStatusCardQuestaoAtual();
        agendarImportacaoRapida();
    }, 150);
}

// Mecanismo de agendamento ultra-rápido de importação com retentativas
let activeSyncTimers = [];
function agendarImportacaoRapida() {
    activeSyncTimers.forEach(t => clearTimeout(t));
    activeSyncTimers = [];

    const delays = [30, 100, 250, 500, 900, 1500];
    delays.forEach(d => {
        const timer = setTimeout(() => {
            if (isPaginaResolucaoQBank()) {
                revelarCamposOcultos();
                autoImportarQuestaoSeNavegou();
                if (typeof atualizarStatusCardQuestaoAtual === 'function') {
                    atualizarStatusCardQuestaoAtual();
                }
            }
        }, d);
        activeSyncTimers.push(timer);
    });
}

// Mecanismo específico para captura enriquecida pós-resposta no modo Tutored:
// Quando o usuário clica em Submit, a explicação, educational objective e gabarito são renderizados no DOM.
// Este agendador executa múltiplas varreduras e força a atualização dos dados completos no applet/storage sem precisar voltar à questão.
let activeSubmitSyncTimers = [];
function agendarCapturaAposSubmit() {
    activeSubmitSyncTimers.forEach(t => clearTimeout(t));
    activeSubmitSyncTimers = [];

    const submitDelays = [80, 200, 450, 800, 1300, 2000, 3200, 5000];
    submitDelays.forEach(d => {
        const timer = setTimeout(() => {
            if (isPaginaResolucaoQBank()) {
                revelarCamposOcultos();
                autoImportarQuestaoSeNavegou(true);
                if (typeof atualizarStatusCardQuestaoAtual === 'function') {
                    atualizarStatusCardQuestaoAtual();
                }
            }
        }, d);
        activeSubmitSyncTimers.push(timer);
    });
}

function verificarMudancaEstadoQuestao() {
    if (!isPaginaResolucaoQBank()) return;
    const qData = detectarDadosQuestaoQBank();
    if (!qData.qId && !qData.questionIndex) return;

    if (qData.qId && qData.qId !== lastImportedQId) {
        agendarImportacaoRapida();
    }

    const qChanged = qData.qId !== lastDetectedQId || (qData.questionIndex && qData.questionIndex !== lastDetectedQIndex);
    const phaseChanged = qData.phase !== lastDetectedPhase;

    if (phaseChanged && qData.phase === 'review') {
        // Entrou em modo de revisão/gabarito revelado no modo Tutored: dispara captura completa imediata!
        agendarCapturaAposSubmit();
    }

    if (qChanged || phaseChanged) {
        const isFirst = lastDetectedQId === null && lastDetectedQIndex === null;
        lastDetectedQId = qData.qId;
        lastDetectedQIndex = qData.questionIndex;
        lastDetectedPhase = qData.phase;

        if (qData.questionIndex) {
            currentQNumberExt = qData.questionIndex;
        }

        if (!isFirst) {
            const now = Date.now();
            if (now - pacerLastTrigger > 350) {
                pacerLastTrigger = now;
                const actionId = `pacer-sync-${now}-${Math.random().toString(36).substring(2, 7)}`;
                const payload = {
                    type: "PACER_SYNC_STATE",
                    actionId: actionId,
                    id: actionId,
                    questionIndex: qData.questionIndex,
                    totalQuestions: qData.totalQuestions,
                    phase: qData.phase,
                    qId: qData.qId,
                    ts: now
                };

                if (pacerWindow && !pacerWindow.closed) {
                    try { pacerWindow.postMessage(payload, "*"); } catch(e) {}
                }
                try {
                    const bc = new BroadcastChannel('usmle_pacer_sync');
                    bc.postMessage(payload);
                    setTimeout(() => bc.close(), 1000);
                } catch(e) {}
                try {
                    localStorage.setItem('pacer_action', JSON.stringify(payload));
                    window.dispatchEvent(new CustomEvent('pacer_action', { detail: payload }));
                    window.postMessage(payload, '*');
                } catch(e) {}
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    chrome.storage.local.set({ pacer_action: payload });
                }
                if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                    chrome.runtime.sendMessage({
                        type: 'DISPATCH_PACER_ACTION',
                        action: payload
                    }, () => {});
                }
            }
        }
    }
}

// Monitoramento contínuo da página de resolução e navegação
setInterval(() => {
    atualizarVisibilidadeBotaoQBank();
    if (isPaginaResolucaoQBank()) {
        verificarMudancaEstadoQuestao();
    }
}, 400);

// Observador de mutações no DOM para capturar imediatamente mudanças de questão e revelação de respostas/explicações
try {
    const domObserver = new MutationObserver((mutations) => {
        if (!isPaginaResolucaoQBank()) return;
        verificarMudancaEstadoQuestao();

        // Detecta inserção de novos blocos de explicação, alerta de resposta ou gabarito
        for (const mutation of mutations) {
            if (mutation.addedNodes.length > 0) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType === 1) {
                        const el = node;
                        const txt = (el.innerText || el.textContent || '').toLowerCase();
                        const cls = (el.className || '').toString().toLowerCase();
                        if (
                            cls.includes('explanation') ||
                            cls.includes('educational') ||
                            cls.includes('bottom') ||
                            cls.includes('result') ||
                            cls.includes('alert') ||
                            txt.includes('educational objective') ||
                            txt.includes('bottom line') ||
                            txt.includes('bottom-line') ||
                            txt.includes('explanation') ||
                            txt.includes('gabarito') ||
                            txt.includes('correct') ||
                            txt.includes('incorrect')
                        ) {
                            agendarCapturaAposSubmit();
                            break;
                        }
                    }
                }
            }
        }
    });

    if (document.body) {
        domObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: false
        });
    } else {
        window.addEventListener('DOMContentLoaded', () => {
            domObserver.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: false
            });
        });
    }
} catch(e) {}

// Listeners de clique e teclado para navegação veloz (Next, Prev, números 1..10, setas)
document.addEventListener('click', (e) => {
    const target = e.target;
    if (!target) return;
    const isNavElement = target.closest('button[title*="Next" i], button[title*="Previous" i], button[aria-label*="Next" i], button[aria-label*="Previous" i], button, a, li[tabindex], [class*="cursor-pointer"]');
    if (isNavElement && isPaginaResolucaoQBank()) {
        agendarImportacaoRapida();
    }
}, true);

document.addEventListener('keydown', (e) => {
    if (!isPaginaResolucaoQBank()) return;
    
    // Ignora quando digitando em inputs, textareas ou contenteditable
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;

    if (e.key === 'ArrowRight' || (e.altKey && (e.key === 'n' || e.key === 'N'))) {
        notificarPacer(true, false, false);
        agendarImportacaoRapida();
    } else if (e.key === 'ArrowLeft' || (e.altKey && (e.key === 'p' || e.key === 'P'))) {
        notificarPacer(false, false, true);
        agendarImportacaoRapida();
    } else if (e.key === 'Enter' || (e.altKey && (e.key === 's' || e.key === 'S'))) {
        notificarPacer(false, true, false);
        agendarCapturaAposSubmit();
        agendarImportacaoRapida();
    } else if (e.key === 'n' || e.key === 'p') {
        if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            if (e.key === 'n') notificarPacer(true, false, false);
            if (e.key === 'p') notificarPacer(false, false, true);
            agendarImportacaoRapida();
        }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.altKey) {
        agendarImportacaoRapida();
    }
}, true);

window.addEventListener('DOMContentLoaded', () => {
    criarBarraUI();
    criarFlashcardUI();
    atualizarVisibilidadeBotaoQBank();
});
if (document.body) {
    criarFlashcardUI();
    atualizarVisibilidadeBotaoQBank();
}

// --- Beep Sonoro ---
function playBeep(isActivation) {
    if (configAtual.ocultarTodosFlutuantes || configAtual.silenciarAvisosSonoros) return;
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination); osc.type = 'sine';
        if (isActivation) { osc.frequency.setValueAtTime(500, ctx.currentTime); osc.frequency.exponentialRampToValueAtTime(800, ctx.currentTime + 0.1); } 
        else { osc.frequency.setValueAtTime(800, ctx.currentTime); osc.frequency.exponentialRampToValueAtTime(500, ctx.currentTime + 0.1); }
        gain.gain.setValueAtTime(0.05, ctx.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
        osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.15);
    } catch(e) {}
}

function obterVozesAsync() {
    return new Promise(resolve => {
        let vozes = window.speechSynthesis.getVoices();
        if (vozes.length > 0) resolve(vozes);
        else window.speechSynthesis.onvoiceschanged = () => resolve(window.speechSynthesis.getVoices());
    });
}

// --- Player State Machine ---
let filaDeLeitura = [];
let indiceLeitura = 0;
let isPaused = false;
let currentUtterance = null; 
let currentWordSpans = [];

function limparDestaques() { document.querySelectorAll('.voz-highlight').forEach(el => el.classList.remove('voz-highlight')); }

function pararLeitura() {
    window.speechSynthesis.cancel();
    filaDeLeitura = []; indiceLeitura = 0; isPaused = false;
    limparDestaques(); esconderBarraUI();
}

function alternarPlayPause() {
    if (filaDeLeitura.length === 0) return;
    if (isPaused) { window.speechSynthesis.resume(); isPaused = false; atualizarBarraUI('tocando'); } 
    else { window.speechSynthesis.pause(); isPaused = true; atualizarBarraUI('pausado'); }
}

function navegarFrase(direcao) {
    if (filaDeLeitura.length === 0) return;
    window.speechSynthesis.cancel();
    indiceLeitura += direcao;
    if (indiceLeitura < 0) indiceLeitura = 0;
    isPaused = false; tocarAtual();
}

async function tocarAtual() {
    limparDestaques();
    currentWordSpans = [];

    if (indiceLeitura >= filaDeLeitura.length) { pararLeitura(); return; }

    atualizarBarraUI('tocando');
    const item = filaDeLeitura[indiceLeitura];
    const isPt = item.lang === 'pt' || item.isTranslatedPt === true;
    let textToSpeak = (item.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    
    if (item.node) {
        try {
            item.node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (e) {}

        if (isPt) {
            if (!configAtual.ocultarTodosFlutuantes && !configAtual.ocultarDestaquesTts) {
                item.node.classList.add('voz-highlight');
            }
        } else {
            const existingSpans = item.node.querySelectorAll('.palavra-lida');
            existingSpans.forEach(span => {
                const parent = span.parentNode;
                while(span.firstChild) parent.insertBefore(span.firstChild, span);
                parent.removeChild(span);
            });
            
            const walker = document.createTreeWalker(item.node, NodeFilter.SHOW_TEXT, null, false);
            let textNodes = [];
            while(walker.nextNode()) {
                const pTag = walker.currentNode.parentNode.tagName.toLowerCase();
                if (pTag !== 'script' && pTag !== 'style' && walker.currentNode.nodeValue.trim() !== '') textNodes.push(walker.currentNode);
            }

            if (textNodes.length > 0) {
                textToSpeak = "";
                textNodes.forEach(textNode => {
                    const parts = textNode.nodeValue.split(/(\s+)/);
                    const fragment = document.createDocumentFragment();
                    parts.forEach(part => {
                        if (part.trim() === '') {
                            fragment.appendChild(document.createTextNode(part)); textToSpeak += part;
                        } else {
                            const span = document.createElement('span'); span.textContent = part; span.className = 'palavra-lida';
                            currentWordSpans.push({ span: span, index: textToSpeak.length });
                            textToSpeak += part; fragment.appendChild(span);
                        }
                    });
                    if (!textToSpeak.match(/\s$/)) { textToSpeak += " "; fragment.appendChild(document.createTextNode(" ")); }
                    textNode.parentNode.replaceChild(fragment, textNode);
                });
            }
        }
    }

    const vozes = await obterVozesAsync(); 
    currentUtterance = new SpeechSynthesisUtterance(textToSpeak);
    
    if (isPt) {
        const vozPT =
            vozes.find(v => v.lang.toLowerCase().includes('pt-br') && (v.name.includes('Natural') || v.name.includes('Online') || v.name.includes('Francisca') || v.name.includes('Antonio') || v.name.includes('Thalita'))) ||
            vozes.find(v => v.lang.toLowerCase().includes('pt-br')) ||
            vozes.find(v => v.lang.toLowerCase().includes('pt'));
        if (vozPT) currentUtterance.voice = vozPT;
        currentUtterance.lang = 'pt-BR';
    } else {
        let vozEncontrada = false;
        if (configAtual.vozEscolhida && configAtual.vozEscolhida !== 'default') {
            const voz = vozes.find(v => v.name === configAtual.vozEscolhida);
            if (voz) { currentUtterance.voice = voz; vozEncontrada = true; }
        }
        if (!vozEncontrada) {
            const nomesDesejados = ["Ava", "Andrew", "Emma", "Brian"];
            const vozPreferencial = vozes.find(v => nomesDesejados.some(n => v.name.includes(n)) && v.name.includes('Online'));
            if (vozPreferencial) currentUtterance.voice = vozPreferencial; else currentUtterance.lang = 'en-US'; 
        }
    }
    
    currentUtterance.rate = item.rate || parseFloat(configAtual.velocidadeVoz) || 1.1;

    if (!isPt) {
        currentUtterance.onboundary = (event) => {
            if (event.name === 'word') {
                limparDestaques();
                if (configAtual.ocultarTodosFlutuantes || configAtual.ocultarDestaquesTts) return;
                let spanAtual = null;
                for (let i = currentWordSpans.length - 1; i >= 0; i--) {
                    if (event.charIndex >= currentWordSpans[i].index) { spanAtual = currentWordSpans[i].span; break; }
                }
                if (spanAtual) spanAtual.classList.add('voz-highlight');
            }
        };
    }

    currentUtterance.onend = () => { if(!isPaused) { indiceLeitura++; tocarAtual(); } };
    currentUtterance.onerror = () => { limparDestaques(); };
    window.speechSynthesis.speak(currentUtterance);
}

function iniciarFila(itens) {
    pararLeitura(); 
    if (!itens || itens.length === 0) return;
    filaDeLeitura = itens; indiceLeitura = 0; tocarAtual();
}

async function falarFeedback(texto) {
    if (configAtual.ocultarTodosFlutuantes || configAtual.silenciarAvisosSonoros) return;
    pararLeitura(); 
    const vozes = await obterVozesAsync();
    const msg = new SpeechSynthesisUtterance(texto);
    const vozPT = vozes.find(v => v.lang.includes('pt-BR') && (v.name.includes('Natural') || v.name.includes('Online')));
    if (vozPT) msg.voice = vozPT; else msg.lang = 'pt-BR';
    msg.rate = parseFloat(configAtual.velocidadeVoz) || 1.1;
    window.speechSynthesis.speak(msg);
}

// --- Funções de Extração Inteligente por Blocos, Imagens, Highlights e Tabelas ---
function limparEFormatarTabelaHtml(tableEl) {
    if (!tableEl) return '';
    const clone = tableEl.cloneNode(true);
    clone.querySelectorAll('script, style, button, [role="button"]').forEach(el => {
        const img = el.querySelector('img');
        if (img) el.replaceWith(img);
        else el.remove();
    });
    clone.querySelectorAll('img').forEach(img => {
        const src = img.getAttribute('src') || img.getAttribute('data-src') || img.src;
        if (src) {
            try { img.src = new URL(src, window.location.href).href; } catch(e){}
        }
        img.removeAttribute('style');
        img.className = 'max-h-72 max-w-full rounded-lg my-2 object-contain mx-auto block';
    });
    clone.className = 'qbank-imported-table border-collapse w-full my-3 text-xs sm:text-sm border border-gray-300 dark:border-gray-700';
    clone.querySelectorAll('th, td').forEach(cell => {
        cell.className = 'border border-gray-300 dark:border-gray-700 p-2 text-left';
    });
    clone.querySelectorAll('th').forEach(th => {
        th.className += ' font-bold bg-gray-100 dark:bg-gray-800';
    });
    return clone.outerHTML;
}

// Limpa e normaliza o HTML preservando imagens, tabelas e trechos com highlight
function limparEFormatarConteudoHtml(containerEl) {
    if (!containerEl) return '';
    const clone = containerEl.cloneNode(true);

    // 1. Remove scripts, styles, toolbars de highlight que NÃO contêm imagens
    clone.querySelectorAll('script, style, .markBtnContainer, [aria-label*="Clear highlights" i], [class*="Clear highlights" i]').forEach(el => el.remove());
    
    // 2. Trata botões / links / containers de ampliar imagem (desembrulha a imagem para não perder na remoção)
    clone.querySelectorAll('button, a, div[role="button"], span[role="button"], figure, div[class*="aspect-square"]').forEach(btn => {
        const imgs = Array.from(btn.querySelectorAll('img'));
        if (imgs.length > 0) {
            const fragment = document.createDocumentFragment();
            imgs.forEach(im => fragment.appendChild(im));
            btn.replaceWith(fragment);
        } else {
            const btnText = (btn.innerText || '').trim().toLowerCase();
            if (btnText.includes('clear highlights') || btnText.includes('mark question') || btnText.includes('exhibit')) {
                btn.remove();
            }
        }
    });

    // 3. Converte todas as imagens para URLs absolutas e aplica estilização responsiva
    clone.querySelectorAll('img').forEach(img => {
        const rawSrc = img.getAttribute('src') || 
                       img.getAttribute('data-src') || 
                       img.getAttribute('data-zoom-src') || 
                       img.getAttribute('data-original-src') || 
                       img.getAttribute('data-highres-src') || 
                       img.src;
        if (rawSrc) {
            try {
                img.src = new URL(rawSrc, window.location.href).href;
            } catch(e) {
                img.src = rawSrc;
            }
        }
        img.removeAttribute('srcset');
        img.removeAttribute('style');
        img.removeAttribute('loading');
        img.className = 'max-h-96 max-w-full rounded-xl my-3 shadow-xs border border-gray-200 dark:border-gray-700 object-contain mx-auto block cursor-pointer';
    });

    // 4. Converte links para imagens em tags <img> nativas
    clone.querySelectorAll('a[href]').forEach(a => {
        const href = a.getAttribute('href');
        if (!href) return;
        const isImgLink = /\.(png|jpe?g|webp|gif|svg|bmp)(\?.*)?$/i.test(href) ||
                          href.includes('/media/') ||
                          href.includes('/images/') ||
                          href.includes('/webi/');
        if (isImgLink && !a.querySelector('img')) {
            try {
                const absSrc = new URL(href, window.location.href).href;
                const img = document.createElement('img');
                img.src = absSrc;
                img.className = 'max-h-96 max-w-full rounded-xl my-3 shadow-xs border border-gray-200 dark:border-gray-700 object-contain mx-auto block cursor-pointer';
                a.replaceWith(img);
            } catch(e) {}
        }
    });

    // 5. Converte e normaliza todas as variações de trechos com Highlight (<mark>, spans com classes ou inline styles)
    const highlightElements = clone.querySelectorAll('mark, [class*="highlight" i], [class*="bg-yellow" i], [class*="bg-amber" i], [data-highlight], span[style*="background"]');
    highlightElements.forEach(hlEl => {
        hlEl.className = 'qbank-highlight bg-amber-200 dark:bg-amber-400/40 text-gray-900 dark:text-gray-100 px-1 py-0.5 rounded font-medium shadow-xs';
        hlEl.style.backgroundColor = '#fef08a';
        hlEl.style.color = '#111827';
        hlEl.style.borderRadius = '3px';
        hlEl.style.padding = '1px 3px';
    });

    // 6. Formata tabelas internas
    clone.querySelectorAll('table').forEach(tbl => {
        const tblHtml = limparEFormatarTabelaHtml(tbl);
        if (tblHtml) {
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = tblHtml;
            tbl.replaceWith(tempDiv.firstElementChild || tbl);
        }
    });

    return clone.innerHTML.trim();
}

function getBlocosDeTexto(container) {
    const itens = [];
    if (!container) return itens;

    const formattedFull = limparEFormatarConteudoHtml(container);
    if (formattedFull && formattedFull.length > 0) {
        itens.push({ text: formattedFull, node: container });
        return itens;
    }

    const tables = container.querySelectorAll('table');
    if (tables.length > 0) {
        tables.forEach(tbl => {
            const tableHtml = limparEFormatarTabelaHtml(tbl);
            if (tableHtml) itens.push({ text: tableHtml, node: tbl });
        });
    }

    const blocos = container.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6');
    blocos.forEach(b => {
        if (b.closest('table')) return;
        const hasBlockChildren = Array.from(b.children).some(child => ['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(child.tagName));
        if (!hasBlockChildren && b.innerText.trim().length > 0) itens.push({ text: b.innerHTML.trim() || b.innerText, node: b });
    });

    if (itens.length === 0 && container.innerText.trim().length > 0) {
        itens.push({ text: container.innerHTML.trim() || container.innerText, node: container });
    }
    return itens;
}

function extrairEnunciadoParaFila() {
    // 1. Tenta seletores diretos de enunciados de Q-Banks (no Qbankly /test, pode haver mais de um div.!text-ink: o 1º é o stem e o 2º é a explicação)
    const seletoresStem = [
        '.max-w-5xl div.\\!text-ink',
        '[class*="questionBody"]',
        '#questionBody',
        '.question-stem',
        '.q-stem',
        '.stem',
        'div[id*="qStem"]',
        'div[class*="question-content"]',
        'div[data-testid="question-stem"]',
        'article.question',
        '.case-study'
    ];
    const choicesAnchor =
        Array.from(
            document.querySelectorAll(
                '.choices-container, .answer-choices, table.choices, table:has([role="radio"]), table:has(input[type="radio"]), table:has(tr .lucide-check), table:has(tr .lucide-x), table:has(tr.cursor-default)'
            )
        ).find((el) => !isInsideExtensionUi(el) && !el.classList.contains('table-default-style')) || null;

    for (let sel of seletoresStem) {
        try {
            const els = Array.from(document.querySelectorAll(sel));
            for (const el of els) {
                if (isInsideExtensionUi(el)) continue;
                // Ignora se este bloco estiver DEPOIS da tabela de alternativas (pois seria a explicação!)
                if (
                    choicesAnchor &&
                    !el.contains(choicesAnchor) &&
                    Boolean(choicesAnchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
                ) {
                    continue;
                }
                if (el && ((el.innerText && el.innerText.trim().length > 20) || el.querySelector('img, table'))) {
                    const formattedHtml = limparEFormatarConteudoHtml(el);
                    if (formattedHtml && formattedHtml.length > 15) {
                        return [{ text: formattedHtml, node: el }];
                    }
                }
            }
        } catch(e) {}
    }

    // 2. Fallback inteligente para UWorld / Qbankly (parágrafos clínicos e tabelas de exames antes das opções)
    const elements = Array.from(document.querySelectorAll('p, table.table-default-style, div'));
    const blocosStem = [];
    for (let el of elements) {
        if (isInsideExtensionUi(el)) continue;
        if (
            choicesAnchor &&
            (choicesAnchor === el ||
                choicesAnchor.contains(el) ||
                Boolean(choicesAnchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
        ) {
            continue;
        }
        const txt = (el.innerText || '').trim();
        const hasImg = Boolean(el.querySelector('img'));
        const isLabTable = el.tagName === 'TABLE' && !el.querySelector('[role="radio"], input[type="radio"]');
        if ((txt.length > 40 || hasImg || isLabTable) && !txt.includes('Clear highlights') && !txt.includes('Mark Question') && !txt.includes('Item ') && !txt.includes('Question Id:')) {
            const hasChoiceHeader = /(?:Options|Alternativas|Educational objective)/i.test(txt);
            if (!hasChoiceHeader && !el.querySelector('table.choices, [role="radio"], input[type="radio"]')) {
                const jaAdicionado = blocosStem.some(b => b.node && (b.node.contains(el) || el.contains(b.node)));
                if (!jaAdicionado) {
                    const formatted = el.tagName === 'TABLE' ? limparEFormatarTabelaHtml(el) : limparEFormatarConteudoHtml(el);
                    blocosStem.push({ text: formatted || txt, node: el });
                }
            }
        }
    }
    if (blocosStem.length > 0) return blocosStem;

    return [{ text: "Texto do enunciado não identificado.", node: null }];
}

function extrairAlternativasDetalhadas() {
    const list = [];
    const seenLetters = new Set();

    // 0. Procura banner superior de resultado da questão (role="alert")
    let explicitCorrectFromBanner = '';
    let isQuestionMarkedCorrectOnPage = false;
    let isQuestionMarkedIncorrectOnPage = false;

    const alertElements = Array.from(document.querySelectorAll('div[role="alert"], [class*="border-l-red"], [class*="border-l-green"]'));
    alertElements.forEach(alertEl => {
        if (isInsideExtensionUi(alertEl)) return;
        const textAlert = (alertEl.innerText || alertEl.textContent || '').trim();
        if (/Incorrect/i.test(textAlert)) isQuestionMarkedIncorrectOnPage = true;
        if (/^Correct|\bCorrect\b/i.test(textAlert) && !/Incorrect/i.test(textAlert)) isQuestionMarkedCorrectOnPage = true;

        const matchCorrect = textAlert.match(/Correct\s*answer\s*[:\n\s]*([A-H])/i);
        if (matchCorrect && matchCorrect[1]) {
            explicitCorrectFromBanner = matchCorrect[1].toUpperCase();
        }
    });

    // 1. Escopa estritamente à tabela de alternativas do Q-Bank (nunca misturando com tabelas de exames/explicação .table-default-style)
    const candidateTables = Array.from(document.querySelectorAll('table')).filter(
        (t) =>
            !isInsideExtensionUi(t) &&
            !t.classList.contains('table-default-style') &&
            !t.closest('.table-default-style')
    );
    const parentTable =
        candidateTables.find((t) =>
            t.matches('table.choices') ||
            Boolean(t.querySelector('[role="radio"], input[type="radio"], tr .lucide-check, tr .lucide-x'))
        ) ||
        candidateTables.find((t) => {
            const trs = Array.from(t.querySelectorAll('tbody tr, tr'));
            const letterRows = trs.filter((tr) => /^\s*[A-H][\.\)]/m.test((tr.innerText || '').trim()));
            return letterRows.length >= 2 && letterRows.length <= 10;
        }) ||
        null;

    let tableHeaders = [];
    if (parentTable) {
        const headerRow = parentTable.querySelector('thead tr, tr:first-child:has(th), tr:first-child:has(td.font-bold)');
        if (headerRow) {
            const ths = Array.from(headerRow.querySelectorAll('th, td')).map(t => (t.innerText || '').trim());
            const filteredThs = ths.filter(t => t && !/^[A-H][\.\)]?$/i.test(t) && !/^\(?\d+%\)?$/.test(t));
            if (filteredThs.length > 1) {
                tableHeaders = filteredThs;
            }
        }
    }

    const linhas = parentTable
        ? Array.from(parentTable.querySelectorAll('tbody tr, tr'))
        : Array.from(document.querySelectorAll('.choices-container tr, .answer-choices tr, tr[class*="flex items-start"], .choice-row, [class*="alternative"]'));

    const validRows = linhas.filter(tr => {
        if (isInsideExtensionUi(tr) || tr.closest('.table-default-style')) return false;
        const txt = (tr.innerText || '').trim();
        return /^[A-H][\.\)]|^\s*[A-H]\s*[\.\)]/m.test(txt) || tr.querySelector('[role="radio"], input[type="radio"], .lucide-check, .lucide-x');
    });

    if (validRows.length > 0) {
        validRows.forEach((tr, idx) => {
            // A. Detectar letra
            let letter = String.fromCharCode(65 + idx);
            const letterEl = tr.querySelector('td:first-child span, [class*="font-normal"], b, strong');
            const rowText = tr.innerText || '';
            const letterMatch = rowText.match(/^([A-H])[\.\)]/m) || (letterEl ? letterEl.innerText.match(/([A-H])[\.\)]?/i) : null);
            if (letterMatch && letterMatch[1]) {
                letter = letterMatch[1].toUpperCase();
            }
            if (seenLetters.has(letter)) return;

            // A.2 Detectar porcentagem de acerto da alternativa se exibida ex: "(64%)" ou "64%"
            let correctPercentage = undefined;
            const pctMatch = rowText.match(/\(?(\d{1,3})%\)?/);
            if (pctMatch && pctMatch[1]) {
                correctPercentage = parseInt(pctMatch[1], 10);
            }

            // B. Detectar texto e colunas da alternativa
            let text = '';
            
            const allTds = Array.from(tr.querySelectorAll('td, [class*="w-full"]'));
            const contentCells = [];
            allTds.forEach((cell, cellIdx) => {
                const cellTxt = (cell.innerText || '').trim();
                const isRadioOrLetter = cell.querySelector('[role="radio"], input[type="radio"]') || (/^[A-H][\.\)]?$/i.test(cellTxt) && cellIdx === 0);
                const isPercentage = /^\(?\d+%\)?$/.test(cellTxt);
                if (!isRadioOrLetter && !isPercentage && cellTxt.length > 0) {
                    contentCells.push(cell);
                }
            });

            // Se tem imagens na alternativa
            const imgEl = tr.querySelector('img');
            let imgHtml = '';
            if (imgEl && imgEl.src) {
                try {
                    const absSrc = new URL(imgEl.getAttribute('src') || imgEl.src, window.location.href).href;
                    imgHtml = `<img src="${absSrc}" alt="Alternative image" class="max-h-48 max-w-full rounded-lg my-1 inline-block" />`;
                } catch(e) {}
            }

            if (contentCells.length > 1 && tableHeaders.length === contentCells.length) {
                const parts = contentCells.map((c, i) => {
                    const h = tableHeaders[i] || `Col ${i+1}`;
                    const val = (c.innerText || '').trim();
                    return `${h}: ${val}`;
                });
                text = parts.join('  |  ');
            } else if (contentCells.length > 1) {
                const parts = contentCells.map(c => (c.innerText || '').trim());
                text = parts.join('  |  ');
            } else if (contentCells.length === 1) {
                const clone = contentCells[0].cloneNode(true);
                clone.querySelectorAll('span').forEach(s => {
                    if (/^\s*\(\d+%\)\s*$/.test(s.innerText || '')) s.remove();
                });
                text = (clone.innerText || clone.textContent || '').replace(/\s*\(\d+%\)\s*$/, '').trim();
            }

            if (imgHtml) {
                text = text ? `${text}\n${imgHtml}` : imgHtml;
            }

            if (!text) {
                text = rowText
                    .replace(/^[A-H][\.\)]\s*/im, '')
                    .replace(/\(\d+%\)/g, '')
                    .replace(/\n+/g, ' ')
                    .trim();
            }

            // C. Detectar se foi selecionada pelo usuário
            const isSelected = Boolean(
                tr.querySelector(
                    '[role="radio"][aria-checked="true"], input[type="radio"]:checked, div.bg-red-600, [class*="bg-red"], svg.lucide-x, svg[class*="text-red"], path[d*="M18 6 6 18"], [class*="bg-[#004976]"]'
                )
            );

            // D. Detectar se é a alternativa correta
            let isCorrect = false;

            if (explicitCorrectFromBanner && letter === explicitCorrectFromBanner) {
                isCorrect = true;
            }

            if (!isCorrect) {
                const checkSvg = tr.querySelector('svg.lucide-check, svg[class*="text-green"], svg[class*="fill-green"], svg[class*="text-emerald"], path[d*="M20 6 9 17l-5-5"], path[d*="M10.97 4.97"]');
                if (checkSvg) isCorrect = true;
            }

            if (!isCorrect) {
                const hasGreenClass = Array.from(tr.querySelectorAll('*')).some(el => {
                    const cls = (el.className || '').toString();
                    return cls.includes('text-green') || cls.includes('bg-green') || cls.includes('text-emerald') || cls.includes('bg-emerald');
                });
                if (hasGreenClass && (tr.querySelector('.lucide-check') || tr.innerHTML.includes('M20 6 9 17l-5-5') || tr.innerHTML.includes('M10.97 4.97'))) {
                    isCorrect = true;
                }
            }

            if (!isCorrect && isQuestionMarkedCorrectOnPage && !isQuestionMarkedIncorrectOnPage && isSelected) {
                isCorrect = true;
            }

            if (!isCorrect && (rowText.includes('✓') || rowText.includes('✔'))) {
                isCorrect = true;
            }

            if (text && text.length > 0) {
                seenLetters.add(letter);
                list.push({
                    id: `alt-${list.length + 1}`,
                    answerid: letter.charCodeAt(0) - 64,
                    letter,
                    text,
                    isCorrect,
                    isSelected,
                    correctPercentage,
                    percentage: correctPercentage !== undefined ? `${correctPercentage}%` : undefined
                });
            }
        });
    }

    // Fallback: Se não encontrou linhas na tabela, busca por parágrafos/divs com "A. ", "B. "
    if (list.length === 0) {
        const elementsWithChoices = Array.from(document.querySelectorAll('div, p, li'));
        const matched = [];
        elementsWithChoices.forEach(el => {
            if (isInsideExtensionUi(el)) return;
            if (el.children.length <= 1) {
                const txt = (el.innerText || '').trim();
                const m = txt.match(/^([A-H])[\.\)]\s+(.*)$/);
                if (m && txt.length < 350) {
                    const pctM = m[2].match(/\(?(\d{1,3})%\)?/);
                    const pctVal = pctM ? parseInt(pctM[1], 10) : undefined;
                    const cleanText = m[2].replace(/\s*\(\d+%\)\s*$/, '').trim();
                    const letter = m[1].toUpperCase();
                    let isCorr = false;
                    if (explicitCorrectFromBanner && letter === explicitCorrectFromBanner) {
                        isCorr = true;
                    } else if (el.querySelector('svg[class*="green"], .lucide-check') !== null || el.classList.contains('correct')) {
                        isCorr = true;
                    }
                    if (!matched.some(c => c.letter === letter)) {
                        matched.push({
                            id: `alt-${matched.length + 1}`,
                            answerid: matched.length + 1,
                            letter,
                            text: cleanText,
                            isCorrect: isCorr,
                            isSelected: false,
                            correctPercentage: pctVal,
                            percentage: pctVal !== undefined ? `${pctVal}%` : undefined
                        });
                    }
                }
            }
        });
        if (matched.length > 0) return matched;
    }

    // Se nenhuma foi marcada como correta ainda, analisa a explicação
    if (list.length > 0 && !list.some(a => a.isCorrect)) {
        const bodyText = document.body ? document.body.innerText : '';
        const explicitMatch = bodyText.match(/(?:The\s+correct\s+(?:answer|choice|option)\s+is|correct\s+answer\s*[:\s]+)\s*\(?([A-H])\)?/i);
        if (explicitMatch && explicitMatch[1]) {
            const corr = explicitMatch[1].toUpperCase();
            const target = list.find(a => a.letter === corr);
            if (target) target.isCorrect = true;
        } else {
            const incorrectChoicesSet = new Set();
            const choiceRegex = /\((?:Choices?|Options?)\s+([A-H](?:\s*(?:and|or|,)\s*[A-H])*)\)/gi;
            let match;
            while ((match = choiceRegex.exec(bodyText)) !== null) {
                const lettersFound = match[1].match(/[A-H]/gi);
                if (lettersFound) {
                    lettersFound.forEach(l => incorrectChoicesSet.add(l.toUpperCase()));
                }
            }
            if (incorrectChoicesSet.size > 0 && incorrectChoicesSet.size < list.length) {
                const remaining = list.filter(a => !incorrectChoicesSet.has(a.letter));
                if (remaining.length === 1) {
                    remaining[0].isCorrect = true;
                }
            }
        }
    }

    return list;
}

function extrairAlternativasParaFila() {
    const detailed = extrairAlternativasDetalhadas();
    if (detailed.length > 0) {
        return [
            { text: "Options:", node: null },
            ...detailed.map(d => ({ text: `${d.letter}. ${d.text}`, node: null }))
        ];
    }

    return [{ text: "Options not found.", node: null }];
}

// Localiza estritamente o cabeçalho do Educational Objective ou Bottom Line
function encontrarCabecalhoObjetivo() {
    // 1. Procura elementos dedicados com classes específicas de objetivo / bottom line
    const dedicatedEl = document.querySelector('[class*="bottom-line" i], [class*="bottom_line" i], [class*="bottomline" i], [class*="educational-objective" i], [class*="educational_objective" i], [data-testid*="bottom-line" i], [data-testid*="educational-objective" i]');
    if (dedicatedEl) {
        const h = dedicatedEl.querySelector('h1, h2, h3, h4, h5, h6, strong, b, [class*="header"], [class*="title"]') || dedicatedEl;
        return h;
    }

    // 2. Busca por cabeçalhos e tags de ênfase
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, strong, b, [class*="header"], [class*="title"], [class*="subtitle"], [class*="heading"], dt, th, label, div, span, p'));
    const directHeading = headings.find(h => {
        const txt = (h.textContent || '').trim();
        return /(?:Educational\s*objective|Bottom\s*[-_]?\s*line|The\s*bottom\s*[-_]?\s*line|Key\s*points?|Key\s*takeaways?|Take\s*[-_]?\s*home(?:\s*message)?|High\s*[-_]?\s*yield|Objetivo\s*educacional|Ponto\s*[-_]?\s*chave)/i.test(txt) && txt.length < 90;
    });
    if (directHeading) return directHeading;

    // 3. Varredura global de elementos compactos
    const all = Array.from(document.querySelectorAll('*'));
    return all.find(el => {
        const txt = (el.textContent || '').trim();
        return /(?:Educational\s*objective|Bottom\s*[-_]?\s*line|The\s*bottom\s*[-_]?\s*line|Key\s*points?|Key\s*takeaways?|Take\s*[-_]?\s*home(?:\s*message)?|High\s*[-_]?\s*yield|Objetivo\s*educacional|Ponto\s*[-_]?\s*chave)/i.test(txt) && txt.length < 70 && el.children.length <= 2;
    }) || null;
}

function obterContainerExplicacao() {
    // 1. Seletores diretos por classe ou atributo do container de explicação
    const direct = document.querySelector('.explanation, [class*="explanation" i], [id*="explanation" i], [data-testid*="explanation" i]');
    if (direct) return direct;

    // 1.5 No Qbankly /test, o 2º bloco .max-w-5xl div.!text-ink (após a tabela de alternativas) é o container exato da explicação
    const choicesAnchor = document.querySelector(
        '.choices-container, .answer-choices, table.choices, table:has([role="radio"]), table:has(input[type="radio"])'
    );
    const inkBlocks = Array.from(document.querySelectorAll('.max-w-5xl div.\\!text-ink'));
    if (choicesAnchor && inkBlocks.length > 0) {
        const postChoicesBlock = inkBlocks.find(
            (b) => !b.contains(choicesAnchor) && Boolean(choicesAnchor.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
        if (postChoicesBlock) return postChoicesBlock;
    }

    // 2. Tab ou texto "Explanation"
    const expTab = Array.from(document.querySelectorAll('span, li, button, h2, h3, h4, div')).find(el => 
        /^\s*Explanation\s*$/i.test((el.textContent || '').trim())
    );
    if (expTab) {
        const section = expTab.closest('div.mt-8, div[class*="mt-"], div[class*="pt-"], main, article, section') || expTab.parentElement;
        if (section) return section;
    }

    // 3. Fallback antes do Educational objective / Bottom line
    const objHeader = encontrarCabecalhoObjetivo();
    if (objHeader && objHeader.parentElement) {
        return objHeader.parentElement.closest('div.mt-8, div[class*="pt-5"], main, article, section') || objHeader.parentElement;
    }

    return document.body;
}

function extrairExplicacaoParaFila() {
    const objHeader = encontrarCabecalhoObjetivo();
    const expContainer = obterContainerExplicacao();
    const choicesAnchor = document.querySelector(
        '.choices-container, .answer-choices, table.choices, table:has([role="radio"]), table:has(input[type="radio"])'
    );
    const itens = [];
    const processedNodes = new Set();

    // Procura elementos de bloco e imagens dentro do container em ordem natural do DOM
    const allElements = Array.from(expContainer.querySelectorAll('p, table, figure, img, ul, ol, div:has(> img), div:has(> button > img), div:has(> figure), h1, h2, h3, h4, h5, h6, blockquote'));

    for (let el of allElements) {
        if (processedNodes.has(el)) continue;

        // Se o expContainer caiu em fallback amplo (main/body), ignora tudo que vier ANTES ou DENTRO da tabela de alternativas!
        if (choicesAnchor) {
            if (
                choicesAnchor === el ||
                choicesAnchor.contains(el) ||
                el.contains(choicesAnchor) ||
                Boolean(el.compareDocumentPosition(choicesAnchor) & Node.DOCUMENT_POSITION_FOLLOWING)
            ) {
                continue;
            }
        }

        // Se o elemento está dentro de uma tabela já processada
        if (el.closest('table') && el.tagName !== 'TABLE') continue;

        // Se o elemento é/está após o Educational Objective ou Bottom Line
        if (objHeader) {
            if (objHeader === el || objHeader.contains(el)) break;
            if (objHeader.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) break;
        }

        // Ignora botões de toolbar, marcações, e rodapés de metadados
        if (el.closest('[class*="border-y"]') || /(?:Subject|System|Q\s*ID)\s*:/i.test(el.innerText || '')) {
            continue;
        }

        // Se for tabela
        if (el.tagName === 'TABLE') {
            const tableHtml = limparEFormatarTabelaHtml(el);
            if (tableHtml) {
                itens.push({ text: tableHtml, node: el });
                processedNodes.add(el);
                el.querySelectorAll('*').forEach(c => processedNodes.add(c));
            }
            continue;
        }

        // Se tiver imagem (seja tag <img> direta ou contida no elemento)
        const hasImg = el.tagName === 'IMG' || Boolean(el.querySelector('img'));
        if (hasImg) {
            const formatted = limparEFormatarConteudoHtml(el);
            if (formatted && formatted.length > 0) {
                itens.push({ text: formatted, node: el });
                processedNodes.add(el);
                el.querySelectorAll('*').forEach(c => processedNodes.add(c));
                continue;
            }
        }

        // Se for parágrafo ou bloco de texto
        const rawText = (el.innerText || '').trim();
        if (rawText.length > 3 && !/(?:Clear highlights|Mark Question|Educational\s*Objective|Bottom\s*[-_]?\s*line|The\s*bottom\s*[-_]?\s*line|Key\s*point)/i.test(rawText)) {
            // Evita adicionar nó filho se o pai já foi adicionado
            const isChildOfProcessed = Array.from(processedNodes).some(p => p.contains(el));
            if (!isChildOfProcessed) {
                const formatted = limparEFormatarConteudoHtml(el);
                if (formatted) {
                    itens.push({ text: formatted, node: el });
                    processedNodes.add(el);
                    el.querySelectorAll('*').forEach(c => processedNodes.add(c));
                }
            }
        }
    }

    // Fallback: Se não encontrou blocos individuais, formata o container inteiro
    if (itens.length === 0 && expContainer && expContainer !== document.body) {
        const fullFormatted = limparEFormatarConteudoHtml(expContainer);
        if (fullFormatted && fullFormatted.length > 20) {
            itens.push({ text: fullFormatted, node: expContainer });
        }
    }

    return itens.length > 0 ? itens : [{ text: "Explanation not found.", node: null }];
}

function extrairObjetivoParaFila() {
    const objHeader = encontrarCabecalhoObjetivo();
    
    // Se não encontrou cabeçalho visual no DOM, tenta fallback via regex no texto da página ou da explicação
    if (!objHeader) {
        const expContainer = obterContainerExplicacao();
        const textToSearch = (expContainer ? expContainer.innerText : '') || (document.body ? document.body.innerText : '');
        const matchObj = textToSearch.match(/(?:Bottom\s*[-_]?\s*line|The\s*bottom\s*[-_]?\s*line|Educational\s*Objective|Key\s*Points?|Take\s*[-_]?\s*home(?:\s*message)?)\s*[:\-\n\r]+([\s\S]+?)(?=(?:Subject|System|Q\s*ID|Choice\s+[A-H]:|$))/i);
        if (matchObj && matchObj[1] && matchObj[1].trim().length > 5) {
            return [{ text: matchObj[1].trim(), node: null }];
        }
        return [{ text: "Educational objective not found.", node: null }];
    }

    const itens = [];
    let accumulatedDirectText = '';

    // 1. Percorre todos os nós irmãos seguintes do cabeçalho (incluindo TEXT_NODE e ELEMENT_NODE)
    let nextNode = objHeader.nextSibling;
    while (nextNode) {
        if (nextNode.nodeType === Node.ELEMENT_NODE) {
            const el = nextNode;
            // Se atingiu o rodapé de metadados (Subject, System, Q ID, border-y) ou outro cabeçalho principal
            if (el.closest('[class*="border-y"]') || /(?:Subject|System|Q\s*ID)\s*:/i.test(el.innerText || '') || /^(?:H1|H2|H3|H4|H5|H6)$/i.test(el.tagName)) {
                break;
            }
            const hasImg = el.tagName === 'IMG' || Boolean(el.querySelector('img'));
            const txt = (el.innerText || el.textContent || '').trim();
            if (txt.length > 3 || hasImg) {
                const formatted = limparEFormatarConteudoHtml(el);
                itens.push({ text: formatted || txt, node: el });
            }
        } else if (nextNode.nodeType === Node.TEXT_NODE) {
            const txt = (nextNode.textContent || '').trim();
            if (txt.length > 0) {
                accumulatedDirectText += (accumulatedDirectText ? ' ' : '') + txt;
            }
        }
        nextNode = nextNode.nextSibling;
    }

    if (accumulatedDirectText && accumulatedDirectText.length > 3) {
        itens.unshift({ text: accumulatedDirectText, node: objHeader.parentElement });
    }

    // 2. Se o cabeçalho estava dentro de um parágrafo/container que contém o texto logo após o título
    if (itens.length === 0 && objHeader.parentElement) {
        const parentText = (objHeader.parentElement.textContent || '').trim();
        const headerText = (objHeader.textContent || '').trim();
        const headerIdx = parentText.indexOf(headerText);
        if (headerIdx !== -1) {
            let afterHeaderText = parentText.substring(headerIdx + headerText.length).replace(/^[:\-\s]+/, '').trim();
            // Remove rodapés de metadados se vazados no mesmo texto
            const metaIdx = afterHeaderText.search(/(?:Subject|System|Q\s*ID)\s*:/i);
            if (metaIdx !== -1) {
                afterHeaderText = afterHeaderText.substring(0, metaIdx).trim();
            }
            if (afterHeaderText.length > 3) {
                itens.push({ text: afterHeaderText, node: objHeader.parentElement });
            }
        }
    }

    // 3. Se o cabeçalho estava num wrapper separado (ex: <div><h4>Bottom Line</h4></div> <div><p>...</p></div>)
    if (itens.length === 0 && objHeader.parentElement && objHeader.parentElement.nextElementSibling) {
        let parentSibling = objHeader.parentElement.nextElementSibling;
        while (parentSibling) {
            if (parentSibling.closest('[class*="border-y"]') || /(?:Subject|System|Q\s*ID)\s*:/i.test(parentSibling.innerText || '')) break;
            const hasImg = parentSibling.tagName === 'IMG' || Boolean(parentSibling.querySelector('img'));
            const txt = (parentSibling.innerText || '').trim();
            if (txt.length > 3 || hasImg) {
                const formatted = limparEFormatarConteudoHtml(parentSibling);
                itens.push({ text: formatted || txt, node: parentSibling });
            }
            parentSibling = parentSibling.nextElementSibling;
        }
    }

    // 4. Fallback adicional se estiver em container de parágrafos
    if (itens.length === 0) {
        const expContainer = obterContainerExplicacao();
        const allP = Array.from(expContainer.querySelectorAll('p, figure, div:has(> img)'));
        for (let p of allP) {
            if (objHeader === p || objHeader.contains(p)) continue;
            if (objHeader.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) {
                if (p.closest('[class*="border-y"]') || /(?:Subject|System|Q\s*ID)/i.test(p.innerText || '')) break;
                const hasImg = p.tagName === 'IMG' || Boolean(p.querySelector('img'));
                const txt = (p.innerText || '').trim();
                if (txt.length > 3 || hasImg) {
                    const formatted = limparEFormatarConteudoHtml(p);
                    itens.push({ text: formatted || txt, node: p });
                }
            }
        }
    }

    // 5. Fallback final via Regex no texto
    if (itens.length === 0) {
        const bodyText = document.body ? document.body.innerText : '';
        const matchObj = bodyText.match(/(?:Bottom\s*[-_]?\s*line|The\s*bottom\s*[-_]?\s*line|Educational\s*Objective|Key\s*Points?|Take\s*[-_]?\s*home(?:\s*message)?)\s*[:\-\n\r]+([\s\S]+?)(?=(?:Subject|System|Q\s*ID|Choice\s+[A-H]:|$))/i);
        if (matchObj && matchObj[1] && matchObj[1].trim().length > 5) {
            itens.push({ text: matchObj[1].trim(), node: null });
        }
    }

    return itens.length > 0 ? itens : [{ text: "Educational objective not found.", node: null }];
}

// =========================================================================
// MOTOR DE TTS BILÍNGUE (INGLÊS ORIGINAL EN-US + TRADUÇÃO PORTUGUÊS PT-BR)
// =========================================================================
let ttsIdiomaAtual = 'en'; // 'en' | 'pt'
let ttsSecaoAtual = 'all';
const cacheTraducoesPtPorQid = new Map();

function definirIdiomaTts(lang) {
    ttsIdiomaAtual = lang === 'pt' ? 'pt' : 'en';
    const btnEn = document.getElementById('btn-tts-lang-en');
    const btnPt = document.getElementById('btn-tts-lang-pt');
    if (btnEn && btnPt) {
        if (ttsIdiomaAtual === 'pt') {
            btnPt.style.background = '#059669';
            btnPt.style.borderColor = '#10b981';
            btnPt.style.color = '#fff';
            btnEn.style.background = '#0f172a';
            btnEn.style.borderColor = '#475569';
            btnEn.style.color = '#cbd5e1';
        } else {
            btnEn.style.background = '#2563eb';
            btnEn.style.borderColor = '#3b82f6';
            btnEn.style.color = '#fff';
            btnPt.style.background = '#0f172a';
            btnPt.style.borderColor = '#475569';
            btnPt.style.color = '#cbd5e1';
        }
    }
    mostrarFeedbackDrawer(
        ttsIdiomaAtual === 'pt'
            ? '🇧🇷 TTS configurado para Tradução em Português (PT-BR)!'
            : '🇺🇸 TTS configurado para Inglês Original (EN-US)!'
    );
}

async function traduzirTextoParaPortugues(textoOriginal, cacheKey = '') {
    if (!textoOriginal || typeof textoOriginal !== 'string') return '';
    const limpo = textoOriginal.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!limpo) return '';

    if (cacheKey && cacheTraducoesPtPorQid.has(cacheKey)) {
        return cacheTraducoesPtPorQid.get(cacheKey);
    }

    // 1. Tenta via Background Service Worker (imune a CSP da página)
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        try {
            const resp = await new Promise((resolve) => {
                chrome.runtime.sendMessage(
                    { type: 'REMOTE_TRANSLATE_TEXT', text: limpo },
                    (r) => resolve(r)
                );
            });
            if (resp && resp.success && resp.translatedText) {
                if (cacheKey) cacheTraducoesPtPorQid.set(cacheKey, resp.translatedText);
                return resp.translatedText;
            }
        } catch (e) {}
    }

    // 2. Fallback direto via Google Translate GTX
    try {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(
            limpo.slice(0, 1800)
        )}`;
        const res = await fetch(url);
        if (res.ok) {
            const json = await res.json();
            if (Array.isArray(json) && Array.isArray(json[0])) {
                const traduzido = json[0].map((seg) => (seg && seg[0] ? seg[0] : '')).join('');
                if (cacheKey) cacheTraducoesPtPorQid.set(cacheKey, traduzido);
                return traduzido;
            }
        }
    } catch (e) {}

    return limpo;
}

async function lerSecaoBilingue(secao = 'all', idioma = ttsIdiomaAtual, customRate = null) {
    ttsSecaoAtual = secao;
    let rawItens = [];
    if (secao === 'stem') rawItens = extrairEnunciadoParaFila();
    else if (secao === 'choices') rawItens = extrairAlternativasParaFila();
    else if (secao === 'explanation') rawItens = extrairExplicacaoParaFila();
    else if (secao === 'objective') rawItens = extrairObjetivoParaFila();
    else rawItens = [...extrairEnunciadoParaFila(), ...extrairAlternativasParaFila()];

    if (!rawItens || rawItens.length === 0) return;

    if (idioma !== 'pt') {
        const enItens = rawItens.map((it) => ({
            ...it,
            lang: 'en',
            rate: customRate || parseFloat(configAtual.velocidadeVoz) || 1.1
        }));
        iniciarFila(enItens);
        return;
    }

    // Modo Traduzido PT-BR
    const qId = extrairIdQuestaoAtual() || 'Q';
    mostrarToastFlutuante('🇧🇷 <b>Traduzindo para Português...</b> Iniciando leitura neural PT-BR.', 'info');

    const ptItens = [];
    for (let i = 0; i < rawItens.length; i++) {
        const item = rawItens[i];
        const rawTxt = (item.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!rawTxt) continue;
        const key = `${qId}:${secao}:${i}:${rawTxt.slice(0, 40)}`;
        const translated = await traduzirTextoParaPortugues(rawTxt, key);
        ptItens.push({
            text: translated || rawTxt,
            node: item.node || null,
            lang: 'pt',
            isTranslatedPt: true,
            rate: customRate || parseFloat(configAtual.velocidadeVoz) || 1.15
        });
    }

    if (ptItens.length > 0) {
        iniciarFila(ptItens);
    }
}

function lerEnunciado() { lerSecaoBilingue('stem', ttsIdiomaAtual); }
function lerAlternativas() { lerSecaoBilingue('choices', ttsIdiomaAtual); }
function lerQuestaoCompleta() { lerSecaoBilingue('all', ttsIdiomaAtual); }

// --- Automação Completa do Q-Bank (Local & Controle Remoto Mobile) ---
let struckChoicesByQid = new Map();

function obterStruckChoicesAtual() {
    const qId = extrairIdQuestaoAtual() || 'Q';
    return struckChoicesByQid.get(qId) || [];
}

function processarSubmit() {
    const botoes = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]'));
    const btnSubmit = botoes.find(b => /^(?:Submit|Confirm|Confirmar|Responder|Check\s*Answer|Submit\s*Answer)$/i.test((b.textContent || b.getAttribute('value') || '').trim()));
    if (btnSubmit && !btnSubmit.disabled) {
        const currentText = extrairEnunciadoParaFila().map(i => i.text).join(" ");
        btnSubmit.click();
        
        // Notifica o Pacer
        notificarPacer(false, true, false);

        // Dispara captura enriquecida da questão após responder (Modo Tutored)
        agendarCapturaAposSubmit();
        setTimeout(() => sincronizarEstadoComControleRemoto(true), 250);

        let tentativas = 0;
        const checkInterval = setInterval(() => {
            tentativas++;
            const alertDiv = document.querySelector('div[role="alert"], [class*="border-l-red"], [class*="border-l-green"], .result-banner');
            if (alertDiv) {
                clearInterval(checkInterval);
                agendarCapturaAposSubmit();
                setTimeout(() => sincronizarEstadoComControleRemoto(true), 150);
                const resultText = alertDiv.innerText.toLowerCase();
                if (resultText.includes('correct') && !resultText.includes('incorrect')) falarFeedback("Você acertou a questão.");
                else if (resultText.includes('incorrect')) falarFeedback("Você errou a questão.");
                else falarFeedback("Resposta enviada.");
                return;
            }
            const newText = extrairEnunciadoParaFila().map(i => i.text).join(" ");
            if (newText !== currentText && newText !== "Question text not found.") {
                clearInterval(checkInterval); playBeep(true);
                agendarCapturaAposSubmit();
                setTimeout(() => sincronizarEstadoComControleRemoto(true), 150);
                if (configAtual.autoRead) setTimeout(() => lerQuestaoCompleta(), 1500);
                return;
            }
            if (tentativas > 25) {
                clearInterval(checkInterval);
                agendarCapturaAposSubmit();
                sincronizarEstadoComControleRemoto(true);
            }
        }, 200);
    } else {
        falarFeedback("Selecione uma alternativa antes de enviar.");
    }
}

function selecionarAlternativa(letraDesejada, silent = false) {
    if (!letraDesejada) return false;
    const targetLetter = String(letraDesejada).trim().toUpperCase();
    const targetIdx = targetLetter.charCodeAt(0) - 65;

    const linhasAlternativas = Array.from(
        document.querySelectorAll('table tbody tr, table.choices tr, tr.cursor-pointer, .choice-row, [class*="alternative"], [role="radio"]')
    );

    const validRows = linhasAlternativas.filter(tr => {
        const txt = (tr.innerText || '').trim();
        return /^[A-H][\.\)]|^\s*[A-H]\s*[\.\)]/m.test(txt) || tr.querySelector('[role="radio"], input[type="radio"]');
    });

    let encontrou = false;

    for (let i = 0; i < validRows.length; i++) {
        const linha = validRows[i];
        const rowTxt = (linha.innerText || '').trim();
        const spanLetra = linha.querySelector('td:first-child span, span.font-normal, [class*="letter"], b, strong');
        const letraDetectadaMatch =
            rowTxt.match(/^\s*([A-H])[\.\)]/m) ||
            (spanLetra ? (spanLetra.innerText || '').match(/^\s*([A-H])[\.\)]?/i) : null);
        const letraLinha = letraDetectadaMatch && letraDetectadaMatch[1]
            ? letraDetectadaMatch[1].toUpperCase()
            : String.fromCharCode(65 + i);

        if (letraLinha === targetLetter || (i === targetIdx && !letraDetectadaMatch)) {
            const radio = linha.querySelector('[role="radio"], input[type="radio"], td:first-child');
            if (radio && radio !== linha) {
                try { radio.click(); } catch (e) {}
            }
            try { linha.click(); } catch (e) {}
            playBeep(true);
            encontrou = true;
            break;
        }
    }

    if (!encontrou && !silent) {
        falarFeedback(`Alternativa ${targetLetter} não encontrada.`);
    }
    setTimeout(() => sincronizarEstadoComControleRemoto(true), 120);
    return encontrou;
}

function riscarAlternativa(letraDesejada) {
    if (!letraDesejada) return false;
    const targetLetter = String(letraDesejada).trim().toUpperCase();
    const qId = extrairIdQuestaoAtual() || 'Q';
    const currentStruck = new Set(struckChoicesByQid.get(qId) || []);

    if (currentStruck.has(targetLetter)) {
        currentStruck.delete(targetLetter);
    } else {
        currentStruck.add(targetLetter);
    }
    struckChoicesByQid.set(qId, Array.from(currentStruck));

    // Aplica efeito visual de riscado / strike-through na página do Q-Bank
    const linhas = Array.from(document.querySelectorAll('table tbody tr, table.choices tr, tr.cursor-pointer, .choice-row'));
    const validRows = linhas.filter(tr => {
        const txt = (tr.innerText || '').trim();
        return /^[A-H][\.\)]|^\s*[A-H]\s*[\.\)]/m.test(txt) || tr.querySelector('[role="radio"], input[type="radio"]');
    });

    validRows.forEach((tr, idx) => {
        const rowTxt = (tr.innerText || '').trim();
        const m = rowTxt.match(/^\s*([A-H])[\.\)]/m);
        const letter = m && m[1] ? m[1].toUpperCase() : String.fromCharCode(65 + idx);
        if (letter === targetLetter) {
            const isNowStruck = currentStruck.has(targetLetter);
            tr.style.textDecoration = isNowStruck ? 'line-through' : '';
            tr.style.opacity = isNowStruck ? '0.45' : '1';
        }
    });

    setTimeout(() => sincronizarEstadoComControleRemoto(true), 80);
    return true;
}

function acionarBotao(acao) {
    const allBtns = Array.from(document.querySelectorAll('button, a, [role="button"]'));
    if (acao === 'next') { 
        const b =
            document.querySelector('button[title="Next"], button[title*="Next" i], button[aria-label*="Next" i]') ||
            allBtns.find(el => /^(?:Next|Próxima|Seguinte)\b/i.test((el.innerText || el.getAttribute('title') || '').trim()));
        if (b) b.click(); 
        notificarPacer(true, false, false);
        agendarImportacaoRapida();
    }
    else if (acao === 'previous') { 
        const b =
            document.querySelector('button[title="Previous"], button[title*="Prev" i], button[aria-label*="Prev" i]') ||
            allBtns.find(el => /^(?:Previous|Prev|Anterior)\b/i.test((el.innerText || el.getAttribute('title') || '').trim()));
        if (b) b.click(); 
        notificarPacer(false, false, true);
        agendarImportacaoRapida();
    }
    setTimeout(() => sincronizarEstadoComControleRemoto(true), 300);
}

function pularParaQuestaoNumero(targetNum) {
    const num = parseInt(targetNum, 10);
    if (!num || num < 1) return false;
    const navItems = Array.from(
        document.querySelectorAll('[data-question-index], [data-q-index], .q-item, .question-number, button[class*="question-nav"], [class*="item-number"], aside button, nav button, ul li button')
    );
    const matchBtn = navItems.find(el => {
        const t = (el.innerText || el.textContent || '').trim();
        return t === String(num) || t === `Q${num}`;
    });
    if (matchBtn) {
        matchBtn.click();
        currentQNumberExt = num;
        notificarPacer(false, false, false, num);
        agendarImportacaoRapida();
        setTimeout(() => sincronizarEstadoComControleRemoto(true), 300);
        return true;
    }
    return false;
}

function alternarFavoritoQuestao() {
    const allBtns = Array.from(document.querySelectorAll('button, [role="button"]'));
    const favBtn = allBtns.find(b => {
        const combined = `${b.getAttribute('title') || ''} ${b.getAttribute('aria-label') || ''} ${b.innerText || ''}`.toLowerCase();
        return combined.includes('flag') || combined.includes('mark') || combined.includes('favorite') || combined.includes('bookmark') || combined.includes('favorit');
    });
    if (favBtn) {
        favBtn.click();
        mostrarToastFlutuante('⭐ Marcação / Favorito da questão alternado!', 'sucesso');
        setTimeout(() => sincronizarEstadoComControleRemoto(true), 200);
        return true;
    }
    return false;
}

// =========================================================================
// MODAL DE PAREAMENTO QR CODE NA TELA DO Q-BANK & SINCRONIZAÇÃO EM TEMPO REAL
// =========================================================================
let activeRemoteRoomId = null;
let lastRemoteBroadcastHash = '';

function abrirModalQrCodeRemoto() {
    let modal = document.getElementById('qbankly-remote-qr-modal');
    if (modal) {
        modal.style.display = 'flex';
        atualizarDadosModalQrCode(false);
        return;
    }

    modal = document.createElement('div');
    modal.id = 'qbankly-remote-qr-modal';
    modal.style.cssText = `
        position: fixed !important;
        inset: 0 !important;
        background: rgba(15, 23, 42, 0.82) !important;
        backdrop-filter: blur(6px) !important;
        z-index: 2147483647 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        padding: 16px !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    `;

    modal.innerHTML = `
        <div style="background: #0f172a; border: 1px solid #334155; border-radius: 20px; width: 100%; max-width: 410px; padding: 22px; color: #f8fafc; box-shadow: 0 25px 60px rgba(0,0,0,0.65); text-align: center; position: relative;">
            <button id="qbankly-qr-modal-close" style="position: absolute; top: 14px; right: 16px; background: rgba(255,255,255,0.08); border: none; color: #94a3b8; width: 30px; height: 30px; border-radius: 50%; cursor: pointer; font-size: 16px;">✕</button>
            
            <div style="display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px; background: rgba(16,185,129,0.15); border: 1px solid rgba(16,185,129,0.35); color: #6ee7b7; font-size: 11px; font-weight: 800; margin-bottom: 10px;">
                <span>📱 CONTROLE REMOTO Q-BANK 100%</span>
            </div>

            <h3 style="margin: 0 0 6px 0; font-size: 18px; font-weight: 900; color: #fff;">Escaneie com a Câmera do Celular</h3>
            <p style="margin: 0 0 16px 0; font-size: 12px; color: #94a3b8; line-height: 1.4;">
                Leia a questão na tela do celular, marque alternativas, envie respostas, avance/volte e ouça o <b>TTS em Inglês ou Traduzido para Português</b> à distância!
            </p>

            <div style="background: #ffffff; padding: 14px; border-radius: 16px; display: inline-block; margin-bottom: 14px; box-shadow: 0 8px 25px rgba(0,0,0,0.4);">
                <img id="qbankly-qr-image" src="" alt="QR Code Controle Remoto" style="width: 210px; height: 210px; display: block;" />
            </div>

            <div style="background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 10px 14px; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between;">
                <div style="text-align: left;">
                    <div style="font-size: 10px; color: #94a3b8; font-weight: 700; text-transform: uppercase;">Código da Sala (Cloud WebSocket)</div>
                    <div id="qbankly-qr-room-code" style="font-size: 20px; font-weight: 900; font-family: monospace; color: #38bdf8; letter-spacing: 2px;">------</div>
                </div>
                <div style="display: flex; gap: 6px;">
                    <button id="qbankly-qr-copy-link" style="padding: 8px 12px; border-radius: 8px; border: 1px solid #3b82f6; background: #2563eb; color: #fff; font-size: 11px; font-weight: 800; cursor: pointer;">📋 Copiar Link</button>
                    <button id="qbankly-qr-new-code" title="Gerar novo código" style="padding: 8px 10px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #cbd5e1; font-size: 11px; font-weight: 700; cursor: pointer;">🔄</button>
                </div>
            </div>

            <div id="qbankly-qr-target-url" style="font-size: 10.5px; color: #64748b; font-family: monospace; margin-bottom: 10px; word-break: break-all;">
                https://usmle-study-tools.vercel.app/remote
            </div>

            <div id="qbankly-qr-connection-banner" style="padding: 8px 12px; border-radius: 10px; background: rgba(59,130,246,0.12); border: 1px solid rgba(59,130,246,0.3); color: #93c5fd; font-size: 11.5px; font-weight: 700;">
                📡 Sincronizando questão atual com a sala remota...
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    document.getElementById('qbankly-qr-modal-close').addEventListener('click', () => {
        modal.style.display = 'none';
    });
    modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.style.display = 'none';
    });

    document.getElementById('qbankly-qr-new-code').addEventListener('click', () => {
        atualizarDadosModalQrCode(true);
    });

    document.getElementById('qbankly-qr-copy-link').addEventListener('click', () => {
        const link = modal.getAttribute('data-remote-url') || '';
        if (link) {
            navigator.clipboard.writeText(link);
            mostrarToastFlutuante('📋 Link do Controle Remoto copiado! Envie para o seu celular.', 'sucesso');
        }
    });

    atualizarDadosModalQrCode(false);
}

function atualizarDadosModalQrCode(regenerate = false) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    chrome.runtime.sendMessage({ type: 'GET_OR_CREATE_REMOTE_ROOM', regenerate }, (resp) => {
        if (!resp || !resp.success) return;
        activeRemoteRoomId = resp.roomId;
        const remoteUrl = resp.remoteUrl;
        const modal = document.getElementById('qbankly-remote-qr-modal');
        if (modal) {
            modal.setAttribute('data-remote-url', remoteUrl);
            const codeEl = document.getElementById('qbankly-qr-room-code');
            if (codeEl) codeEl.textContent = resp.roomId;
            const urlEl = document.getElementById('qbankly-qr-target-url');
            if (urlEl) urlEl.textContent = remoteUrl;
            const imgEl = document.getElementById('qbankly-qr-image');
            if (imgEl) {
                imgEl.src = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=6&data=${encodeURIComponent(remoteUrl)}`;
            }
        }
        sincronizarEstadoComControleRemoto(true);
    });
}

function processarTranscricaoVoz(transcricaoRaw) {
    const transcricao = (transcricaoRaw || '').trim().toLowerCase();
    if (!transcricao) return;

    if (transcricao.includes('português') || transcricao.includes('traduzir') || transcricao.includes('tradução')) {
        if (transcricao.includes('explica')) lerSecaoBilingue('explanation', 'pt');
        else if (transcricao.includes('objetivo') || transcricao.includes('bottom')) lerSecaoBilingue('objective', 'pt');
        else if (transcricao.includes('alternativa') || transcricao.includes('opç')) lerSecaoBilingue('choices', 'pt');
        else if (transcricao.includes('enunciado')) lerSecaoBilingue('stem', 'pt');
        else lerSecaoBilingue('all', 'pt');
        return;
    }

    if (comandoDetectado(transcricao, configAtual.cmdLer)) lerQuestaoCompleta();
    else if (comandoDetectado(transcricao, configAtual.cmdRepEnunciado)) lerEnunciado();
    else if (comandoDetectado(transcricao, configAtual.cmdRepAlt)) lerAlternativas();
    else if (comandoDetectado(transcricao, configAtual.cmdExplicacao)) lerSecaoBilingue('explanation', ttsIdiomaAtual);
    else if (comandoDetectado(transcricao, configAtual.cmdObjetivo)) lerSecaoBilingue('objective', ttsIdiomaAtual);
    else if (comandoDetectado(transcricao, configAtual.cmdProx)) acionarBotao('next');
    else if (comandoDetectado(transcricao, configAtual.cmdAnt)) acionarBotao('previous');
    else if (comandoDetectado(transcricao, configAtual.cmdSubmit)) processarSubmit();
    else if (comandoDetectado(transcricao, configAtual.cmdParar)) pararLeitura();
    else {
        const prefixes = configAtual.cmdSel.split(',').map(c => c.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(c => c);
        if (prefixes.length > 0) {
            const regexAlternativa = new RegExp(`(?:${prefixes.join('|')}|letra)\\s+([a-h])\\b`, 'i');
            const matchAlternativa = transcricao.match(regexAlternativa);
            if (matchAlternativa) selecionarAlternativa(matchAlternativa[1]);
        }
    }
}

function executarComandoRemotoMobile(cmdObj) {
    if (!cmdObj || !cmdObj.command) return;
    const cmd = cmdObj.command;
    const payload = cmdObj.payload || {};

    switch (cmd) {
        case 'SELECT_CHOICE':
            if (payload.letter) {
                selecionarAlternativa(payload.letter, true);
                if (payload.submitImmediate) {
                    setTimeout(() => processarSubmit(), 180);
                }
            }
            break;
        case 'STRIKE_CHOICE':
            if (payload.letter) {
                riscarAlternativa(payload.letter);
            }
            break;
        case 'SUBMIT':
            processarSubmit();
            break;
        case 'NEXT':
            acionarBotao('next');
            break;
        case 'PREV':
            acionarBotao('previous');
            break;
        case 'JUMP_TO_QUESTION':
            if (payload.questionNumber) {
                pularParaQuestaoNumero(payload.questionNumber);
            }
            break;
        case 'TOGGLE_FAVORITE':
            alternarFavoritoQuestao();
            break;
        case 'TTS_PLAY': {
            const lang = payload.lang === 'pt' ? 'pt' : 'en';
            const sec = payload.section || 'all';
            const rate = payload.rate ? parseFloat(payload.rate) : null;
            definirIdiomaTts(lang);
            lerSecaoBilingue(sec, lang, rate);
            break;
        }
        case 'TTS_PAUSE':
            alternarPlayPause();
            break;
        case 'TTS_STOP':
            pararLeitura();
            break;
        case 'TTS_NEXT_PHRASE':
            navegarFrase(1);
            break;
        case 'TTS_PREV_PHRASE':
            navegarFrase(-1);
            break;
        case 'ADD_TO_QUEUE':
            adicionarQuestaoAtualNaFila(false);
            break;
        case 'CREATE_FLASHCARD':
            executarGeracaoFlashcard();
            break;
        case 'CREATE_NOTE':
            executarCriacaoNota();
            break;
        case 'REVEAL_HIDDEN':
            revelarCamposOcultos();
            setTimeout(() => sincronizarEstadoComControleRemoto(true), 300);
            break;
        case 'PACER_TOGGLE':
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get(['pacer_state'], (res) => {
                    const st = res.pacer_state || { isActive: true, isPaused: false, totalQ: 40, targetTimeSeconds: 90, currentQ: currentQNumberExt, currentQuestionTime: 0, completedQuestionsTime: [] };
                    if (!st.isActive) {
                        st.isActive = true;
                        st.isPaused = false;
                    } else {
                        st.isPaused = !st.isPaused;
                    }
                    chrome.storage.local.set({ pacer_state: st });
                });
            }
            break;
        case 'PACER_RESET_ACCUMULATED':
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get(['pacer_state'], (res) => {
                    const st = res.pacer_state;
                    if (st && st.isActive) {
                        st.completedQuestionsTime = (st.completedQuestionsTime || []).map(() => st.targetTimeSeconds || 90);
                        st.currentQuestionTime = 0;
                        chrome.storage.local.set({ pacer_state: st });
                    }
                });
            }
            break;
        case 'VOICE_COMMAND':
            if (payload.transcript) {
                processarTranscricaoVoz(payload.transcript);
            }
            break;
        case 'REQUEST_SYNC':
            sincronizarEstadoComControleRemoto(true);
            break;
        default:
            break;
    }
}

const processedRemoteCommandIds = new Set();
const remoteTabSessionId = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

function sincronizarEstadoComControleRemoto(force = false) {
    // Nunca envia estado a partir de páginas /history ou abas sem questão ativa (evita alternância entre 2 abas/telas)
    if (!isPaginaResolucaoQBank()) return;
    if (!force && document.visibilityState === 'hidden') return;
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;

    const qMeta = detectarDadosQuestaoQBank();
    const cardData = extrairDadosCompletosQuestao();
    const struckChoices = obterStruckChoicesAtual();
    const host = (window.location.hostname || '').toLowerCase();
    const siteName = host.includes('qbankly')
        ? 'Qbankly'
        : host.includes('uworld')
        ? 'UWorld'
        : host.includes('amboss')
        ? 'AMBOSS'
        : 'Q-Bank';

    const stemPlain = (cardData.questionStem || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const expPlain = (cardData.explanation || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const objPlain = (cardData.educationalObjective || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const normalizedChoices = (cardData.alternatives || []).map((alt, idx) => {
        const letter = (alt.letter || String.fromCharCode(65 + idx)).toUpperCase();
        const plainChoiceText = (alt.text || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return {
            letter,
            text: plainChoiceText || alt.text || '',
            percentage:
                alt.percentage ||
                (alt.correctPercentage !== undefined && alt.correctPercentage !== null
                    ? `${alt.correctPercentage}%`
                    : undefined),
            isSelected: Boolean(alt.isSelected || (cardData.selectedChoice && cardData.selectedChoice === letter)),
            isCorrect: Boolean(alt.isCorrect || (cardData.correctChoice && cardData.correctChoice === letter)),
            isStruck: struckChoices.includes(letter)
        };
    });

    const isAnsweredNow = Boolean(cardData.isAnswered || qMeta.phase === 'review');
    const currentQid = String(cardData.qid || qMeta.qId || `Q-${currentQNumberExt}`);

    const hasMeaningfulQuestionContent = Boolean(
        (stemPlain && stemPlain.length > 15 && !/^Questão #\d+$/i.test(stemPlain)) ||
        normalizedChoices.length > 0
    );
    if (!force && !hasMeaningfulQuestionContent) return;

    const remoteQuestionPayload = {
        updatedAt: Date.now(),
        sourceTabSessionId: remoteTabSessionId,
        siteName,
        url: window.location.href,
        sourceUrl: window.location.href,
        qid: currentQid,
        externalId: currentQid,
        questionId: cardData.questionId || currentQid,
        title: cardData.title || `Questão #${qMeta.questionIndex || currentQNumberExt || 1}`,
        questionNumber: qMeta.questionIndex || currentQNumberExt || 1,
        totalQuestions: qMeta.totalQuestions || (cardData.blockSummary && cardData.blockSummary.totalQuestions) || 40,
        phase: isAnsweredNow ? 'review' : 'answering',
        subject: cardData.subject || 'General',
        system: cardData.system || 'General',
        stemText: stemPlain,
        stemHtml: cardData.questionStem || '',
        questionStem: cardData.questionStem || '',
        stemMarkdown: cardData.stemMarkdown || '',
        choices: normalizedChoices,
        alternatives: normalizedChoices,
        explanationText: expPlain,
        explanationHtml: cardData.explanation || '',
        explanation: cardData.explanation || '',
        explanationMarkdown: cardData.explanationMarkdown || '',
        educationalObjective: objPlain || cardData.educationalObjective || '',
        questionImages: cardData.questionImages || [],
        explanationImages: [],
        isAnswered: isAnsweredNow,
        isCorrect: cardData.isCorrect !== undefined ? cardData.isCorrect : null,
        selectedChoice: cardData.selectedChoice || '',
        correctChoice: cardData.correctChoice || '',
        struckChoices: struckChoices,
        resolutionTimeSeconds: cardData.resolutionTimeSeconds || 0,
        globalCorrectPercent: cardData.globalCorrectPercent,
        notes: cardData.notes || [],
        tts: {
            isPlaying: filaDeLeitura.length > 0 && !isPaused,
            isPaused: isPaused,
            isTranslating: false,
            lang: ttsIdiomaAtual === 'pt' ? 'pt' : 'en',
            rate: parseFloat(configAtual.velocidadeVoz) || 1.1,
            currentPhraseIdx: indiceLeitura,
            totalPhrases: filaDeLeitura.length,
            currentPhraseText: (filaDeLeitura[indiceLeitura] && filaDeLeitura[indiceLeitura].text) || ''
        }
    };

    const ttsState = {
        isPlaying: filaDeLeitura.length > 0 && !isPaused,
        isPaused: isPaused,
        lang: ttsIdiomaAtual,
        section: ttsSecaoAtual,
        rate: parseFloat(configAtual.velocidadeVoz) || 1.1
    };

    chrome.runtime.sendMessage(
        {
            type: 'REMOTE_PUSH_STATE',
            roomId: activeRemoteRoomId,
            force: Boolean(force),
            tabSessionId: remoteTabSessionId,
            questionData: remoteQuestionPayload,
            ttsState: ttsState
        },
        (resp) => {
            if (chrome.runtime.lastError || !resp) return;
            if (resp.roomId) activeRemoteRoomId = resp.roomId;

            // Atualiza indicador visual de conexão mobile
            const pill = document.getElementById('drawer-remote-status-pill');
            if (pill) {
                if (resp.mobileConnected) {
                    pill.textContent = `🟢 Celular (${resp.roomId})`;
                    pill.style.background = 'rgba(16,185,129,0.22)';
                    pill.style.color = '#6ee7b7';
                } else {
                    pill.textContent = `Sala: ${resp.roomId}`;
                    pill.style.background = 'rgba(59,130,246,0.2)';
                    pill.style.color = '#93c5fd';
                }
            }

            const banner = document.getElementById('qbankly-qr-connection-banner');
            if (banner) {
                if (resp.mobileConnected) {
                    banner.style.background = 'rgba(16,185,129,0.18)';
                    banner.style.borderColor = '#10b981';
                    banner.style.color = '#6ee7b7';
                    banner.textContent = '🟢 Celular Conectado! Controle 100% ativo em tempo real.';
                } else {
                    banner.style.background = 'rgba(59,130,246,0.12)';
                    banner.style.borderColor = 'rgba(59,130,246,0.3)';
                    banner.style.color = '#93c5fd';
                    banner.textContent = `📡 Aguardando leitura do QR Code (Sala ${resp.roomId})...`;
                }
            }

            // Executa quaisquer comandos enviados pelo celular
            if (Array.isArray(resp.commands) && resp.commands.length > 0) {
                resp.commands.forEach((cmdObj) => {
                    if (cmdObj && cmdObj.id && !processedRemoteCommandIds.has(cmdObj.id)) {
                        processedRemoteCommandIds.add(cmdObj.id);
                        executarComandoRemotoMobile(cmdObj);
                    }
                });
            }
        }
    );
}

// Loop contínuo de sincronização com o Controle Remoto Mobile (apenas na aba de resolução visível)
setInterval(() => {
    if (isPaginaResolucaoQBank() && document.visibilityState === 'visible') {
        sincronizarEstadoComControleRemoto(false);
    }
}, 1000);

// --- Cliques Manuais na Tela ---
document.addEventListener('click', (e) => {
    if (!isPaginaResolucaoQBank()) return;

    if (e.target.closest('#qbankly-card-drawer, #qbankly-card-launcher, #qbankly-tts-bar, #qbankly-tts-launcher, #drawer-feedback, #qbankly-remote-qr-modal')) {
        return;
    }

    const btn = e.target.closest("button, a, [role='button'], .submit-btn, input[type='submit'], input[type='button']");
    if (btn) {
        const title = (btn.getAttribute("title") || "").toLowerCase();
        const text = (btn.textContent || "").toLowerCase();
        const cls = (btn.getAttribute("class") || "").toLowerCase();
        const val = (btn.getAttribute("value") || "").toLowerCase();
        const ariaLabel = (btn.getAttribute("aria-label") || "").toLowerCase();
        const ariaDesc = (btn.getAttribute("aria-description") || "").toLowerCase();
        const testId = (btn.getAttribute("data-testid") || btn.getAttribute("data-cy") || "").toLowerCase();
        const dataAction = (btn.getAttribute("data-action") || "").toLowerCase();
        const btnId = (btn.getAttribute("id") || "").toLowerCase();
        const svgTitle = (btn.querySelector("title")?.textContent || "").toLowerCase();
        const svgAria = (btn.querySelector("svg")?.getAttribute("aria-label") || "").toLowerCase();

        const combined = `${title} ${text} ${cls} ${val} ${ariaLabel} ${ariaDesc} ${testId} ${dataAction} ${btnId} ${svgTitle} ${svgAria}`;

        const isNext = combined.includes("next") || combined.includes("próxim") || combined.includes("proxim") || combined.includes("forward");
        const isSubmit = combined.includes("submit") || combined.includes("enviar") || combined.includes("confirm") || combined.includes("responder") || combined.includes("check answer");
        const isPrev = combined.includes("prev") || combined.includes("anterior") || combined.includes("backward") || combined.includes("back");

        if (isSubmit) {
            agendarCapturaAposSubmit();
        }

        if (isNext || isSubmit || isPrev) {
            notificarPacer(isNext, isSubmit, isPrev);
            if (isNext) currentQNumberExt++;
            else if (isPrev && currentQNumberExt > 1) currentQNumberExt--;
            setTimeout(() => {
                if (typeof atualizarStatusCardQuestaoAtual === 'function') {
                    atualizarStatusCardQuestaoAtual();
                }
                if (typeof autoImportarQuestaoSeNavegou === 'function') {
                    autoImportarQuestaoSeNavegou();
                }
                sincronizarEstadoComControleRemoto(true);
            }, 600);
        }
    }

    const qNumberItem = e.target.closest('[data-question-index], [data-q-index], .question-number, .q-item, button[class*="question-nav"], [class*="item-number"]');
    if (qNumberItem && isPaginaResolucaoQBank()) {
        const numText = (qNumberItem.innerText || qNumberItem.textContent || '').replace(/\D/g, '');
        const targetQ = numText ? parseInt(numText, 10) : null;
        notificarPacer(false, false, false, targetQ);
    }

    setTimeout(() => {
        if (typeof autoImportarQuestaoSeNavegou === 'function') {
            autoImportarQuestaoSeNavegou();
        }
        if (typeof atualizarStatusCardQuestaoAtual === 'function') {
            atualizarStatusCardQuestaoAtual();
        }
        sincronizarEstadoComControleRemoto(true);
    }, 700);

    if (configAtual.autoRead) {
        const btnNav = e.target.closest('button[title*="Next" i], button[title*="Previous" i], button[aria-label*="Next" i], button[aria-label*="Previous" i]');
        if (btnNav) { pararLeitura(); setTimeout(() => lerQuestaoCompleta(), 1500); }
    }
}, true);

// --- Teclas de Atalho Customizáveis ---
function verificarAtalho(e, atalhoConfig) {
    if (!atalhoConfig) return false;
    const atalhos = atalhoConfig.split(',').map(s => s.trim().toLowerCase());
    for (let atalho of atalhos) {
        const partes = atalho.split('+').map(p => p.trim());
        const principal = partes.pop();
        const ctrl = partes.includes('ctrl');
        const alt = partes.includes('alt');
        const shift = partes.includes('shift');
        if (e.ctrlKey === ctrl && e.altKey === alt && e.shiftKey === shift && e.key.toLowerCase() === principal) return true;
    }
    return false;
}

document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;

    if (e.key === 'MediaPlayPause' || verificarAtalho(e, configAtual.kbPlay)) { alternarPlayPause(); e.preventDefault(); }
    else if (e.key === 'MediaStop' || verificarAtalho(e, configAtual.kbStop)) { pararLeitura(); e.preventDefault(); }
    else if (e.key === 'MediaTrackNext' || verificarAtalho(e, configAtual.kbNextPhrase)) { navegarFrase(1); e.preventDefault(); }
    else if (e.key === 'MediaTrackPrevious' || verificarAtalho(e, configAtual.kbPrevPhrase)) { navegarFrase(-1); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbLer)) { lerQuestaoCompleta(); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbRepEnunciado)) { lerEnunciado(); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbRepAlt)) { lerAlternativas(); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbExp)) { lerSecaoBilingue('explanation', ttsIdiomaAtual); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbObj)) { lerSecaoBilingue('objective', ttsIdiomaAtual); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbProx)) { acionarBotao('next'); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbAnt)) { acionarBotao('previous'); e.preventDefault(); }
    else if (verificarAtalho(e, configAtual.kbSubmit)) { processarSubmit(); e.preventDefault(); }
    else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'l') {
        if (!isMicActive) { playBeep(true); iniciarReconhecimento(); } 
        else { isMicActive = false; if(globalRecognition) globalRecognition.stop(); playBeep(false); }
    }
});

// --- Reconhecimento de Voz ---
let isMicActive = false;
let globalRecognition = null;

function comandoDetectado(transcricao, configString) {
    const comandos = configString.split(',').map(c => c.trim().toLowerCase()).filter(c => c);
    return comandos.some(cmd => transcricao.includes(cmd));
}

function iniciarReconhecimento() {
    if (!('webkitSpeechRecognition' in window)) return;
    if (globalRecognition) globalRecognition.stop();

    isMicActive = true;
    globalRecognition = new webkitSpeechRecognition();
    globalRecognition.lang = 'pt-BR'; globalRecognition.continuous = true; globalRecognition.interimResults = false;

    globalRecognition.onresult = function(event) {
        const transcricao = event.results[event.results.length - 1][0].transcript.trim().toLowerCase();
        processarTranscricaoVoz(transcricao);
    };
    globalRecognition.onend = () => { if (isMicActive) globalRecognition.start(); };
    globalRecognition.start();
}

// --- Mensagens do Popup / SidePanel da Extensão e do Background Worker ---
chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
    if (request.comando === 'ler') lerSecaoBilingue('all', 'en');
    if (request.comando === 'rep_enunciado') lerSecaoBilingue('stem', 'en');
    if (request.comando === 'rep_alt') lerSecaoBilingue('choices', 'en');
    if (request.comando === 'explicacao') lerSecaoBilingue('explanation', 'en');
    if (request.comando === 'objetivo') lerSecaoBilingue('objective', 'en');

    // Comandos de TTS Traduzido em Português (PT-BR)
    if (request.comando === 'ler_pt') { definirIdiomaTts('pt'); lerSecaoBilingue('all', 'pt'); }
    if (request.comando === 'rep_enunciado_pt') { definirIdiomaTts('pt'); lerSecaoBilingue('stem', 'pt'); }
    if (request.comando === 'rep_alt_pt') { definirIdiomaTts('pt'); lerSecaoBilingue('choices', 'pt'); }
    if (request.comando === 'explicacao_pt') { definirIdiomaTts('pt'); lerSecaoBilingue('explanation', 'pt'); }
    if (request.comando === 'objetivo_pt') { definirIdiomaTts('pt'); lerSecaoBilingue('objective', 'pt'); }

    if (request.comando === 'parar') pararLeitura();
    if (request.comando === 'proxima') acionarBotao('next');
    if (request.comando === 'anterior') acionarBotao('previous');
    if (request.comando === 'submit') processarSubmit();
    if (request.comando === 'abrir_qr_remoto') abrirModalQrCodeRemoto();
    
    if (request.comando === 'ativar_mic') { playBeep(true); iniciarReconhecimento(); }
    if (request.comando === 'desativar_mic') { isMicActive = false; if(globalRecognition) globalRecognition.stop(); playBeep(false); }

    if (request.type === 'EXECUTE_REMOTE_COMMAND' && request.commandObj) {
        const cmdId = request.commandObj.id;
        if (!cmdId || !processedRemoteCommandIds.has(cmdId)) {
            if (cmdId) processedRemoteCommandIds.add(cmdId);
            executarComandoRemotoMobile(request.commandObj);
        }
        sendResponse({ success: true });
        return true;
    }

    // Contexto da aba ativa para o Popup / Side Panel (Aba "Captura & Fila")
    if (request.type === 'GET_ACTIVE_PAGE_CONTEXT') {
        const isHistory = isPaginaRelatorioQbankly();
        const isTest = isPaginaResolucaoQBank();
        const testId = extrairTestIdDaUrlAtual();
        const currentQ = isTest ? extrairDadosCompletosQuestao() : null;
        sendResponse({
            success: true,
            url: window.location.href,
            hostname: window.location.hostname,
            pathname: window.location.pathname,
            isHistoryPage: isHistory,
            isTestPage: isTest,
            testId: testId,
            currentQuestion: currentQ
        });
        return true;
    }

    if (request.type === 'ADD_CURRENT_QUESTION_TO_QUEUE') {
        adicionarQuestaoAtualNaFila(false);
        sendResponse({ success: true });
        return true;
    }

    if (request.type === 'COPY_CURRENT_QUESTION_MD') {
        copiarMarkdownQuestaoAtual();
        sendResponse({ success: true });
        return true;
    }

    if (request.type === 'CLEAR_PAGE_FLOATING_ELEMENTS') {
        removerToastFlutuante();
        if (typeof limparDestaques === 'function') limparDestaques();
        aplicarVisibilidadeElementosExtensao(true);
        sendResponse({ success: true });
        return true;
    }

    // Ponte para entrega direta na aba de Flashcards
    if (request.type === 'USMLE_GENERATE_FLASHCARD') {
        const payload = request.payload || request.cardData || request;
        window.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: payload }, '*');
        window.dispatchEvent(new CustomEvent('usmle_generate_flashcard', { detail: payload }));
        try {
            const bc = new BroadcastChannel('usmle_flashcards_sync');
            bc.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: payload });
            setTimeout(() => bc.close(), 1000);
        } catch(e) {}
        sendResponse({ success: true, delivered: true });
        return true;
    }
});

// Auto-registro da URL da aplicação ESTRITAMENTE quando o usuário estiver navegando no Web App (nunca em qbankly.app, uworld.com ou amboss.com)
try {
    if (isPaginaApplet() && !isDominioQBankExterno() && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({
            last_connected_app_url: window.location.origin + '/flashcards?tab=browse&action=create_card'
        });
    }
} catch(e) {}
