// =========================================================================
// Assistente Q-Bank, Pacer & Qbankly Automator - Popup & Side Panel v3.0
// =========================================================================

function showToast(msg, duration = 2600) {
  const toast = document.getElementById('toast-msg');
  if (!toast) return;
  toast.textContent = msg;
  toast.style.display = 'block';
  if (window.__popupToastTimer) clearTimeout(window.__popupToastTimer);
  window.__popupToastTimer = setTimeout(() => {
    toast.style.display = 'none';
  }, duration);
}

// --- Navegação por Abas ---
const tabs = {
  capture: {
    btn: document.getElementById('tab-btn-capture'),
    content: document.getElementById('tab-content-capture')
  },
  pacer: {
    btn: document.getElementById('tab-btn-pacer'),
    content: document.getElementById('tab-content-pacer')
  },
  cards: {
    btn: document.getElementById('tab-btn-cards'),
    content: document.getElementById('tab-content-cards')
  },
  voice: {
    btn: document.getElementById('tab-btn-voice'),
    content: document.getElementById('tab-content-voice')
  },
  keys: {
    btn: document.getElementById('tab-btn-keys'),
    content: document.getElementById('tab-content-keys')
  }
};

function switchTab(tabKey) {
  Object.keys(tabs).forEach((k) => {
    if (!tabs[k].btn || !tabs[k].content) return;
    const isTarget = k === tabKey;
    tabs[k].btn.classList.toggle('active', isTarget);
    tabs[k].content.classList.toggle('active', isTarget);
  });
  const saveBar = document.getElementById('bottom-bar-prefs');
  if (saveBar) {
    saveBar.style.display = tabKey === 'voice' || tabKey === 'keys' ? 'block' : 'none';
  }
}

Object.keys(tabs).forEach((k) => {
  if (tabs[k].btn) {
    tabs[k].btn.addEventListener('click', () => switchTab(k));
  }
});

// Botão para abrir como Side Panel nativo do Chrome/Edge
const btnOpenSidePanel = document.getElementById('btn-open-sidepanel');
if (btnOpenSidePanel) {
  btnOpenSidePanel.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
      const tab = activeTabs && activeTabs[0];
      chrome.runtime.sendMessage(
        {
          type: 'OPEN_SIDE_PANEL',
          tabId: tab ? tab.id : undefined,
          windowId: tab ? tab.windowId : undefined
        },
        (resp) => {
          if (resp && resp.success) {
            showToast('📐 Side Panel aberto na lateral do navegador!');
          } else {
            showToast('💡 Você já está usando o painel da extensão.');
          }
        }
      );
    });
  });
}

// =========================================================================
// ABA 0: CAPTURA & FILA (QBANKLY API AUTOMATOR & MARKDOWN BATCH EXPORTER)
// =========================================================================

let currentHistorySummary = null; // { id, mode, score, qbankName, questions: [] }
let currentHistoryFilter = 'wrong'; // 'wrong' | 'fav' | 'all'
let selectedHistoryIds = new Set(); // Set de internalQuestionId / qid
let sessionQueueItems = []; // Array de questões da fila /test
let selectedQueueIds = new Set(); // Set de internalQuestionId / qid
let currentLiveTestQuestion = null; // Questão ativa em tempo real durante a resolução (/test)
let isActiveTabTestPage = false;
let isActiveTabHistoryPage = false;
let lastExplicitSource = null; // 'history' | 'queue' | null

const tokenDot = document.getElementById('qbankly-token-dot');
const tokenLabel = document.getElementById('qbankly-token-label');
const tokenSub = document.getElementById('qbankly-token-sub');
const inputHistoryTestId = document.getElementById('input-history-testid');
const btnLoadHistory = document.getElementById('btn-load-history');
const historySummaryBox = document.getElementById('history-summary-box');
const historyQuestionsList = document.getElementById('history-questions-list');
const sessionQueueList = document.getElementById('session-queue-list');
const queueCountBadge = document.getElementById('queue-count-badge');
const selectBatchSize = document.getElementById('select-batch-size');
const selectCopyChunkIndex = document.getElementById('select-copy-chunk-index');
const selectExportSource = document.getElementById('select-export-source');
const chkAutoQueueWrong = document.getElementById('chk-auto-queue-wrong');

// 1. Verificar Status do Token e Contexto da Aba Ativa
function refreshQbanklyStatusAndContext() {
  chrome.runtime.sendMessage({ type: 'GET_QBANKLY_TOKEN_STATUS' }, (resp) => {
    if (resp && resp.hasToken) {
      tokenDot.style.background = '#10b981';
      tokenLabel.textContent = '🟢 Token JWT Conectado (API Qbankly Pronta)';
      const minsAgo = resp.updatedAt
        ? Math.max(0, Math.round((Date.now() - resp.updatedAt) / 60000))
        : 0;
      tokenSub.textContent =
        minsAgo === 0
          ? 'Authorization: Bearer capturado agora mesmo'
          : `Capturado há ${minsAgo} min • Pronto para requisições /history e /content`;
      if (resp.lastTestId && !inputHistoryTestId.value) {
        inputHistoryTestId.value = resp.lastTestId;
      }
    } else {
      tokenDot.style.background = '#f59e0b';
      tokenLabel.textContent = '🟠 Aguardando Token JWT do Qbankly';
      tokenSub.textContent = 'Abra ou recarregue (F5) sua aba em https://qbankly.app';
    }
  });

  // Consulta aba ativa para detectar /history/details?id=... ou /test
  chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
    const tab = activeTabs && activeTabs[0];
    if (!tab || !tab.id) return;

    if (tab.url) {
      isActiveTabTestPage =
        tab.url.includes('/test') || tab.url.includes('uworld') || tab.url.includes('amboss');
      isActiveTabHistoryPage = tab.url.includes('/history');
    }

    // Extrai testId direto da URL da aba se disponível
    if (tab.url && tab.url.includes('qbankly.app')) {
      try {
        const u = new URL(tab.url);
        const idParam = u.searchParams.get('id') || u.searchParams.get('testId');
        if (idParam) {
          inputHistoryTestId.value = idParam;
          const badge = document.getElementById('history-meta-badge');
          if (badge) badge.textContent = `Detectado ID: ${idParam}`;
        }
      } catch (e) {}
    }

    chrome.tabs.sendMessage(tab.id, { type: 'GET_ACTIVE_PAGE_CONTEXT' }, (ctx) => {
      if (chrome.runtime.lastError || !ctx) return;
      isActiveTabTestPage = Boolean(ctx.isTestPage);
      isActiveTabHistoryPage = Boolean(ctx.isHistoryPage);
      if (ctx.testId) {
        inputHistoryTestId.value = ctx.testId;
        const badge = document.getElementById('history-meta-badge');
        if (badge) badge.textContent = `Simulado #${ctx.testId}`;
      }
      if (ctx.currentQuestion && ctx.currentQuestion.qid) {
        chrome.runtime.sendMessage(
          {
            type: 'SYNC_LIVE_TEST_QUESTION',
            question: ctx.currentQuestion
          },
          (syncResp) => {
            if (syncResp && syncResp.question) {
              currentLiveTestQuestion = syncResp.question;
              renderSessionQueueUI();
              updateBatchChunkOptions();
            }
          }
        );
      }
    });
  });

  // Carrega último simulado, questão ativa e fila salvos no storage
  chrome.storage.local.get(
    [
      'qbankly_last_history_summary',
      'qbankly_session_queue',
      'qbankly_auto_queue_wrong',
      'qbankly_current_live_question'
    ],
    (store) => {
      if (store.qbankly_auto_queue_wrong !== undefined && chkAutoQueueWrong) {
        chkAutoQueueWrong.checked = Boolean(store.qbankly_auto_queue_wrong);
      }
      if (store.qbankly_current_live_question && store.qbankly_current_live_question.qid) {
        currentLiveTestQuestion = store.qbankly_current_live_question;
      }
      if (
        store.qbankly_last_history_summary &&
        Array.isArray(store.qbankly_last_history_summary.questions) &&
        !currentHistorySummary
      ) {
        currentHistorySummary = store.qbankly_last_history_summary;
        if (currentHistorySummary.id && !inputHistoryTestId.value) {
          inputHistoryTestId.value = currentHistorySummary.id;
        }
        applyHistoryFilterSelection(currentHistoryFilter);
        renderHistorySummaryUI();
      }
      if (Array.isArray(store.qbankly_session_queue)) {
        sessionQueueItems = store.qbankly_session_queue;
        sessionQueueItems.forEach((q) => {
          const k = String(q.internalQuestionId || q.qid);
          selectedQueueIds.add(k);
        });
      }
      renderSessionQueueUI();
      updateBatchChunkOptions();
    }
  );
}

document.getElementById('btn-refresh-token').addEventListener('click', () => {
  refreshQbanklyStatusAndContext();
  showToast('🔄 Status do token e contexto atualizados!');
});

if (chkAutoQueueWrong) {
  chkAutoQueueWrong.addEventListener('change', () => {
    chrome.storage.local.set({ qbankly_auto_queue_wrong: chkAutoQueueWrong.checked });
  });
}

// 2. Carregar Relatório do Simulado via API (GET /api/v2/history/{testId})
btnLoadHistory.addEventListener('click', () => {
  const testId = (inputHistoryTestId.value || '').trim();
  btnLoadHistory.disabled = true;
  btnLoadHistory.textContent = '⏳ Carregando...';

  chrome.runtime.sendMessage(
    {
      type: 'FETCH_QBANKLY_HISTORY_SUMMARY',
      testId: testId
    },
    (resp) => {
      btnLoadHistory.disabled = false;
      btnLoadHistory.textContent = '📥 Carregar Simulado Atual';

      if (!resp || !resp.success || !resp.summary) {
        showToast(resp && resp.error ? `⚠️ ${resp.error}` : '⚠️ Erro ao carregar simulado.', 4000);
        return;
      }

      currentHistorySummary = resp.summary;
      lastExplicitSource = 'history';
      inputHistoryTestId.value = currentHistorySummary.id;
      // Seleciona por padrão "Só Erradas" (ou "Todas" se não houver erradas)
      const wrongCount = currentHistorySummary.questions.filter((q) => q.isCorrect === false).length;
      currentHistoryFilter = wrongCount > 0 ? 'wrong' : 'all';
      applyHistoryFilterSelection(currentHistoryFilter);
      renderHistorySummaryUI();
      updateBatchChunkOptions();
      showToast(`✅ Simulado #${currentHistorySummary.id} carregado (${currentHistorySummary.questions.length} questões)!`);
    }
  );
});

function getFilteredHistoryQuestions() {
  if (!currentHistorySummary || !Array.isArray(currentHistorySummary.questions)) return [];
  return currentHistorySummary.questions.filter((q) => {
    if (currentHistoryFilter === 'wrong') return q.isCorrect === false;
    if (currentHistoryFilter === 'fav') return Boolean(q.favorite);
    return true;
  });
}

function applyHistoryFilterSelection(filterKey) {
  currentHistoryFilter = filterKey;
  document.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-filter') === filterKey);
  });
  selectedHistoryIds.clear();
  const filtered = getFilteredHistoryQuestions();
  filtered.forEach((q) => {
    selectedHistoryIds.add(String(q.internalQuestionId || q.qid));
  });
}

document.querySelectorAll('.filter-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    const f = btn.getAttribute('data-filter') || 'all';
    applyHistoryFilterSelection(f);
    renderHistorySummaryUI();
    updateBatchChunkOptions();
  });
});

document.getElementById('btn-select-all-history').addEventListener('click', () => {
  getFilteredHistoryQuestions().forEach((q) => {
    selectedHistoryIds.add(String(q.internalQuestionId || q.qid));
  });
  renderHistorySummaryUI();
  updateBatchChunkOptions();
});

document.getElementById('btn-deselect-all-history').addEventListener('click', () => {
  selectedHistoryIds.clear();
  renderHistorySummaryUI();
  updateBatchChunkOptions();
});

function renderHistorySummaryUI() {
  if (!currentHistorySummary || !Array.isArray(currentHistorySummary.questions)) {
    historySummaryBox.style.display = 'none';
    return;
  }

  historySummaryBox.style.display = 'flex';
  const allQs = currentHistorySummary.questions;
  const wrongQs = allQs.filter((q) => q.isCorrect === false);
  const favQs = allQs.filter((q) => Boolean(q.favorite));

  document.getElementById('history-summary-title').textContent =
    `${currentHistorySummary.qbankName || 'Simulado'} • #${currentHistorySummary.id} (${currentHistorySummary.mode || 'TUTOR'})`;
  document.getElementById('history-summary-stats').textContent =
    `${allQs.length} Qs • Score: ${currentHistorySummary.score !== undefined ? currentHistorySummary.score + '%' : '--'}`;

  document.getElementById('filter-btn-wrong').textContent = `❌ Só Erradas (${wrongQs.length})`;
  document.getElementById('filter-btn-fav').textContent = `⭐ Favoritas (${favQs.length})`;
  document.getElementById('filter-btn-all').textContent = `📋 Todas (${allQs.length})`;
  document.getElementById('history-selected-count').textContent =
    `${selectedHistoryIds.size} selecionada(s) para exportar`;

  const visibleQs = getFilteredHistoryQuestions();
  if (visibleQs.length === 0) {
    historyQuestionsList.innerHTML = `
      <div style="padding: 12px; text-align: center; color: #64748b; font-size: 10.5px;">
        Nenhuma questão neste filtro. Clique em <b>Todas (${allQs.length})</b> para ver o bloco completo.
      </div>
    `;
    return;
  }

  historyQuestionsList.innerHTML = visibleQs
    .map((q) => {
      const key = String(q.internalQuestionId || q.qid);
      const checked = selectedHistoryIds.has(key) ? 'checked' : '';
      const statusBadge =
        q.isCorrect === false
          ? `<span class="q-badge-err">❌ Sua: ${q.selectedChoice || '-'} | Gab: ${q.correctChoice || '-'}</span>`
          : `<span class="q-badge-ok">✅ Gab: ${q.correctChoice || '-'}</span>`;
      const favBadge = q.favorite ? `<span class="q-badge-fav">⭐</span>` : '';
      const pctText = q.globalCorrectPercent !== null && q.globalCorrectPercent !== undefined ? `• ${q.globalCorrectPercent}%` : '';

      return `
        <label class="q-list-item">
          <input type="checkbox" class="chk-history-q" data-qkey="${key}" ${checked}>
          <div style="flex: 1; min-width: 0;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
              <span style="font-weight: 800; color: #0f172a;">#${q.questionNumber} • QID ${q.qid}</span>
              <div style="display: flex; align-items: center; gap: 4px;">
                ${favBadge}
                ${statusBadge}
              </div>
            </div>
            <div style="font-size: 9.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${q.subject || 'General'} • ${q.system || 'General'} ${pctText} • ${q.answerSeconds || 0}s
            </div>
          </div>
        </label>
      `;
    })
    .join('');

  historyQuestionsList.querySelectorAll('.chk-history-q').forEach((chk) => {
    chk.addEventListener('change', () => {
      const k = chk.getAttribute('data-qkey');
      if (chk.checked) selectedHistoryIds.add(k);
      else selectedHistoryIds.delete(k);
      document.getElementById('history-selected-count').textContent =
        `${selectedHistoryIds.size} selecionada(s) para exportar`;
      updateBatchChunkOptions();
    });
  });
}

// 3. Renderizar e Gerenciar a Fila de Sessão (/test)
function renderSessionQueueUI() {
  queueCountBadge.textContent = `${sessionQueueItems.length} na fila`;

  let liveBannerHtml = '';
  if (currentLiveTestQuestion && currentLiveTestQuestion.qid) {
    const lq = currentLiveTestQuestion;
    const hasExp = Boolean(lq.explanation && lq.explanation.length > 20);
    const liveStatusBadge =
      lq.isCorrect === false
        ? `<span class="q-badge-err">❌ Sua: ${lq.selectedChoice || '-'} | Gab: ${lq.correctChoice || '-'}</span>`
        : lq.isCorrect === true
        ? `<span class="q-badge-ok">✅ Gab: ${lq.correctChoice || '-'}</span>`
        : `<span style="font-size:9px; background:#e0f2fe; color:#0369a1; padding:1px 5px; border-radius:4px; font-weight:800;">${hasExp ? '✓ Gabarito Liberado' : 'Em Resolução'}</span>`;

    liveBannerHtml = `
      <div style="padding: 8px 10px; border-bottom: 1px solid #bae6fd; background: linear-gradient(135deg, #f0f9ff, #e0f2fe); display: flex; align-items: center; justify-content: space-between; gap: 6px;">
        <div style="min-width: 0; flex: 1;">
          <div style="display: flex; align-items: center; gap: 5px; font-size: 10.5px;">
            <span style="font-weight: 900; color: #0369a1;">⚡ Ativa: QID ${lq.qid}</span>
            ${liveStatusBadge}
          </div>
          <div style="font-size: 9px; color: #0284c7; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            ${lq.subject || 'General'} • ${lq.system || 'General'} • ${hasExp ? 'Markdown Completo Pronto' : 'Enunciado + Opções'}
          </div>
        </div>
        <button id="btn-copy-live-question-md" style="padding: 4px 8px; border-radius: 6px; border: 1px solid #0284c7; background: #0284c7; color: #fff; font-size: 9.5px; font-weight: 800; cursor: pointer; white-space: nowrap;">
          📋 Copiar .MD
        </button>
      </div>
    `;
  }

  if (sessionQueueItems.length === 0) {
    sessionQueueList.innerHTML = `
      ${liveBannerHtml}
      <div style="padding: 12px; text-align: center; color: #94a3b8; font-size: 10.5px;">
        Nenhuma questão na fila da sessão. Enquanto resolve em <b>/test</b>, questões erradas entram automaticamente ou clique em <b>+Fila Atual</b>.
        ${currentLiveTestQuestion ? '<br><b style="color:#0284c7;">Dica:</b> Os botões de exportar abaixo já exportarão a questão ativa acima!' : ''}
      </div>
    `;
    const btnCopyLive = document.getElementById('btn-copy-live-question-md');
    if (btnCopyLive && currentLiveTestQuestion) {
      btnCopyLive.addEventListener('click', async () => {
        const includePrompt = document.getElementById('chk-include-prompt-header').checked;
        const md = buildBatchMarkdownDocument([currentLiveTestQuestion], 1, 1, includePrompt);
        await navigator.clipboard.writeText(md);
        showToast(`📋 Markdown da questão ativa (QID ${currentLiveTestQuestion.qid}) copiado!`);
      });
    }
    return;
  }

  const queueItemsHtml = sessionQueueItems
    .map((q, idx) => {
      const key = String(q.internalQuestionId || q.qid);
      const checked = selectedQueueIds.has(key) ? 'checked' : '';
      const hasExp = Boolean(q.explanation && q.explanation.length > 20);
      const badge =
        q.isCorrect === false
          ? `<span class="q-badge-err">❌ Sua: ${q.selectedChoice || '-'} | Gab: ${q.correctChoice || '-'}</span>`
          : q.isCorrect === true
          ? `<span class="q-badge-ok">✅ Gab: ${q.correctChoice || '-'}</span>`
          : `<span style="font-size:9px; color:#64748b; font-weight:700;">${hasExp ? '✓ Completa' : 'Capturada'}</span>`;

      return `
        <div class="q-list-item" style="justify-content: space-between;">
          <label style="display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; cursor: pointer;">
            <input type="checkbox" class="chk-queue-q" data-qkey="${key}" ${checked}>
            <div style="flex: 1; min-width: 0;">
              <div style="display: flex; align-items: center; gap: 5px;">
                <span style="font-weight: 800; color: #0f172a;">#${idx + 1} • QID ${q.qid}</span>
                ${badge}
              </div>
              <div style="font-size: 9.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                ${q.subject || 'General'} • ${q.system || 'General'} ${hasExp ? '• .MD Completo' : ''}
              </div>
            </div>
          </label>
          <button class="btn-remove-queue-item" data-qkey="${key}" style="background:none; border:none; color:#94a3b8; cursor:pointer; font-size:12px; padding:2px 5px;" title="Remover da fila">✕</button>
        </div>
      `;
    })
    .join('');

  sessionQueueList.innerHTML = liveBannerHtml + queueItemsHtml;

  const btnCopyLive = document.getElementById('btn-copy-live-question-md');
  if (btnCopyLive && currentLiveTestQuestion) {
    btnCopyLive.addEventListener('click', async () => {
      const includePrompt = document.getElementById('chk-include-prompt-header').checked;
      const md = buildBatchMarkdownDocument([currentLiveTestQuestion], 1, 1, includePrompt);
      await navigator.clipboard.writeText(md);
      showToast(`📋 Markdown da questão ativa (QID ${currentLiveTestQuestion.qid}) copiado!`);
    });
  }

  sessionQueueList.querySelectorAll('.chk-queue-q').forEach((chk) => {
    chk.addEventListener('change', () => {
      const k = chk.getAttribute('data-qkey');
      if (chk.checked) selectedQueueIds.add(k);
      else selectedQueueIds.delete(k);
      updateBatchChunkOptions();
    });
  });

  sessionQueueList.querySelectorAll('.btn-remove-queue-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.getAttribute('data-qkey');
      selectedQueueIds.delete(k);
      chrome.runtime.sendMessage({ type: 'REMOVE_FROM_QBANKLY_QUEUE', qid: k }, (resp) => {
        if (resp && Array.isArray(resp.queue)) {
          sessionQueueItems = resp.queue;
          renderSessionQueueUI();
          updateBatchChunkOptions();
        }
      });
    });
  });
}

document.getElementById('btn-add-active-to-queue').addEventListener('click', () => {
  lastExplicitSource = 'queue';
  chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
    const tab = activeTabs && activeTabs[0];
    if (!tab || !tab.id) return;
    chrome.tabs.sendMessage(tab.id, { type: 'ADD_CURRENT_QUESTION_TO_QUEUE' }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        if (currentLiveTestQuestion) {
          chrome.runtime.sendMessage(
            { type: 'ADD_TO_QBANKLY_QUEUE', question: currentLiveTestQuestion },
            () => showToast('📌 Questão atual adicionada à Fila de Sessão!')
          );
          return;
        }
        showToast('⚠️ Abra uma questão na aba ativa para adicionar à fila.');
        return;
      }
      showToast('📌 Questão atual adicionada à Fila de Sessão!');
    });
  });
});

document.getElementById('btn-clear-queue').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'CLEAR_QBANKLY_QUEUE' }, () => {
    sessionQueueItems = [];
    selectedQueueIds.clear();
    renderSessionQueueUI();
    updateBatchChunkOptions();
    showToast('🗑️ Fila de sessão limpa!');
  });
});

// 4. Seleção de Questões Alvo e Fatiamento em Lotes (1, 5, 6 ou 8 questões)
function resolveExportSelection() {
  const sourceMode = selectExportSource.value;

  const historySelected =
    currentHistorySummary && Array.isArray(currentHistorySummary.questions)
      ? currentHistorySummary.questions.filter((q) =>
          selectedHistoryIds.has(String(q.internalQuestionId || q.qid))
        )
      : [];

  const queueSelected = sessionQueueItems.filter((q) =>
    selectedQueueIds.has(String(q.internalQuestionId || q.qid))
  );

  const liveFallback =
    currentLiveTestQuestion && currentLiveTestQuestion.qid ? [currentLiveTestQuestion] : [];

  if (sourceMode === 'history') {
    return { items: historySelected, sourceKind: 'history' };
  }
  if (sourceMode === 'queue') {
    return queueSelected.length > 0
      ? { items: queueSelected, sourceKind: 'queue' }
      : { items: liveFallback, sourceKind: liveFallback.length > 0 ? 'live' : 'none' };
  }

  // Modo Auto: respeita o simulado explicitamente carregado ou a aba ativa (/history vs /test)
  if (lastExplicitSource === 'history' && historySelected.length > 0) {
    return { items: historySelected, sourceKind: 'history' };
  }
  if (isActiveTabHistoryPage && historySelected.length > 0) {
    return { items: historySelected, sourceKind: 'history' };
  }
  if (isActiveTabTestPage) {
    if (queueSelected.length > 0) return { items: queueSelected, sourceKind: 'queue' };
    if (liveFallback.length > 0) return { items: liveFallback, sourceKind: 'live' };
  }
  if (historySelected.length > 0) return { items: historySelected, sourceKind: 'history' };
  if (queueSelected.length > 0) return { items: queueSelected, sourceKind: 'queue' };
  return { items: liveFallback, sourceKind: liveFallback.length > 0 ? 'live' : 'none' };
}

function getSelectedQuestionsForExport() {
  return resolveExportSelection().items;
}

function sliceIntoChunks(arr, chunkSize) {
  if (!chunkSize || chunkSize <= 0 || arr.length <= chunkSize) {
    return [arr];
  }
  const chunks = [];
  for (let i = 0; i < arr.length; i += chunkSize) {
    chunks.push(arr.slice(i, i + chunkSize));
  }
  return chunks;
}

function updateBatchChunkOptions() {
  const { items, sourceKind } = resolveExportSelection();
  const batchSize = parseInt(selectBatchSize.value, 10) || 0;
  const chunks = items.length > 0 ? sliceIntoChunks(items, batchSize) : [];

  const indicator = document.getElementById('export-source-indicator');
  if (indicator) {
    if (sourceKind === 'history' && currentHistorySummary) {
      indicator.textContent = `Simulado #${currentHistorySummary.id} (${items.length} Qs) • API /content`;
    } else if (sourceKind === 'queue') {
      indicator.textContent = `Fila /test (${items.length} Qs) • Pausa 150-250ms`;
    } else if (sourceKind === 'live' && currentLiveTestQuestion) {
      indicator.textContent = `Questão Ativa QID ${currentLiveTestQuestion.qid}`;
    } else {
      indicator.textContent = 'Pausa 150-250ms ativa';
    }
  }

  selectCopyChunkIndex.innerHTML = `<option value="all">Todas as Selecionadas (${items.length} questões)</option>`;
  if (chunks.length > 1) {
    chunks.forEach((c, idx) => {
      const startNum = idx * batchSize + 1;
      const endNum = startNum + c.length - 1;
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `Lote ${idx + 1} de ${chunks.length} (Questões ${startNum} a ${endNum})`;
      selectCopyChunkIndex.appendChild(opt);
    });
    selectCopyChunkIndex.value = '0';
  }
}

selectBatchSize.addEventListener('change', updateBatchChunkOptions);
selectExportSource.addEventListener('change', updateBatchChunkOptions);

const DEFAULT_AI_PROMPT_HEADER = `Atue como um preceptor sênior do USMLE Step 2 CK. Abaixo está um lote de questões reais capturadas do meu banco de questões (com enunciado, alternativas mapeadas com [CORRETA] e [SUA RESPOSTA], tabelas e explicação oficial).
Para CADA questão do lote, gere em Português Brasileiro:
1) Numeração sequencial, Matéria (Subject), Sistema (System) e Tópico;
2) Resolução rápida em 1 frase;
3) Excertos-chave do enunciado com explicação breve;
4) Comentário detalhado com setas ➡️ para a cadeia de raciocínio lógico;
5) Diagnóstico do erro na alternativa marcada (confusão, pegadinha ou lacuna) + em que contexto clínico ela seria a correta;
6) Board Pearl de 1 linha;
7) Análise objetiva de cada alternativa errada;
8) Resumo abrangente do tema;
9) Sugestão de Flashcard (Frente e Verso).

---
`;

function buildBatchMarkdownDocument(questionsBatch, batchIndex = 1, totalBatches = 1, includePromptHeader = true) {
  const parts = [];
  if (includePromptHeader) {
    parts.push(DEFAULT_AI_PROMPT_HEADER);
  }
  parts.push(
    `# Caderno de Revisão Qbankly USMLE — Lote ${batchIndex} de ${totalBatches} (${questionsBatch.length} questões)\n`
  );

  questionsBatch.forEach((q, idx) => {
    if (q.markdown) {
      // Renumera cabeçalho sequencialmente dentro do lote se necessário
      const md = q.markdown.replace(
        /^## Questão \d+/m,
        `## Questão ${idx + 1}`
      );
      parts.push(md);
    } else {
      parts.push(`## Questão ${idx + 1} (QID: ${q.qid || 'N/A'})\n\n${q.questionStem || ''}\n\n${q.explanation || ''}`);
    }
    parts.push('\n---\n');
  });

  return parts.join('\n');
}

async function fetchFullContentForSelectedQuestions(syncToApp = false) {
  const { items: selected, sourceKind } = resolveExportSelection();
  if (selected.length === 0) {
    showToast('⚠️ Selecione pelo menos 1 questão no Simulado ou na Fila de Sessão.');
    return null;
  }

  const progressBox = document.getElementById('batch-progress-box');
  const progressLabel = document.getElementById('batch-progress-label');
  const progressPct = document.getElementById('batch-progress-pct');
  const progressBar = document.getElementById('batch-progress-bar');

  progressBox.style.display = 'block';
  progressLabel.textContent = 'Carregando /content com pausa anti-rate-limit (150-250ms)...';
  progressPct.textContent = `0/${selected.length}`;
  progressBar.style.width = '5%';

  const isHistoryExport = sourceKind === 'history';
  const testId = isHistoryExport
    ? ((currentHistorySummary && currentHistorySummary.id) || inputHistoryTestId.value || '').trim()
    : '';
  const bankName = (document.getElementById('target-qbank-name')?.value || 'Qbankly Step 2 CK').trim();

  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        type: 'FETCH_QBANKLY_QUESTIONS_CONTENT_BATCH',
        testId: testId,
        items: selected,
        syncToApp: syncToApp,
        bankName: bankName,
        isHistoryExport: isHistoryExport
      },
      (resp) => {
        progressBox.style.display = 'none';
        if (!resp || !resp.success || !Array.isArray(resp.questions)) {
          showToast(resp && resp.error ? `⚠️ ${resp.error}` : '⚠️ Falha ao buscar conteúdo das questões.', 4000);
          resolve(null);
          return;
        }
        resolve(resp.questions);
      }
    );
  });
}

// 5. Botão: Baixar .MD (1 arquivo ou fatiado em lotes de 5, 6 ou 8 questões + imagens opcionais)
document.getElementById('btn-export-download-md').addEventListener('click', async () => {
  const btn = document.getElementById('btn-export-download-md');
  btn.disabled = true;
  const fullQuestions = await fetchFullContentForSelectedQuestions(false);
  btn.disabled = false;

  if (!fullQuestions || fullQuestions.length === 0) return;

  const batchSize = parseInt(selectBatchSize.value, 10) || 0;
  const includePrompt = document.getElementById('chk-include-prompt-header').checked;
  const downloadImgs = document.getElementById('chk-download-images').checked;
  const chunks = sliceIntoChunks(fullQuestions, batchSize);
  const testIdSuffix = (inputHistoryTestId.value || 'sessao').trim();

  chunks.forEach((chunk, idx) => {
    const mdContent = buildBatchMarkdownDocument(chunk, idx + 1, chunks.length, includePrompt);
    const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const filename =
      chunks.length === 1
        ? `qbankly_${testIdSuffix}_${fullQuestions.length}q.md`
        : `qbankly_${testIdSuffix}_lote_${idx + 1}_de_${chunks.length}.md`;

    if (chrome.downloads && chrome.downloads.download) {
      chrome.downloads.download({
        url: url,
        filename: filename,
        saveAs: chunks.length === 1
      });
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  });

  // Se o usuário marcou "Baixar imagens detectadas", baixa as mídias referenciadas
  if (downloadImgs && chrome.downloads && chrome.downloads.download) {
    const allImages = new Set();
    fullQuestions.forEach((q) => {
      if (Array.isArray(q.questionImages)) {
        q.questionImages.forEach((imgUrl) => {
          if (imgUrl && imgUrl.startsWith('http')) allImages.add({ qid: q.qid, url: imgUrl });
        });
      }
    });
    let imgIdx = 1;
    allImages.forEach((item) => {
      const extMatch = item.url.match(/\.(png|jpe?g|webp|gif|svg)(?:\?|$)/i);
      const ext = extMatch ? extMatch[1] : 'png';
      chrome.downloads.download({
        url: item.url,
        filename: `qbankly_media/QID_${item.qid}_img_${imgIdx++}.${ext}`,
        saveAs: false
      });
    });
  }

  showToast(
    chunks.length === 1
      ? `💾 Arquivo Markdown (${fullQuestions.length} questões) baixado!`
      : `💾 ${chunks.length} arquivos .MD fatiados baixados com sucesso!`
  );
});

// 6. Botão: Copiar Lote para Área de Transferência
document.getElementById('btn-export-copy-md').addEventListener('click', async () => {
  const btn = document.getElementById('btn-export-copy-md');
  btn.disabled = true;
  const fullQuestions = await fetchFullContentForSelectedQuestions(false);
  btn.disabled = false;

  if (!fullQuestions || fullQuestions.length === 0) return;

  const batchSize = parseInt(selectBatchSize.value, 10) || 0;
  const includePrompt = document.getElementById('chk-include-prompt-header').checked;
  const chunks = sliceIntoChunks(fullQuestions, batchSize);
  const chunkChoice = selectCopyChunkIndex.value;

  let targetChunk = fullQuestions;
  let batchNum = 1;
  let totalBatches = 1;

  if (chunkChoice !== 'all' && chunks.length > 1) {
    const cIdx = Math.min(chunks.length - 1, Math.max(0, parseInt(chunkChoice, 10) || 0));
    targetChunk = chunks[cIdx];
    batchNum = cIdx + 1;
    totalBatches = chunks.length;
  }

  const mdContent = buildBatchMarkdownDocument(targetChunk, batchNum, totalBatches, includePrompt);
  await navigator.clipboard.writeText(mdContent);

  // Avança automaticamente o seletor para o próximo lote para facilitar cópias sequenciais!
  if (chunkChoice !== 'all' && chunks.length > 1) {
    const nextIdx = (parseInt(chunkChoice, 10) || 0) + 1;
    if (nextIdx < chunks.length) {
      selectCopyChunkIndex.value = String(nextIdx);
    }
  }

  showToast(
    `📋 Lote ${batchNum}/${totalBatches} (${targetChunk.length} questões) copiado para a área de transferência!`
  );
});

// 7. Botão: Sincronizar Questões Selecionadas com o App (Banco de Questões & Study Tracker)
document.getElementById('btn-sync-selected-to-app').addEventListener('click', async () => {
  const btn = document.getElementById('btn-sync-selected-to-app');
  btn.disabled = true;
  const fullQuestions = await fetchFullContentForSelectedQuestions(true);
  btn.disabled = false;

  if (!fullQuestions || fullQuestions.length === 0) return;
  showToast(`✅ ${fullQuestions.length} questões completas sincronizadas com o App!`);
});

// Inicializa status da aba Captura & Fila
refreshQbanklyStatusAndContext();

// Escuta atualizações em tempo real da fila, da questão ativa em /test e do progresso em lote
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') {
    if (changes.qbankly_current_live_question && changes.qbankly_current_live_question.newValue) {
      currentLiveTestQuestion = changes.qbankly_current_live_question.newValue;
      renderSessionQueueUI();
      updateBatchChunkOptions();
    }
    if (changes.qbankly_session_queue && Array.isArray(changes.qbankly_session_queue.newValue)) {
      sessionQueueItems = changes.qbankly_session_queue.newValue;
      sessionQueueItems.forEach((q) => {
        selectedQueueIds.add(String(q.internalQuestionId || q.qid));
      });
      renderSessionQueueUI();
      updateBatchChunkOptions();
    }
    if (changes.qbankly_auth_token && changes.qbankly_auth_token.newValue) {
      refreshQbanklyStatusAndContext();
    }
    if (changes.qbankly_batch_progress) {
      const prog = changes.qbankly_batch_progress.newValue;
      const progressBox = document.getElementById('batch-progress-box');
      if (prog && progressBox) {
        progressBox.style.display = 'block';
        document.getElementById('batch-progress-label').textContent = `Baixando QID ${prog.qid}...`;
        document.getElementById('batch-progress-pct').textContent = `${prog.current}/${prog.total}`;
        const pct = Math.round((prog.current / Math.max(1, prog.total)) * 100);
        document.getElementById('batch-progress-bar').style.width = `${pct}%`;
      }
    }
  }
});

// =========================================================================
// CONTROLE REMOTO PELO CELULAR (QR CODE) & INTEGRAÇÃO COM O HUB DO APP
// =========================================================================
let currentRemoteUrl = '';
let currentRemoteRoomId = '';

function loadPopupRemoteRoom(regenerate = false) {
  chrome.runtime.sendMessage({ type: 'GET_OR_CREATE_REMOTE_ROOM', regenerate }, (resp) => {
    if (!resp || !resp.success) return;
    currentRemoteRoomId = resp.roomId;
    currentRemoteUrl = resp.remoteUrl;

    const codeEl = document.getElementById('popup-room-code');
    if (codeEl) codeEl.textContent = resp.roomId;

    const qrImg = document.getElementById('popup-qr-img');
    if (qrImg) {
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=4&data=${encodeURIComponent(
        resp.remoteUrl
      )}`;
    }
  });

  chrome.storage.local.get(['qbankly_remote_mobile_connected'], (store) => {
    const statusEl = document.getElementById('popup-remote-status');
    if (statusEl) {
      statusEl.textContent = store.qbankly_remote_mobile_connected
        ? '🟢 Celular Conectado!'
        : '📡 Aguardando Scan QR';
      statusEl.style.color = store.qbankly_remote_mobile_connected ? '#059669' : '#2563eb';
    }
  });
}

loadPopupRemoteRoom(false);

const btnHeaderQr = document.getElementById('btn-header-qr-remote');
if (btnHeaderQr) {
  btnHeaderQr.addEventListener('click', () => {
    switchTab('cards');
    loadPopupRemoteRoom(false);
  });
}

const btnCopyRemoteLink = document.getElementById('btn-popup-copy-remote-link');
if (btnCopyRemoteLink) {
  btnCopyRemoteLink.addEventListener('click', () => {
    if (currentRemoteUrl) {
      navigator.clipboard.writeText(currentRemoteUrl);
      showToast('📋 Link do Controle Remoto copiado!');
    }
  });
}

const btnNewRoom = document.getElementById('btn-popup-new-room');
if (btnNewRoom) {
  btnNewRoom.addEventListener('click', () => {
    loadPopupRemoteRoom(true);
    showToast('🔄 Novo código de sala e QR Code gerados!');
  });
}

const btnShowQrOnPage = document.getElementById('btn-popup-show-qr-on-page');
if (btnShowQrOnPage) {
  btnShowQrOnPage.addEventListener('click', () => {
    enviarComandoAbaAtiva('abrir_qr_remoto');
    showToast('📷 QR Code exibido em destaque na aba do Q-Bank!');
  });
}

const btnOpenRemoteTab = document.getElementById('btn-popup-open-remote-tab');
if (btnOpenRemoteTab) {
  btnOpenRemoteTab.addEventListener('click', () => {
    if (currentRemoteUrl) {
      chrome.tabs.create({ url: currentRemoteUrl });
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.qbankly_remote_mobile_connected) {
    const connected = Boolean(changes.qbankly_remote_mobile_connected.newValue);
    const statusEl = document.getElementById('popup-remote-status');
    if (statusEl) {
      statusEl.textContent = connected ? '🟢 Celular Conectado!' : '📡 Aguardando Scan QR';
      statusEl.style.color = connected ? '#059669' : '#2563eb';
    }
  }
});

const btnOpenHub = document.getElementById('btn-open-flashcards-hub');
if (btnOpenHub) {
  btnOpenHub.addEventListener('click', () => {
    chrome.storage.local.get(['last_connected_app_url'], (res) => {
      const baseUrl = res.last_connected_app_url
        ? new URL(res.last_connected_app_url).origin
        : 'https://ais-pre-uyia7fsfo4ccgjhz6kzehy-425901999385.us-east1.run.app';
      chrome.tabs.create({ url: baseUrl + '/flashcards' });
    });
  });
}

const btnOpenQuestionsHub = document.getElementById('btn-open-questions-hub');
if (btnOpenQuestionsHub) {
  btnOpenQuestionsHub.addEventListener('click', () => {
    chrome.storage.local.get(['last_connected_app_url'], (res) => {
      const baseUrl = res.last_connected_app_url
        ? new URL(res.last_connected_app_url).origin
        : 'https://ais-pre-uyia7fsfo4ccgjhz6kzehy-425901999385.us-east1.run.app';
      chrome.tabs.create({ url: baseUrl + '/questions' });
    });
  });
}

const inputTargetQBank = document.getElementById('target-qbank-name');
const checkAutoSync = document.getElementById('auto-sync-all-questions');

if (inputTargetQBank && checkAutoSync) {
  chrome.storage.local.get(['target_qbank_name', 'auto_sync_all_questions'], (res) => {
    if (res.target_qbank_name) inputTargetQBank.value = res.target_qbank_name;
    if (res.auto_sync_all_questions !== undefined)
      checkAutoSync.checked = Boolean(res.auto_sync_all_questions);
  });

  inputTargetQBank.addEventListener('input', () => {
    chrome.storage.local.set({
      target_qbank_name: inputTargetQBank.value.trim() || 'Qbankly Step 2 CK'
    });
  });

  checkAutoSync.addEventListener('change', () => {
    chrome.storage.local.set({ auto_sync_all_questions: checkAutoSync.checked });
  });
}

// =========================================================================
// LIMPEZA VISUAL NA PÁGINA DO Q-BANK (NOTIFICAÇÕES, AVISOS & FLUTUANTES)
// =========================================================================
const btnHeaderCleanUi = document.getElementById('btn-header-clean-ui');
const cleanUiStatusBadge = document.getElementById('clean-ui-status-badge');
const cleanUiGranularList = document.getElementById('clean-ui-granular-list');
const chkHideAllFloating = document.getElementById('chk-hide-all-floating');
const chkHideNotifications = document.getElementById('chk-hide-notifications');
const chkHideSideDrawer = document.getElementById('chk-hide-side-drawer');
const chkHideTtsBar = document.getElementById('chk-hide-tts-bar');
const chkHideTtsHighlights = document.getElementById('chk-hide-tts-highlights');
const chkMuteVoiceFeedback = document.getElementById('chk-mute-voice-feedback');
const btnClearFloatingNow = document.getElementById('btn-clear-floating-now');

const CLEAN_UI_STORAGE_KEYS = [
  'ocultarTodosFlutuantes',
  'ocultarNotificacoes',
  'ocultarBotoesFlutuantes',
  'ocultarBarraTtsFlutuante',
  'ocultarDestaquesTts',
  'silenciarAvisosSonoros'
];

function updateCleanUiVisualIndicators(state) {
  const isAll = Boolean(state.ocultarTodosFlutuantes);
  const activeCount = [
    state.ocultarNotificacoes,
    state.ocultarBotoesFlutuantes,
    state.ocultarBarraTtsFlutuante,
    state.ocultarDestaquesTts,
    state.silenciarAvisosSonoros
  ].filter(Boolean).length;

  if (btnHeaderCleanUi) {
    if (isAll) {
      btnHeaderCleanUi.textContent = '🧹 Oculto';
      btnHeaderCleanUi.style.background = 'rgba(239,68,68,0.35)';
      btnHeaderCleanUi.style.borderColor = 'rgba(248,113,113,0.75)';
    } else if (activeCount > 0) {
      btnHeaderCleanUi.textContent = `🧹 (${activeCount})`;
      btnHeaderCleanUi.style.background = 'rgba(245,158,11,0.3)';
      btnHeaderCleanUi.style.borderColor = 'rgba(251,191,36,0.65)';
    } else {
      btnHeaderCleanUi.textContent = '🧹 Tela';
      btnHeaderCleanUi.style.background = 'rgba(255,255,255,0.15)';
      btnHeaderCleanUi.style.borderColor = 'rgba(255,255,255,0.25)';
    }
  }

  if (cleanUiStatusBadge) {
    if (isAll) {
      cleanUiStatusBadge.textContent = 'Tudo Oculto';
      cleanUiStatusBadge.style.color = '#dc2626';
    } else if (activeCount > 0) {
      cleanUiStatusBadge.textContent = `${activeCount} filtro(s) ativo(s)`;
      cleanUiStatusBadge.style.color = '#d97706';
    } else {
      cleanUiStatusBadge.textContent = 'Padrão (Visível)';
      cleanUiStatusBadge.style.color = '#64748b';
    }
  }

  if (cleanUiGranularList) {
    cleanUiGranularList.style.opacity = isAll ? '0.55' : '1';
  }
}

function readCleanUiStateFromDom() {
  return {
    ocultarTodosFlutuantes: Boolean(chkHideAllFloating && chkHideAllFloating.checked),
    ocultarNotificacoes: Boolean(chkHideNotifications && chkHideNotifications.checked),
    ocultarBotoesFlutuantes: Boolean(chkHideSideDrawer && chkHideSideDrawer.checked),
    ocultarBarraTtsFlutuante: Boolean(chkHideTtsBar && chkHideTtsBar.checked),
    ocultarDestaquesTts: Boolean(chkHideTtsHighlights && chkHideTtsHighlights.checked),
    silenciarAvisosSonoros: Boolean(chkMuteVoiceFeedback && chkMuteVoiceFeedback.checked)
  };
}

function applyCleanUiStateToDom(store) {
  if (chkHideAllFloating && store.ocultarTodosFlutuantes !== undefined) {
    chkHideAllFloating.checked = Boolean(store.ocultarTodosFlutuantes);
  }
  if (chkHideNotifications && store.ocultarNotificacoes !== undefined) {
    chkHideNotifications.checked = Boolean(store.ocultarNotificacoes);
  }
  if (chkHideSideDrawer && store.ocultarBotoesFlutuantes !== undefined) {
    chkHideSideDrawer.checked = Boolean(store.ocultarBotoesFlutuantes);
  }
  if (chkHideTtsBar && store.ocultarBarraTtsFlutuante !== undefined) {
    chkHideTtsBar.checked = Boolean(store.ocultarBarraTtsFlutuante);
  }
  if (chkHideTtsHighlights && store.ocultarDestaquesTts !== undefined) {
    chkHideTtsHighlights.checked = Boolean(store.ocultarDestaquesTts);
  }
  if (chkMuteVoiceFeedback && store.silenciarAvisosSonoros !== undefined) {
    chkMuteVoiceFeedback.checked = Boolean(store.silenciarAvisosSonoros);
  }
  updateCleanUiVisualIndicators(readCleanUiStateFromDom());
}

function sendClearFloatingToActiveTab() {
  chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
    if (activeTabs && activeTabs[0] && activeTabs[0].id) {
      chrome.tabs.sendMessage(
        activeTabs[0].id,
        { type: 'CLEAR_PAGE_FLOATING_ELEMENTS' },
        () => {
          void chrome.runtime.lastError;
        }
      );
    }
  });
}

chrome.storage.local.get(CLEAN_UI_STORAGE_KEYS, (store) => {
  applyCleanUiStateToDom(store || {});
});

[
  chkHideAllFloating,
  chkHideNotifications,
  chkHideSideDrawer,
  chkHideTtsBar,
  chkHideTtsHighlights,
  chkMuteVoiceFeedback
].forEach((chk) => {
  if (!chk) return;
  chk.addEventListener('change', () => {
    const nextState = readCleanUiStateFromDom();
    chrome.storage.local.set(nextState, () => {
      updateCleanUiVisualIndicators(nextState);
      if (chk === chkHideAllFloating && nextState.ocultarTodosFlutuantes) {
        sendClearFloatingToActiveTab();
        showToast('🧹 Modo Silencioso Total ativado na aba do Q-Bank!');
      } else if (chk === chkHideAllFloating && !nextState.ocultarTodosFlutuantes) {
        showToast('👁️ Elementos da extensão restaurados conforme filtros.');
      }
    });
  });
});

if (btnHeaderCleanUi) {
  btnHeaderCleanUi.addEventListener('click', () => {
    const current = readCleanUiStateFromDom();
    const nextVal = !current.ocultarTodosFlutuantes;
    if (chkHideAllFloating) chkHideAllFloating.checked = nextVal;
    const nextState = { ...current, ocultarTodosFlutuantes: nextVal };
    chrome.storage.local.set({ ocultarTodosFlutuantes: nextVal }, () => {
      updateCleanUiVisualIndicators(nextState);
      if (nextVal) {
        sendClearFloatingToActiveTab();
        showToast('🧹 Notificações, avisos e flutuantes ocultados na página!');
      } else {
        showToast('👁️ Elementos na tela do Q-Bank restaurados!');
      }
    });
  });
}

if (btnClearFloatingNow) {
  btnClearFloatingNow.addEventListener('click', () => {
    sendClearFloatingToActiveTab();
    showToast('🧹 Avisos, toasts e modais limpos da tela atual!');
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const hasCleanChange = CLEAN_UI_STORAGE_KEYS.some((k) => Boolean(changes[k]));
  if (hasCleanChange) {
    chrome.storage.local.get(CLEAN_UI_STORAGE_KEYS, (store) => {
      applyCleanUiStateToDom(store || {});
    });
  }
});

// --- Som do Pacer (Web Audio API) ---
let soundEnabled = true;
let audioCtx = null;
function playBeep(freq = 880, duration = 0.3) {
  if (!soundEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.3, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch (e) {}
}

const btnSoundToggle = document.getElementById('btn-sound-toggle');
btnSoundToggle.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  btnSoundToggle.textContent = soundEnabled ? '🔊 Som' : '🔇 Mudo';
  chrome.storage.local.get(['pacer_state'], function (res) {
    let st = res.pacer_state || {};
    st.soundEnabled = soundEnabled;
    chrome.storage.local.set({ pacer_state: st });
  });
});

// =========================================================================
// PACER STATE MACHINE (Clássico, Adaptativo e Sessões Pomodoro)
// =========================================================================
let pacerState = {
  isActive: false,
  isPaused: false,
  isFinished: false,
  mode: 'tradicional',
  totalQ: 40,
  targetTimeSeconds: 90,
  triggerMode: 'both',
  currentQ: 1,
  currentQuestionTime: 0,
  completedQuestionsTime: [],
  soundEnabled: true,
  studyMin: 50,
  restMin: 10,
  cyclesTotal: 4,
  currentCycle: 1,
  phase: 'study',
  cycleTimeLeft: 50 * 60,
  studyTimeTotal: 50 * 4 * 60,
  studyTimeElapsed: 0,
  restTimeTotal: 10 * 4 * 60,
  restTimeElapsed: 0
};

function formatTime(sec) {
  const s = Math.abs(sec) % 60;
  const m = Math.floor(Math.abs(sec) / 60);
  const sign = sec < 0 ? '-' : '';
  return sign + m + ':' + (s < 10 ? '0' : '') + s;
}

const btnModeTradicional = document.getElementById('btn-mode-tradicional');
const btnModeAdaptativo = document.getElementById('btn-mode-adaptativo');
const btnModeSessoes = document.getElementById('btn-mode-sessoes');
const boxPomodoroConfig = document.getElementById('box-pomodoro-config');

function setPacerMode(newMode) {
  pacerState.mode = newMode;
  btnModeTradicional.classList.toggle('active', newMode === 'tradicional');
  btnModeAdaptativo.classList.toggle('active', newMode === 'adaptativo');
  btnModeSessoes.classList.toggle('active', newMode === 'sessoes');
  boxPomodoroConfig.style.display = newMode === 'sessoes' ? 'block' : 'none';
}

btnModeTradicional.addEventListener('click', () => setPacerMode('tradicional'));
btnModeAdaptativo.addEventListener('click', () => setPacerMode('adaptativo'));
btnModeSessoes.addEventListener('click', () => setPacerMode('sessoes'));

const inputTotalQ = document.getElementById('p-cfg-total-q');
const inputTargetS = document.getElementById('p-cfg-target-s');
const previewTotal = document.getElementById('p-cfg-total-preview');
const inputStudyMin = document.getElementById('p-cfg-study-min');
const inputRestMin = document.getElementById('p-cfg-rest-min');
const inputCycles = document.getElementById('p-cfg-cycles');
const previewPomodoro = document.getElementById('p-cfg-pomodoro-total');

function updateFormPreviews() {
  const tq = Math.max(1, parseInt(inputTotalQ.value) || 40);
  const ts = Math.max(1, parseInt(inputTargetS.value) || 90);
  previewTotal.textContent = formatTime(tq * ts);

  const sMin = Math.max(1, parseInt(inputStudyMin.value) || 50);
  const rMin = Math.max(1, parseInt(inputRestMin.value) || 10);
  const cyc = Math.max(1, parseInt(inputCycles.value) || 4);
  const totalPomSec = (sMin + rMin) * cyc * 60;
  const hours = Math.floor(totalPomSec / 3600);
  const mins = Math.floor((totalPomSec % 3600) / 60);
  previewPomodoro.textContent = hours + 'h ' + (mins < 10 ? '0' : '') + mins + 'm';
}

inputTotalQ.addEventListener('input', updateFormPreviews);
inputTargetS.addEventListener('input', updateFormPreviews);
inputStudyMin.addEventListener('input', updateFormPreviews);
inputRestMin.addEventListener('input', updateFormPreviews);
inputCycles.addEventListener('input', updateFormPreviews);
updateFormPreviews();

function abrirPacerNoSite() {
  const siteUrl = 'https://ais-dev-uyia7fsfo4ccgjhz6kzehy-425901999385.us-east1.run.app/pacer';
  chrome.tabs.create({ url: siteUrl });
}
document.getElementById('btn-abrir-site-pacer').addEventListener('click', abrirPacerNoSite);
document.getElementById('link-abrir-site-sync').addEventListener('click', (e) => {
  e.preventDefault();
  abrirPacerNoSite();
});

document.getElementById('btn-iniciar-sessao').addEventListener('click', () => {
  const tq = Math.max(1, parseInt(inputTotalQ.value) || 40);
  const ts = Math.max(1, parseInt(inputTargetS.value) || 90);
  const sMin = Math.max(1, parseInt(inputStudyMin.value) || 50);
  const rMin = Math.max(1, parseInt(inputRestMin.value) || 10);
  const cyc = Math.max(1, parseInt(inputCycles.value) || 4);

  pacerState.isActive = true;
  pacerState.isPaused = false;
  pacerState.isFinished = false;
  pacerState.totalQ = tq;
  pacerState.targetTimeSeconds = ts;
  pacerState.triggerMode = document.getElementById('p-cfg-trigger-mode').value;
  pacerState.currentQ = 1;
  pacerState.currentQuestionTime = 0;
  pacerState.completedQuestionsTime = [];

  pacerState.studyMin = sMin;
  pacerState.restMin = rMin;
  pacerState.cyclesTotal = cyc;
  pacerState.currentCycle = 1;
  pacerState.phase = 'study';
  pacerState.cycleTimeLeft = sMin * 60;
  pacerState.studyTimeTotal = sMin * cyc * 60;
  pacerState.studyTimeElapsed = 0;
  pacerState.restTimeTotal = rMin * cyc * 60;
  pacerState.restTimeElapsed = 0;

  salvarPacerState();
  renderPacerActive();
  playBeep(880, 0.4);
});

function pacerAvancar() {
  if (!pacerState.isActive) return;
  pacerState.completedQuestionsTime.push(Math.max(1, pacerState.currentQuestionTime));
  pacerState.currentQuestionTime = 0;

  if (pacerState.currentQ < pacerState.totalQ) {
    pacerState.currentQ += 1;
    playBeep(880, 0.2);
  } else {
    pacerState.isActive = false;
    pacerState.isFinished = true;
    playBeep(1040, 0.6);
  }
  salvarPacerState();
  renderPacerActive();
}

function pacerVoltar() {
  if (!pacerState.isActive) return;
  if (pacerState.currentQ > 1) {
    pacerState.currentQ -= 1;
    if (pacerState.completedQuestionsTime.length > 0) {
      pacerState.currentQuestionTime = pacerState.completedQuestionsTime.pop();
    } else {
      pacerState.currentQuestionTime = 0;
    }
    salvarPacerState();
    renderPacerActive();
  }
}

function pacerTogglePause() {
  if (!pacerState.isActive) return;
  pacerState.isPaused = !pacerState.isPaused;
  salvarPacerState();
  renderPacerActive();
}

function pacerParar() {
  pacerState.isActive = false;
  pacerState.isPaused = false;
  pacerState.isFinished = false;
  pacerState.currentQ = 1;
  pacerState.currentQuestionTime = 0;
  pacerState.completedQuestionsTime = [];
  pacerState.phase = 'study';
  pacerState.currentCycle = 1;
  pacerState.cycleTimeLeft = pacerState.studyMin * 60;
  pacerState.studyTimeElapsed = 0;
  pacerState.restTimeElapsed = 0;
  salvarPacerState();
  renderPacerActive();
}

function pacerZerarTempoAcumulado() {
  if (!pacerState.isActive) return;
  pacerState.completedQuestionsTime = pacerState.completedQuestionsTime.map(
    () => pacerState.targetTimeSeconds
  );
  pacerState.currentQuestionTime = 0;
  salvarPacerState();
  renderPacerActive();
  playBeep(880, 0.15);
}

document.getElementById('btn-pacer-next').addEventListener('click', pacerAvancar);
document.getElementById('btn-pacer-prev').addEventListener('click', pacerVoltar);
document.getElementById('btn-pacer-pause').addEventListener('click', pacerTogglePause);
document.getElementById('btn-pacer-stop').addEventListener('click', pacerParar);
document.getElementById('btn-zerar-acumulado').addEventListener('click', pacerZerarTempoAcumulado);

document.getElementById('btn-cycle-pause-extra').addEventListener('click', () => {
  if (!pacerState.isActive || pacerState.mode !== 'sessoes') return;
  if (pacerState.phase === 'study') {
    pacerState.phase = 'rest';
    pacerState.cycleTimeLeft = pacerState.restMin * 60;
  } else {
    pacerState.phase = 'study';
    pacerState.cycleTimeLeft = pacerState.studyMin * 60;
  }
  salvarPacerState();
  renderPacerActive();
});

setInterval(() => {
  if (!pacerState.isActive || pacerState.isPaused) return;

  pacerState.currentQuestionTime += 1;

  if (pacerState.mode === 'sessoes') {
    pacerState.cycleTimeLeft -= 1;
    if (pacerState.phase === 'study') pacerState.studyTimeElapsed += 1;
    else pacerState.restTimeElapsed += 1;

    if (pacerState.cycleTimeLeft <= 0) {
      if (pacerState.phase === 'study') {
        pacerState.phase = 'rest';
        pacerState.cycleTimeLeft = pacerState.restMin * 60;
        playBeep(659, 0.5);
      } else {
        pacerState.phase = 'study';
        pacerState.currentCycle = Math.min(pacerState.cyclesTotal, pacerState.currentCycle + 1);
        pacerState.cycleTimeLeft = pacerState.studyMin * 60;
        playBeep(880, 0.5);
      }
    }
  }

  const target = pacerState.targetTimeSeconds;
  const completedCount = pacerState.completedQuestionsTime.length;
  const completedTotal = pacerState.completedQuestionsTime.reduce((a, b) => a + b, 0);
  const globalElapsed = completedTotal + pacerState.currentQuestionTime;
  const totalTarget = pacerState.totalQ * target;
  const remainingQuestions = Math.max(0, pacerState.totalQ - completedCount);
  const realtimeRemainingTarget = totalTarget - globalElapsed;
  const requiredPace =
    remainingQuestions > 0 && realtimeRemainingTarget > 0
      ? Math.floor(realtimeRemainingTarget / remainingQuestions)
      : target;
  const effectiveTarget =
    pacerState.mode === 'adaptativo' && requiredPace < target && requiredPace > 0
      ? requiredPace
      : target;

  if (pacerState.currentQuestionTime === effectiveTarget) {
    playBeep(880, 0.4);
  }

  renderPacerActive();
  salvarPacerState();
}, 1000);

function renderPacerActive() {
  const viewConfig = document.getElementById('pacer-view-config');
  const viewActive = document.getElementById('pacer-view-active');

  if (!pacerState.isActive && !pacerState.isFinished) {
    viewConfig.style.display = 'flex';
    viewActive.style.display = 'none';
    return;
  }

  viewConfig.style.display = 'none';
  viewActive.style.display = 'flex';

  const pomodoroBanner = document.getElementById('active-pomodoro-banner');
  if (pacerState.mode === 'sessoes') {
    pomodoroBanner.style.display = 'flex';
    pomodoroBanner.className =
      'cycle-active-card ' + (pacerState.phase === 'study' ? 'cycle-study' : 'cycle-rest');
    document.getElementById('cycle-icon-display').textContent =
      pacerState.phase === 'study' ? '📖' : '☕';
    document.getElementById('cycle-phase-label').textContent =
      (pacerState.phase === 'study' ? 'Estudo' : 'Descanso') +
      ' • Ciclo ' +
      pacerState.currentCycle +
      ' de ' +
      pacerState.cyclesTotal;
    document.getElementById('cycle-timer-display').textContent = formatTime(
      pacerState.cycleTimeLeft
    );

    const totalRemSec = Math.max(
      0,
      pacerState.studyTimeTotal -
        pacerState.studyTimeElapsed +
        (pacerState.restTimeTotal - pacerState.restTimeElapsed)
    );
    const remH = Math.floor(totalRemSec / 3600);
    const remM = Math.floor((totalRemSec % 3600) / 60);
    document.getElementById('cycle-total-rem').textContent =
      remH + 'h ' + (remM < 10 ? '0' : '') + remM + 'm';
  } else {
    pomodoroBanner.style.display = 'none';
  }

  const completedCount = pacerState.completedQuestionsTime.length;
  const completedTotal = pacerState.completedQuestionsTime.reduce((a, b) => a + b, 0);
  const globalElapsed = completedTotal + pacerState.currentQuestionTime;
  const totalTarget = pacerState.totalQ * pacerState.targetTimeSeconds;
  const remainingQuestions = Math.max(0, pacerState.totalQ - completedCount);
  const realtimeRemainingTarget = totalTarget - globalElapsed;
  const requiredPace =
    remainingQuestions > 0 && realtimeRemainingTarget > 0
      ? Math.floor(realtimeRemainingTarget / remainingQuestions)
      : pacerState.targetTimeSeconds;
  const effectiveTarget =
    pacerState.mode === 'adaptativo' &&
    requiredPace < pacerState.targetTimeSeconds &&
    requiredPace > 0
      ? requiredPace
      : pacerState.targetTimeSeconds;

  document.getElementById('q-counter-text').textContent =
    'Questão ' + pacerState.currentQ + ' de ' + pacerState.totalQ;
  const qTimer = document.getElementById('q-timer-display');
  qTimer.textContent = formatTime(pacerState.currentQuestionTime);
  qTimer.classList.toggle('q-timer-overtime', pacerState.currentQuestionTime >= effectiveTarget);

  document.getElementById('q-alarm-label').textContent = 'Alarme em ' + formatTime(effectiveTarget);

  const adaptiveBadge = document.getElementById('q-adaptive-badge');
  adaptiveBadge.style.display =
    pacerState.mode === 'adaptativo' && effectiveTarget < pacerState.targetTimeSeconds
      ? 'inline-block'
      : 'none';

  const pausedBadge = document.getElementById('q-paused-badge');
  pausedBadge.style.display = pacerState.isPaused ? 'inline-block' : 'none';

  const avgPace = completedCount > 0 ? Math.round(completedTotal / completedCount) : 0;
  document.getElementById('stat-avg-pace').textContent =
    completedCount > 0 ? formatTime(avgPace) : '--:--';
  document.getElementById('stat-req-pace').textContent = formatTime(requiredPace);
  document.getElementById('stat-req-sub').textContent =
    'Para as ' + remainingQuestions + ' restantes';

  const globalDiff = pacerState.currentQ * pacerState.targetTimeSeconds - globalElapsed;
  const banner = document.getElementById('global-pace-banner');
  const isAhead = globalDiff >= 0;
  banner.className = 'global-pace-banner ' + (isAhead ? 'pace-ahead' : 'pace-behind');
  document.getElementById('pace-banner-val').textContent =
    (isAhead ? 'Adiantado em ' : 'Atrasado em ') + formatTime(Math.abs(globalDiff));
  document.getElementById('pacer-total-elapsed-text').textContent =
    'Decorrido: ' + formatTime(globalElapsed);

  document.getElementById('btn-pacer-pause').textContent = pacerState.isPaused
    ? '▶️ Retomar'
    : '⏸️ Pausar';
}

function salvarPacerState() {
  chrome.storage.local.set({ pacer_state: pacerState });
}

function carregarPacerState() {
  chrome.storage.local.get(['pacer_state'], function (res) {
    if (res.pacer_state) {
      pacerState = Object.assign(pacerState, res.pacer_state);
      soundEnabled = pacerState.soundEnabled !== false;
      btnSoundToggle.textContent = soundEnabled ? '🔊 Som' : '🔇 Mudo';
      setPacerMode(pacerState.mode || 'tradicional');
      if (pacerState.isActive) {
        renderPacerActive();
      }
    }
  });
}
carregarPacerState();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.pacer_state && changes.pacer_state.newValue) {
    pacerState = Object.assign(pacerState, changes.pacer_state.newValue);
    renderPacerActive();
  }
});

// =========================================================================
// VOZ, LEITURA E BOTÕES DE AÇÃO
// =========================================================================
function enviarComandoAbaAtiva(cmd) {
  chrome.tabs.query({ active: true, currentWindow: true }, function (activeTabs) {
    if (activeTabs && activeTabs[0]) {
      chrome.tabs.sendMessage(activeTabs[0].id, { comando: cmd });
    }
  });
}

document.querySelectorAll('[data-cmd]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const cmd = btn.getAttribute('data-cmd');
    if (cmd) enviarComandoAbaAtiva(cmd);
  });
});

const micStatusPill = document.getElementById('mic-status-pill');
document.getElementById('btn-mic-on').addEventListener('click', () => {
  enviarComandoAbaAtiva('ativar_mic');
  micStatusPill.textContent = 'Ligado';
  micStatusPill.style.color = '#059669';
});
document.getElementById('btn-mic-off').addEventListener('click', () => {
  enviarComandoAbaAtiva('desativar_mic');
  micStatusPill.textContent = 'Desligado';
  micStatusPill.style.color = '#dc2626';
});

const voiceSelect = document.getElementById('voice-select');
const showAllVoices = document.getElementById('show-all-voices');
const voiceSpeed = document.getElementById('voice-speed');
const speedVal = document.getElementById('speed-val');
const autoRead = document.getElementById('auto-read');

function popularVozes() {
  const vozes = window.speechSynthesis.getVoices();
  voiceSelect.innerHTML = '<option value="default">Padrão Neural do Sistema</option>';
  const mostrarTodas = showAllVoices.checked;

  vozes.forEach((voz) => {
    const isEnglish = voz.lang.includes('en');
    const isPortuguese = voz.lang.includes('pt');
    if (mostrarTodas || isEnglish || isPortuguese) {
      const opt = document.createElement('option');
      opt.value = voz.name;
      opt.textContent = voz.name + ' (' + voz.lang + ')';
      voiceSelect.appendChild(opt);
    }
  });
}

popularVozes();
if (window.speechSynthesis.onvoiceschanged !== undefined) {
  window.speechSynthesis.onvoiceschanged = popularVozes;
}
showAllVoices.addEventListener('change', popularVozes);

voiceSpeed.addEventListener('input', () => {
  speedVal.textContent = voiceSpeed.value + 'x';
});

chrome.storage.local.get(
  [
    'cmdLer',
    'cmdRepEnunciado',
    'cmdRepAlt',
    'cmdExplicacao',
    'cmdObjetivo',
    'cmdProx',
    'cmdAnt',
    'cmdSubmit',
    'cmdParar',
    'cmdSel',
    'kbProx',
    'kbAnt',
    'kbSubmit',
    'kbLer',
    'kbRepEnunciado',
    'kbRepAlt',
    'kbExp',
    'kbObj',
    'kbPlay',
    'kbStop',
    'kbPrevPhrase',
    'kbNextPhrase',
    'vozEscolhida',
    'velocidadeVoz',
    'autoRead',
    'showAllVoices'
  ],
  function (res) {
    if (res.cmdLer) document.getElementById('cmd-ler').value = res.cmdLer;
    if (res.cmdRepEnunciado) document.getElementById('cmd-rep-enunciado').value = res.cmdRepEnunciado;
    if (res.cmdRepAlt) document.getElementById('cmd-rep-alt').value = res.cmdRepAlt;
    if (res.cmdExplicacao) document.getElementById('cmd-exp').value = res.cmdExplicacao;
    if (res.cmdObjetivo) document.getElementById('cmd-obj').value = res.cmdObjetivo;
    if (res.cmdProx) document.getElementById('cmd-prox').value = res.cmdProx;
    if (res.cmdAnt) document.getElementById('cmd-ant').value = res.cmdAnt;
    if (res.cmdSubmit) document.getElementById('cmd-submit').value = res.cmdSubmit;
    if (res.cmdParar) document.getElementById('cmd-parar').value = res.cmdParar;
    if (res.cmdSel) document.getElementById('cmd-sel').value = res.cmdSel;

    if (res.kbProx) document.getElementById('kb-prox').value = res.kbProx;
    if (res.kbAnt) document.getElementById('kb-ant').value = res.kbAnt;
    if (res.kbSubmit) document.getElementById('kb-submit').value = res.kbSubmit;
    if (res.kbLer) document.getElementById('kb-ler').value = res.kbLer;
    if (res.kbRepEnunciado) document.getElementById('kb-rep-enunciado').value = res.kbRepEnunciado;
    if (res.kbRepAlt) document.getElementById('kb-rep-alt').value = res.kbRepAlt;
    if (res.kbExp) document.getElementById('kb-exp').value = res.kbExp;
    if (res.kbObj) document.getElementById('kb-obj').value = res.kbObj;
    if (res.kbPlay) document.getElementById('kb-play').value = res.kbPlay;
    if (res.kbStop) document.getElementById('kb-stop').value = res.kbStop;
    if (res.kbPrevPhrase) document.getElementById('kb-prev-phrase').value = res.kbPrevPhrase;
    if (res.kbNextPhrase) document.getElementById('kb-next-phrase').value = res.kbNextPhrase;

    if (res.velocidadeVoz) {
      voiceSpeed.value = res.velocidadeVoz;
      speedVal.textContent = res.velocidadeVoz + 'x';
    }
    if (res.autoRead !== undefined) autoRead.checked = res.autoRead;
    if (res.showAllVoices !== undefined) {
      showAllVoices.checked = res.showAllVoices;
      popularVozes();
    }
    if (res.vozEscolhida) {
      setTimeout(() => {
        voiceSelect.value = res.vozEscolhida;
      }, 200);
    }
  }
);

document.getElementById('btn-salvar').addEventListener('click', () => {
  const payload = {
    cmdLer: document.getElementById('cmd-ler').value,
    cmdRepEnunciado: document.getElementById('cmd-rep-enunciado').value,
    cmdRepAlt: document.getElementById('cmd-rep-alt').value,
    cmdExplicacao: document.getElementById('cmd-exp').value,
    cmdObjetivo: document.getElementById('cmd-obj').value,
    cmdProx: document.getElementById('cmd-prox').value,
    cmdAnt: document.getElementById('cmd-ant').value,
    cmdSubmit: document.getElementById('cmd-submit').value,
    cmdParar: document.getElementById('cmd-parar').value,
    cmdSel: document.getElementById('cmd-sel').value,

    kbProx: document.getElementById('kb-prox').value,
    kbAnt: document.getElementById('kb-ant').value,
    kbSubmit: document.getElementById('kb-submit').value,
    kbLer: document.getElementById('kb-ler').value,
    kbRepEnunciado: document.getElementById('kb-rep-enunciado').value,
    kbRepAlt: document.getElementById('kb-rep-alt').value,
    kbExp: document.getElementById('kb-exp').value,
    kbObj: document.getElementById('kb-obj').value,
    kbPlay: document.getElementById('kb-play').value,
    kbStop: document.getElementById('kb-stop').value,
    kbPrevPhrase: document.getElementById('kb-prev-phrase').value,
    kbNextPhrase: document.getElementById('kb-next-phrase').value,

    vozEscolhida: voiceSelect.value,
    velocidadeVoz: parseFloat(voiceSpeed.value) || 1.1,
    autoRead: autoRead.checked,
    showAllVoices: showAllVoices.checked
  };

  chrome.storage.local.set(payload, () => {
    showToast('💾 Preferências salvas com sucesso!');
  });
});

document.getElementById('btn-reset-shortcuts').addEventListener('click', () => {
  document.getElementById('kb-prox').value = 'alt+n';
  document.getElementById('kb-ant').value = 'alt+b';
  document.getElementById('kb-submit').value = 'alt+enter';
  document.getElementById('kb-ler').value = 'alt+l';
  document.getElementById('kb-rep-enunciado').value = 'alt+e';
  document.getElementById('kb-rep-alt').value = 'alt+a';
  document.getElementById('kb-exp').value = 'alt+x';
  document.getElementById('kb-obj').value = 'alt+o';
  document.getElementById('kb-play').value = 'alt+p';
  document.getElementById('kb-stop').value = 'alt+s';
  document.getElementById('kb-prev-phrase').value = 'alt+arrowleft';
  document.getElementById('kb-next-phrase').value = 'alt+arrowright';
});