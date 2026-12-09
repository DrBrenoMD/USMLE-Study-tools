// =========================================================================
// Background Service Worker - Assistente Q-Bank, Pacer & Qbankly Automator v3.1
// =========================================================================

const DEFAULT_PUBLIC_APP_ORIGIN = 'https://usmle-study-tools.vercel.app';
const DEFAULT_DEV_APP_ORIGIN =
  'https://ais-dev-uyia7fsfo4ccgjhz6kzehy-425901999385.us-east1.run.app';

function isQBankDomain(urlOrOrigin) {
  if (!urlOrOrigin || typeof urlOrOrigin !== 'string') return false;
  const lower = urlOrOrigin.toLowerCase();
  return (
    lower.includes('qbankly.app') ||
    lower.includes('uworld.com') ||
    lower.includes('amboss.com')
  );
}

function isAiStudioVirtualDomain(urlOrOrigin) {
  if (!urlOrOrigin || typeof urlOrOrigin !== 'string') return false;
  const lower = urlOrOrigin.toLowerCase();
  return lower.includes('.run.app') || lower.includes('aistudio.google.com');
}

function getCleanAppOrigin(candidateUrl, allowLocalhost = true) {
  if (!candidateUrl || typeof candidateUrl !== 'string') return DEFAULT_PUBLIC_APP_ORIGIN;
  try {
    const u = new URL(candidateUrl);
    if (isQBankDomain(u.origin) || isQBankDomain(u.hostname)) {
      return DEFAULT_PUBLIC_APP_ORIGIN;
    }
    if (!allowLocalhost) {
      if (
        u.hostname === 'localhost' ||
        u.hostname === '127.0.0.1' ||
        isAiStudioVirtualDomain(u.origin)
      ) {
        return DEFAULT_PUBLIC_APP_ORIGIN;
      }
    }
    return u.origin;
  } catch (e) {
    return DEFAULT_PUBLIC_APP_ORIGIN;
  }
}

// Limpa imediatamente qualquer URL do Qbankly ou container virtual do AI Studio que tenha sido salva como URL do QR Code
// Também limpa o cache legado (sem namespace) que podia misturar internalQuestionId com qid/title entre questões diferentes.
const QUESTION_CACHE_STORAGE_KEY = 'qbankly_api_question_cache_v2';

chrome.storage.local.remove(['qbankly_api_question_cache']);

chrome.storage.local.get(['last_connected_app_url', 'qbankly_remote_app_origin'], (store) => {
  const fix = {};
  if (store.last_connected_app_url && isQBankDomain(store.last_connected_app_url)) {
    fix.last_connected_app_url = DEFAULT_PUBLIC_APP_ORIGIN;
  }
  if (
    store.qbankly_remote_app_origin &&
    (isQBankDomain(store.qbankly_remote_app_origin) ||
      isAiStudioVirtualDomain(store.qbankly_remote_app_origin))
  ) {
    fix.qbankly_remote_app_origin = DEFAULT_PUBLIC_APP_ORIGIN;
  }
  if (Object.keys(fix).length > 0) {
    chrome.storage.local.set(fix);
  }
});

// Fila de serialização para evitar race conditions em leituras/escritas simultâneas no chrome.storage.local
let __storageOpQueue = Promise.resolve();
function enqueueStorageOp(taskFn) {
  const next = __storageOpQueue.then(taskFn, taskFn);
  __storageOpQueue = next.catch(() => {});
  return next;
}

function isRealQuestionId(val) {
  if (val === undefined || val === null) return false;
  const s = String(val).trim();
  return Boolean(s && !s.startsWith('Q-') && s !== 'null' && s !== 'undefined' && s !== '0');
}

function areSameQuestion(q1, q2) {
  if (!q1 || !q2) return false;
  const int1 = isRealQuestionId(q1.internalQuestionId) ? String(q1.internalQuestionId).trim() : '';
  const int2 = isRealQuestionId(q2.internalQuestionId) ? String(q2.internalQuestionId).trim() : '';
  const qid1 = isRealQuestionId(q1.qid) ? String(q1.qid).trim() : '';
  const qid2 = isRealQuestionId(q2.qid) ? String(q2.qid).trim() : '';

  // Se ambos possuem internalQuestionId real e diferem -> questões DISTINTAS (nunca mesclar!)
  if (int1 && int2 && int1 !== int2) return false;

  // Se ambos possuem título/QID explícito real e diferem -> questões DISTINTAS (nunca mesclar!)
  const hasTitle1 = Boolean(q1.hasExplicitTitle && qid1);
  const hasTitle2 = Boolean(q2.hasExplicitTitle && qid2);
  if (hasTitle1 && hasTitle2 && qid1 !== qid2) return false;

  // Coincidência estrita dentro do mesmo namespace
  if (int1 && int2 && int1 === int2) return true;
  if (hasTitle1 && hasTitle2 && qid1 === qid2) return true;

  // Fallback seguro quando apenas um dos lados tem flag hasExplicitTitle (ex: DOM qid vs API qid)
  if (!int1 || !int2) {
    if (qid1 && qid2 && qid1 === qid2) return true;
  }
  return false;
}

function findInQuestionCache(cache, targetQ) {
  if (!cache || !targetQ) return null;
  const intKey = isRealQuestionId(targetQ.internalQuestionId)
    ? `int:${String(targetQ.internalQuestionId).trim()}`
    : '';
  const qidKey =
    targetQ.hasExplicitTitle !== false && isRealQuestionId(targetQ.qid)
      ? `qid:${String(targetQ.qid).trim()}`
      : '';

  if (intKey && cache[intKey] && areSameQuestion(cache[intKey], targetQ)) {
    return cache[intKey];
  }
  if (qidKey && cache[qidKey] && areSameQuestion(cache[qidKey], targetQ)) {
    return cache[qidKey];
  }
  return null;
}

function saveInQuestionCache(cache, q) {
  if (!cache || !q) return;
  const stamped = { ...q, cachedAt: Date.now() };
  if (isRealQuestionId(q.internalQuestionId)) {
    cache[`int:${String(q.internalQuestionId).trim()}`] = stamped;
  }
  // Só salva no namespace qid: se o qid for de fato um título/QID real (e não fallback do internalQuestionId)
  if (q.hasExplicitTitle && isRealQuestionId(q.qid)) {
    cache[`qid:${String(q.qid).trim()}`] = stamped;
  }

  // Limita tamanho do cache para evitar estourar cota do chrome.storage.local
  const keys = Object.keys(cache);
  if (keys.length > 400) {
    keys
      .sort((a, b) => (cache[a]?.cachedAt || 0) - (cache[b]?.cachedAt || 0))
      .slice(0, keys.length - 300)
      .forEach((oldKey) => {
        delete cache[oldKey];
      });
  }
}

function extractQuestionIdFromUrl(sourceUrl) {
  if (!sourceUrl || typeof sourceUrl !== 'string') return null;
  const m = sourceUrl.match(/\/questions\/(\d+)(?:\/content|\/|\?|$)/i);
  return m && m[1] ? Number(m[1]) : null;
}

function extractTestIdFromAnyUrl(sourceUrl) {
  if (!sourceUrl || typeof sourceUrl !== 'string') return null;
  const m1 = sourceUrl.match(/\/api\/v\d+\/(?:history|tests?|exams?)\/([a-zA-Z0-9_-]+)/i);
  if (m1 && m1[1] && !['details', 'questions', 'content', 'user-answers', 'answer'].includes(m1[1].toLowerCase())) {
    return m1[1];
  }
  const m2 = sourceUrl.match(/[?&](?:id|testId|historyId)=([a-zA-Z0-9_-]+)/i);
  if (m2 && m2[1]) return m2[1];
  return null;
}

// --- Helpers de Armazenamento do Token JWT ---
function saveAuthToken(token, sourceUrl = '') {
  if (!token || typeof token !== 'string') return;
  const trimmed = token.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return;

  const payload = {
    qbankly_auth_token: trimmed,
    qbankly_token_updated_at: Date.now()
  };

  const detectedTestId = extractTestIdFromAnyUrl(sourceUrl);
  if (detectedTestId) {
    payload.qbankly_last_test_id = detectedTestId;
  }

  chrome.storage.local.set(payload);
  if (chrome.storage.session) {
    chrome.storage.session.set(payload).catch(() => {});
  }
}

async function getStoredAuthToken() {
  if (chrome.storage.session) {
    try {
      const s = await chrome.storage.session.get(['qbankly_auth_token', 'qbankly_token_updated_at', 'qbankly_last_test_id']);
      if (s && s.qbankly_auth_token) return s;
    } catch (e) {}
  }
  return new Promise((resolve) => {
    chrome.storage.local.get(['qbankly_auth_token', 'qbankly_token_updated_at', 'qbankly_last_test_id'], (res) => {
      resolve(res || {});
    });
  });
}

// --- 1. Captura passiva do Header Authorization nas chamadas para https://qbankly.app/api/* ---
if (chrome.webRequest && chrome.webRequest.onBeforeSendHeaders) {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.requestHeaders) {
        for (const h of details.requestHeaders) {
          if (h.name && h.name.toLowerCase() === 'authorization' && h.value) {
            saveAuthToken(h.value, details.url);
            break;
          }
        }
      }
      if (details.url) {
        const tid = extractTestIdFromAnyUrl(details.url);
        if (tid) {
          chrome.storage.local.set({ qbankly_last_test_id: tid });
        }
      }
    },
    { urls: ['https://qbankly.app/api/*', 'https://*.qbankly.app/api/*'] },
    ['requestHeaders']
  );
}

// --- Utilitário de Pausa (Rate-Limit Protection 150-250ms) ---
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Conversor Limpo HTML -> Markdown (Compatível com Service Worker e Tabelas c/ colspan) ---
function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#160;/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&rarr;/gi, '→')
    .replace(/&larr;/gi, '←')
    .replace(/&uarr;/gi, '↑')
    .replace(/&darr;/gi, '↓')
    .replace(/&ge;/gi, '≥')
    .replace(/&le;/gi, '≤')
    .replace(/&plusmn;/gi, '±')
    .replace(/&times;/gi, '×')
    .replace(/&deg;/gi, '°')
    .replace(/&micro;/gi, 'μ')
    .replace(/&alpha;/gi, 'α')
    .replace(/&beta;/gi, 'β')
    .replace(/&gamma;/gi, 'γ')
    .replace(/&delta;/gi, 'δ')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function stripTagsInline(html) {
  if (!html) return '';
  let s = html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<(?:b|strong)(?:\s[^>]*)?>([\s\S]*?)<\/(?:b|strong)>/gi, '**$1**')
    .replace(/<(?:i|em)(?:\s[^>]*)?>([\s\S]*?)<\/(?:i|em)>/gi, '*$1*')
    .replace(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi, '• $1 ')
    .replace(/<[^>]+>/g, ' ');
  s = decodeHtmlEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

function convertHtmlTableToMarkdown(tableHtml) {
  const rowRegex = /<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi;
  const cellRegex = /<(th|td)([^>]*)>([\s\S]*?)<\/\1>/gi;

  const rawRows = [];
  let maxCols = 0;
  let rMatch;

  while ((rMatch = rowRegex.exec(tableHtml)) !== null) {
    const rowContent = rMatch[1];
    const cells = [];
    let cMatch;
    while ((cMatch = cellRegex.exec(rowContent)) !== null) {
      const tag = cMatch[1].toLowerCase();
      const attrs = cMatch[2] || '';
      const inner = cMatch[3] || '';
      const colspanMatch = attrs.match(/colspan\s*=\s*["']?(\d+)["']?/i);
      const colspan = colspanMatch ? Math.max(1, parseInt(colspanMatch[1], 10)) : 1;
      const text = stripTagsInline(inner).replace(/\|/g, '\\|');
      cells.push({ tag, text, colspan });
    }
    if (cells.length > 0) {
      const totalColsInRow = cells.reduce((acc, c) => acc + c.colspan, 0);
      if (totalColsInRow > maxCols) maxCols = totalColsInRow;
      rawRows.push(cells);
    }
  }

  if (rawRows.length === 0 || maxCols === 0) return '';

  let titleBanner = '';
  let startIdx = 0;

  // Se a primeira linha tem apenas 1 célula com colspan > 1 (linha de título da tabela no Qbankly)
  if (rawRows[0].length === 1 && (rawRows[0][0].colspan > 1 || maxCols > 1)) {
    titleBanner = `**📊 ${rawRows[0][0].text}**\n`;
    startIdx = 1;
  }

  const expandedRows = [];
  for (let i = startIdx; i < rawRows.length; i++) {
    const row = rawRows[i];
    const cols = [];
    for (const cell of row) {
      cols.push(cell.text || ' ');
      for (let k = 1; k < cell.colspan; k++) {
        cols.push(' ');
      }
    }
    while (cols.length < maxCols) cols.push(' ');
    expandedRows.push(cols.slice(0, maxCols));
  }

  if (expandedRows.length === 0) {
    return titleBanner ? `\n${titleBanner}\n` : '';
  }

  const headerRow = expandedRows[0];
  const separatorRow = headerRow.map(() => '---');
  const bodyRows = expandedRows.slice(1);

  const lines = [];
  if (titleBanner) lines.push(titleBanner.trim());
  lines.push(`| ${headerRow.join(' | ')} |`);
  lines.push(`| ${separatorRow.join(' | ')} |`);
  for (const bRow of bodyRows) {
    lines.push(`| ${bRow.join(' | ')} |`);
  }

  return '\n\n' + lines.join('\n') + '\n\n';
}

function htmlToCleanMarkdown(html, detectedImagesOut = []) {
  if (!html || typeof html !== 'string') return '';

  let out = html;

  // 1. Extrai e converte tags <img ...>
  out = out.replace(/<img\b[^>]*>/gi, (imgTag) => {
    const srcMatch = imgTag.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    const altMatch = imgTag.match(/\balt\s*=\s*["']([^"']+)["']/i);
    if (srcMatch && srcMatch[1]) {
      let src = srcMatch[1].trim();
      if (src.startsWith('/')) {
        src = `https://qbankly.app${src}`;
      }
      if (!detectedImagesOut.includes(src)) {
        detectedImagesOut.push(src);
      }
      const alt = altMatch && altMatch[1] ? altMatch[1].trim() : 'Imagem da Questão';
      return `\n\n![${alt}](${src})\n\n`;
    }
    return '';
  });

  // 2. Converte tabelas HTML (<table ...>...</table>) em tabelas Markdown válidas
  out = out.replace(/<table(?:\s[^>]*)?>[\s\S]*?<\/table>/gi, (tableHtml) => {
    return convertHtmlTableToMarkdown(tableHtml);
  });

  // 3. Converte listas, parágrafos, quebras de linha, cabeçalhos e formatação inline
  out = out
    .replace(/<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi, (_, level, content) => {
      const hashes = '#'.repeat(Math.min(6, Math.max(2, parseInt(level, 10))));
      return `\n\n${hashes} ${stripTagsInline(content)}\n\n`;
    })
    .replace(/<(?:b|strong)(?:\s[^>]*)?>([\s\S]*?)<\/(?:b|strong)>/gi, (_, content) => {
      const clean = content.replace(/^\s+|\s+$/g, '');
      return clean ? `**${clean}**` : '';
    })
    .replace(/<(?:i|em)(?:\s[^>]*)?>([\s\S]*?)<\/(?:i|em)>/gi, (_, content) => {
      const clean = content.replace(/^\s+|\s+$/g, '');
      return clean ? `*${clean}*` : '';
    })
    .replace(/<u(?:\s[^>]*)?>([\s\S]*?)<\/u>/gi, '$1')
    .replace(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi, (_, content) => {
      return `\n- ${stripTagsInline(content)}`;
    })
    .replace(/<\/(?:ul|ol)>/gi, '\n\n')
    .replace(/<(?:ul|ol)(?:\s[^>]*)?>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<p(?:\s[^>]*)?>/gi, '')
    .replace(/<\/div>/gi, '\n')
    .replace(/<div(?:\s[^>]*)?>/gi, '');

  // 4. Remove tags HTML remanescentes (exceto links ou markdown images)
  out = out.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
    const cleanHref = href.startsWith('/') ? `https://qbankly.app${href}` : href;
    if (/\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(cleanHref) || cleanHref.includes('/media/')) {
      if (!detectedImagesOut.includes(cleanHref)) detectedImagesOut.push(cleanHref);
      return `[🖼️ Imagem: ${stripTagsInline(text) || cleanHref}](${cleanHref})`;
    }
    return `[${stripTagsInline(text) || cleanHref}](${cleanHref})`;
  });

  out = out.replace(/<[^>]+>/g, '');
  out = decodeHtmlEntities(out);

  // 5. Limpeza final de espaços e linhas múltiplas
  out = out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return out;
}

// --- Normalizador Universal de Questão da API do Qbankly ---
function normalizeQbanklyQuestion(rawContentJson, userAnswerEntry = null, testMeta = null, indexNumber = 1, sourceTag = 'qbankly-api') {
  const contentJson =
    rawContentJson &&
    rawContentJson.data &&
    typeof rawContentJson.data === 'object' &&
    !Array.isArray(rawContentJson.data)
      ? rawContentJson.data
      : rawContentJson || {};

  const qObj = (userAnswerEntry && userAnswerEntry.question) || contentJson.questionObj || {};
  const explicitTitle =
    contentJson.title !== undefined && contentJson.title !== null && String(contentJson.title).trim() !== ''
      ? String(contentJson.title).trim()
      : qObj.title !== undefined && qObj.title !== null && String(qObj.title).trim() !== ''
      ? String(qObj.title).trim()
      : '';
  const hasExplicitTitle = Boolean(explicitTitle);

  const internalQuestionId =
    contentJson.questionId ||
    (userAnswerEntry && userAnswerEntry.questionId) ||
    qObj.id ||
    contentJson.id ||
    (explicitTitle || `Q-${indexNumber}`);

  const rawQid = explicitTitle || internalQuestionId || `Q-${indexNumber}`;

  const qidStr = String(rawQid).trim();
  const corrans = Number(
    contentJson.corrans !== undefined && contentJson.corrans !== null
      ? contentJson.corrans
      : qObj.corrans !== undefined && qObj.corrans !== null
      ? qObj.corrans
      : 0
  );

  const selectedAnswerId = Number(
    userAnswerEntry && userAnswerEntry.selectedAnswerId !== undefined && userAnswerEntry.selectedAnswerId !== null
      ? userAnswerEntry.selectedAnswerId
      : contentJson.selectedAnswerId !== undefined && contentJson.selectedAnswerId !== null
      ? contentJson.selectedAnswerId
      : 0
  );

  const subjectName =
    (contentJson.subject && contentJson.subject.name) ||
    (qObj.subject && qObj.subject.name) ||
    (typeof contentJson.subject === 'string' ? contentJson.subject : '') ||
    'General';

  const systemName =
    (contentJson.system && contentJson.system.name) ||
    (qObj.system && qObj.system.name) ||
    (typeof contentJson.system === 'string' ? contentJson.system : '') ||
    'General';

  const answerSeconds = Number(
    (userAnswerEntry && userAnswerEntry.answerSeconds) || contentJson.answerSeconds || 60
  );

  const isFavorite = Boolean(
    contentJson.Favorite ||
      qObj.Favorite ||
      (Array.isArray(contentJson.Favorite) && contentJson.Favorite.length > 0) ||
      (Array.isArray(qObj.Favorite) && qObj.Favorite.length > 0)
  );

  const correctPercentage =
    contentJson.correctPercentage !== undefined && contentJson.correctPercentage !== null
      ? contentJson.correctPercentage
      : qObj.correctPercentage !== undefined && qObj.correctPercentage !== null
      ? qObj.correctPercentage
      : null;

  // REGRA CRÍTICA: Ordenar answers por answerid crescente e mapear 1=A, 2=B, 3=C, 4=D, 5=E, 6=F...
  const rawAnswers = Array.isArray(contentJson.answers) ? [...contentJson.answers] : [];
  const getAnsOrder = (a) => Number(a?.answerid ?? a?.answerId ?? a?.id ?? 0);
  rawAnswers.sort((a, b) => getAnsOrder(a) - getAnsOrder(b));

  const corrMatchesAnsNum = corrans > 0 && rawAnswers.some((a) => Number(a?.answerid ?? a?.answerId ?? 0) === corrans);
  const selMatchesAnsNum =
    selectedAnswerId > 0 && rawAnswers.some((a) => Number(a?.answerid ?? a?.answerId ?? 0) === selectedAnswerId);

  let correctLetter = '';
  let selectedLetter = '';

  const structuredAlternatives = rawAnswers.map((ans, idx) => {
    const ansNum = Number(ans.answerid ?? ans.answerId ?? idx + 1);
    const letter = String.fromCharCode(64 + (ansNum >= 1 && ansNum <= 26 ? ansNum : idx + 1));
    const isCorr =
      corrans > 0 &&
      (corrMatchesAnsNum
        ? ansNum === corrans
        : ans.id !== undefined && Number(ans.id) === corrans);
    const isSel =
      selectedAnswerId > 0 &&
      (selMatchesAnsNum
        ? ansNum === selectedAnswerId
        : ans.id !== undefined && Number(ans.id) === selectedAnswerId);

    if (isCorr) correctLetter = letter;
    if (isSel) selectedLetter = letter;

    const cleanText = stripTagsInline(ans.answertext || ans.answerText || ans.text || '');
    const pct =
      ans.correctpercentage !== undefined && ans.correctpercentage !== null
        ? Number(ans.correctpercentage)
        : ans.correctPercentage !== undefined && ans.correctPercentage !== null
        ? Number(ans.correctPercentage)
        : null;

    return {
      id: `alt-${ansNum}`,
      rawAnswerDbId: ans.id !== undefined ? Number(ans.id) : undefined,
      answerid: ansNum,
      letter: letter,
      text: cleanText,
      isCorrect: isCorr,
      isSelected: isSel,
      correctPercentage: pct
    };
  });

  if (!correctLetter && corrans >= 1 && corrans <= 26) {
    correctLetter = String.fromCharCode(64 + corrans);
  }
  if (!selectedLetter && selectedAnswerId >= 1 && selectedAnswerId <= 26) {
    selectedLetter = String.fromCharCode(64 + selectedAnswerId);
  }

  const isAnswered = Boolean(
    selectedAnswerId > 0 ||
      (userAnswerEntry && typeof userAnswerEntry.isCorrect === 'boolean') ||
      typeof contentJson.isCorrect === 'boolean'
  );

  let isCorrect = false;
  if (userAnswerEntry && typeof userAnswerEntry.isCorrect === 'boolean') {
    isCorrect = userAnswerEntry.isCorrect;
  } else if (typeof contentJson.isCorrect === 'boolean') {
    isCorrect = contentJson.isCorrect;
  } else if (corrans > 0 && selectedAnswerId > 0) {
    isCorrect = correctLetter && selectedLetter ? correctLetter === selectedLetter : corrans === selectedAnswerId;
  }

  // Detecção de Imagens (medianame, othermedias e tags <img> no HTML)
  const detectedImages = [];
  const addMediaField = (mediaVal) => {
    if (!mediaVal) return;
    if (Array.isArray(mediaVal)) {
      mediaVal.forEach(addMediaField);
      return;
    }
    if (typeof mediaVal === 'string') {
      const parts = mediaVal
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        if (p === 'null' || p === 'undefined') continue;
        const url = p.startsWith('http')
          ? p
          : p.startsWith('/')
          ? `https://qbankly.app${p}`
          : `https://qbankly.app/media/${p}`;
        if (!detectedImages.includes(url)) detectedImages.push(url);
      }
    }
  };

  addMediaField(contentJson.medianame);
  addMediaField(contentJson.othermedias);

  const rawStemHtml = typeof contentJson.question === 'string' ? contentJson.question : '';
  const rawExpHtml = typeof contentJson.explanation === 'string' ? contentJson.explanation : '';

  const stemMarkdown = htmlToCleanMarkdown(rawStemHtml, detectedImages);
  const explanationMarkdown = htmlToCleanMarkdown(rawExpHtml, detectedImages);

  // Extrai Educational Objective / Bottom Line da explicação se existir
  let educationalObjective = '';
  const objMatch = explanationMarkdown.match(
    /(?:Educational\s*Objective|Bottom\s*[-_]?\s*Line|The\s*Bottom\s*[-_]?\s*Line|Key\s*Points?)\s*[:\-*\n]+\s*([\s\S]+?)$/i
  );
  if (objMatch && objMatch[1]) {
    educationalObjective = objMatch[1].trim();
  }

  // Notas e Grifos: incluir apenas notas que possuam comment não vazio
  const rawNotes = Array.isArray(contentJson.Note)
    ? contentJson.Note
    : Array.isArray(contentJson.notes)
    ? contentJson.notes
    : [];
  const validNotes = rawNotes
    .filter((n) => n && n.comment && String(n.comment).trim().length > 0)
    .map((n) => ({
      highlightedText: stripTagsInline(n.highlightedText || ''),
      comment: String(n.comment).trim()
    }));

  const questionChoicesText = structuredAlternatives
    .map((a) => `${a.letter}. ${a.text}`)
    .join('\n');

  const hasFullApiContent = Boolean(
    rawStemHtml && rawStemHtml.trim().length > 10 && structuredAlternatives.length > 0
  );

  const normalizedObj = {
    questionId: qidStr,
    qid: qidStr,
    hasExplicitTitle: hasExplicitTitle,
    internalQuestionId: internalQuestionId,
    title: qidStr,
    questionNumber: indexNumber,
    source: hasFullApiContent ? sourceTag : sourceTag === 'qbankly-history-summary' ? 'qbankly-history-summary' : 'qbankly-api-partial',
    subject: subjectName,
    subjective: subjectName,
    system: systemName,
    questionStem: rawStemHtml || stemMarkdown,
    stemMarkdown: stemMarkdown,
    explanation: rawExpHtml || explanationMarkdown,
    explanationMarkdown: explanationMarkdown,
    educationalObjective: educationalObjective,
    alternatives: structuredAlternatives,
    choices: structuredAlternatives,
    questionChoices: questionChoicesText,
    corrans: corrans,
    selectedAnswerId: selectedAnswerId,
    correctChoice: correctLetter,
    selectedChoice: selectedLetter,
    isAnswered: isAnswered,
    isCorrect: isAnswered ? isCorrect : undefined,
    resolutionTimeSeconds: answerSeconds,
    answerSeconds: answerSeconds,
    favorite: isFavorite,
    globalCorrectPercent: correctPercentage,
    questionImages: detectedImages,
    images: detectedImages,
    notes: validNotes,
    markdown: '',
    hasFullContent: Boolean(
      rawStemHtml &&
        rawStemHtml.trim().length > 10 &&
        (rawExpHtml && rawExpHtml.trim().length > 10) &&
        structuredAlternatives.length > 0
    ),
    testId: testMeta ? testMeta.id : contentJson.testId || null,
    testMode: testMeta ? testMeta.mode : null,
    completedAt: testMeta ? testMeta.completedAt : null,
    answeredAt: testMeta && testMeta.completedAt ? testMeta.completedAt : undefined,
    bankName: (testMeta && testMeta.qbank && testMeta.qbank.name) || 'Qbankly Step 2 CK',
    tags: [
      `qid:${qidStr}`,
      `subject:${subjectName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      `system:${systemName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      'qbankly-api'
    ]
  };

  buildQuestionMarkdownFromData(normalizedObj, indexNumber);
  return normalizedObj;
}

// Construtor compartilhado do relatório de simulado (/api/v2/history/{testId})
function buildHistorySummaryFromApiData(rawData, fallbackTestId = '') {
  const data =
    rawData && rawData.data && typeof rawData.data === 'object' && !Array.isArray(rawData.data)
      ? rawData.data
      : rawData || {};
  const questionIds = Array.isArray(data.questionIds) ? data.questionIds : [];
  const userAnswers = Array.isArray(data.userAnswers) ? data.userAnswers : [];

  const uaMap = new Map();
  userAnswers.forEach((ua) => {
    if (!ua) return;
    const uaQid = ua.questionId !== undefined ? ua.questionId : ua.question && ua.question.id;
    if (uaQid !== undefined && uaQid !== null) {
      uaMap.set(Number(uaQid), ua);
    }
  });

  const orderedList =
    questionIds.length > 0
      ? questionIds.map((qIdEntry, idx) => {
          const qIdNum = Number(
            typeof qIdEntry === 'object' && qIdEntry !== null
              ? qIdEntry.questionId ?? qIdEntry.id
              : qIdEntry
          );
          const ua = uaMap.get(qIdNum) || { questionId: qIdNum };
          return normalizeQbanklyQuestion(
            { questionId: qIdNum, testId: data.id || fallbackTestId },
            ua,
            data,
            idx + 1,
            'qbankly-history-summary'
          );
        })
      : userAnswers.map((ua, idx) => {
          const qIdNum = Number(ua.questionId ?? (ua.question && ua.question.id));
          return normalizeQbanklyQuestion(
            { questionId: qIdNum, testId: data.id || fallbackTestId },
            ua,
            data,
            idx + 1,
            'qbankly-history-summary'
          );
        });

  return {
    id: data.id || fallbackTestId,
    mode: data.mode || 'TUTOR',
    score: data.score,
    completedAt: data.completedAt,
    qbankName: (data.qbank && data.qbank.name) || 'Qbankly Step 2 CK',
    totalQuestions: orderedList.length,
    questions: orderedList
  };
}

// --- Gerador Universal de Markdown Limpo para Qualquer Questão (API ou DOM /test) ---
function buildQuestionMarkdownFromData(q, overrideIndex = null) {
  if (!q) return '';
  const idxNum = overrideIndex || q.questionNumber || 1;
  const qidStr = String(q.qid || q.questionId || q.title || `Q-${idxNum}`).trim();
  const subjectName = q.subject || 'General';
  const systemName = q.system || 'General';
  const detectedImages = Array.isArray(q.questionImages) ? [...q.questionImages] : [];

  const stemMd =
    (q.questionStem ? htmlToCleanMarkdown(q.questionStem, detectedImages) : '') ||
    q.stemMarkdown ||
    '';

  const expMd =
    (q.explanation ? htmlToCleanMarkdown(q.explanation, detectedImages) : '') ||
    q.explanationMarkdown ||
    '';

  const objMd =
    q.educationalObjective &&
    q.educationalObjective !== 'Educational objective not found.'
      ? htmlToCleanMarkdown(q.educationalObjective, detectedImages)
      : '';

  const rawAlts = Array.isArray(q.alternatives)
    ? [...q.alternatives]
    : Array.isArray(q.choices)
    ? [...q.choices]
    : [];
  const alts = rawAlts
    .filter(Boolean)
    .sort((a, b) => {
      const numA = Number(a.answerid || (a.letter ? String(a.letter).toUpperCase().charCodeAt(0) - 64 : 99));
      const numB = Number(b.answerid || (b.letter ? String(b.letter).toUpperCase().charCodeAt(0) - 64 : 99));
      return numA - numB;
    });

  const correctLetter =
    q.correctChoice ||
    (alts.find((a) => a && a.isCorrect)?.letter || '');
  const selectedLetter =
    q.selectedChoice ||
    (alts.find((a) => a && a.isSelected)?.letter || '');
  const isAnswered = Boolean(
    q.isAnswered ||
      selectedLetter ||
      typeof q.isCorrect === 'boolean' ||
      (expMd && expMd.length > 25 && expMd !== 'Explanation not found.')
  );
  const isCorrect =
    typeof q.isCorrect === 'boolean'
      ? q.isCorrect
      : correctLetter && selectedLetter
      ? correctLetter === selectedLetter
      : false;
  const answerSeconds = Number(q.resolutionTimeSeconds || q.answerSeconds || 60);
  const correctPercentage =
    q.globalCorrectPercent !== undefined && q.globalCorrectPercent !== null
      ? q.globalCorrectPercent
      : null;

  const mdLines = [];
  mdLines.push(`## Questão ${idxNum} (QID: ${qidStr})`);
  mdLines.push(`- **Disciplina (Subject):** ${subjectName}`);
  mdLines.push(`- **Sistema (System):** ${systemName}`);
  if (isAnswered) {
    mdLines.push(
      `- **Status:** ${isCorrect ? '✅ CORRETA' : '❌ INCORRETA'} | **Sua Resposta:** ${
        selectedLetter || 'N/A'
      } | **Gabarito:** ${correctLetter || 'N/A'} | **Tempo:** ${answerSeconds}s${
        correctPercentage !== null ? ` | **Acertos Globais:** ${correctPercentage}%` : ''
      }`
    );
  } else if (correctLetter) {
    mdLines.push(`- **Gabarito:** ${correctLetter}`);
  }
  if (detectedImages.length > 0) {
    mdLines.push(`- **🖼️ Mídia Detectada (${detectedImages.length}):** ${detectedImages.join(' , ')}`);
  }
  mdLines.push('');
  mdLines.push('### Enunciado');
  mdLines.push(stemMd || '(Enunciado não carregado)');
  mdLines.push('');
  mdLines.push('### Alternativas');
  for (const alt of alts) {
    if (!alt) continue;
    const isCorr = Boolean(alt.isCorrect || (correctLetter && alt.letter === correctLetter));
    const isSel = Boolean(alt.isSelected || (selectedLetter && alt.letter === selectedLetter));
    const tags = [];
    if (isCorr) tags.push('**[CORRETA]**');
    if (isSel) tags.push('**[SUA RESPOSTA]**');
    const rawPct =
      alt.correctPercentage !== undefined && alt.correctPercentage !== null
        ? `${alt.correctPercentage}%`
        : alt.percentage
        ? String(alt.percentage)
        : '';
    const pctStr = rawPct ? ` *(${rawPct.replace(/[()]/g, '')})*` : '';
    const cleanAltText = stripTagsInline(alt.text || '');
    mdLines.push(`- **${alt.letter})** ${cleanAltText}${pctStr} ${tags.join(' ')}`.trim());
  }
  mdLines.push('');
  mdLines.push('### Explicação Oficial');
  mdLines.push(
    expMd && expMd !== 'Explanation not found.'
      ? expMd
      : objMd
      ? objMd
      : '(Explicação ainda não liberada — responda a questão para carregar a explicação)'
  );

  if (objMd && (!expMd || !expMd.toLowerCase().includes(objMd.slice(0, 35).toLowerCase()))) {
    mdLines.push('');
    mdLines.push('### Educational Objective / Bottom Line');
    mdLines.push(objMd);
  }

  const validNotes = Array.isArray(q.notes)
    ? q.notes.filter((n) => n && n.comment && String(n.comment).trim().length > 0)
    : [];
  if (validNotes.length > 0) {
    mdLines.push('');
    mdLines.push('### Minhas Anotações no Qbankly');
    for (const note of validNotes) {
      if (note.highlightedText) {
        mdLines.push(`> *"${note.highlightedText}"*`);
      }
      mdLines.push(`- **Nota:** ${note.comment}`);
    }
  }

  q.stemMarkdown = stemMd || q.stemMarkdown || '';
  q.explanationMarkdown = expMd || q.explanationMarkdown || '';
  q.questionImages = detectedImages;
  q.images = detectedImages;
  q.correctChoice = correctLetter || q.correctChoice || '';
  q.selectedChoice = selectedLetter || q.selectedChoice || '';
  q.isAnswered = isAnswered;
  if (isAnswered) q.isCorrect = isCorrect;
  q.hasFullContent = Boolean(
    q.stemMarkdown &&
      q.stemMarkdown.length > 15 &&
      q.explanationMarkdown &&
      q.explanationMarkdown.length > 15 &&
      q.explanationMarkdown !== 'Explanation not found.'
  );
  q.markdown = mdLines.join('\n');
  return q.markdown;
}

function mergeQuestionObjects(existingQ, incomingQ) {
  if (!existingQ) return incomingQ;
  if (!incomingQ) return existingQ;

  // GUARDA DE IDENTIDADE ESTRITA: Jamais mescla objetos de questões diferentes!
  if (!areSameQuestion(existingQ, incomingQ)) {
    return incomingQ;
  }

  const isExistingApi =
    existingQ.source === 'qbankly-api-content' || existingQ.source === 'qbankly-api';
  const isIncomingApi =
    incomingQ.source === 'qbankly-api-content' || incomingQ.source === 'qbankly-api';

  const merged = { ...existingQ, ...incomingQ };

  // Preserva internalQuestionId e título/QID explícito verdadeiros (evita que POST /answer sem title sobrescreva o QID)
  if (isRealQuestionId(existingQ.internalQuestionId) && !isRealQuestionId(incomingQ.internalQuestionId)) {
    merged.internalQuestionId = existingQ.internalQuestionId;
  }
  if (existingQ.hasExplicitTitle && !incomingQ.hasExplicitTitle && isRealQuestionId(existingQ.qid)) {
    merged.qid = existingQ.qid;
    merged.questionId = existingQ.qid;
    merged.title = existingQ.title || existingQ.qid;
    merged.hasExplicitTitle = true;
  }

  const isValidStem = (s) =>
    Boolean(
      s &&
        String(s).trim().length > 15 &&
        !String(s).startsWith('Questão #') &&
        !String(s).includes('não identificado') &&
        String(s) !== 'Question text not found.'
    );
  const isValidExp = (s) =>
    Boolean(s && String(s).trim().length > 15 && String(s) !== 'Explanation not found.');

  // Enunciado coerente: API oficial sempre tem prioridade sobre DOM
  const exStem = existingQ.questionStem || existingQ.stemMarkdown || '';
  const inStem = incomingQ.questionStem || incomingQ.stemMarkdown || '';
  if (isIncomingApi && isValidStem(inStem)) {
    merged.questionStem = incomingQ.questionStem;
    merged.stemMarkdown = incomingQ.stemMarkdown;
  } else if (isExistingApi && isValidStem(exStem)) {
    merged.questionStem = existingQ.questionStem;
    merged.stemMarkdown = existingQ.stemMarkdown;
  } else if (!isValidStem(inStem) && isValidStem(exStem)) {
    merged.questionStem = existingQ.questionStem;
    merged.stemMarkdown = existingQ.stemMarkdown;
  }

  // Explicação coerente: API oficial sempre tem prioridade sobre DOM
  const exExp = existingQ.explanation || existingQ.explanationMarkdown || '';
  const inExp = incomingQ.explanation || incomingQ.explanationMarkdown || '';
  if (isIncomingApi && isValidExp(inExp)) {
    merged.explanation = incomingQ.explanation;
    merged.explanationMarkdown = incomingQ.explanationMarkdown;
  } else if (isExistingApi && isValidExp(exExp)) {
    merged.explanation = existingQ.explanation;
    merged.explanationMarkdown = existingQ.explanationMarkdown;
  } else if (!isValidExp(inExp) && isValidExp(exExp)) {
    merged.explanation = existingQ.explanation;
    merged.explanationMarkdown = existingQ.explanationMarkdown;
  }

  // Preserva Educational Objective mais completo da mesma questão
  const exObj = existingQ.educationalObjective || '';
  const inObj = incomingQ.educationalObjective || '';
  if (exObj.length > inObj.length && (!inObj || inObj === 'Educational objective not found.')) {
    merged.educationalObjective = existingQ.educationalObjective;
  }

  // Preserva Subject e System válidos
  if (
    (!merged.subject || merged.subject === 'General' || /click\s*to\s*show/i.test(merged.subject)) &&
    existingQ.subject &&
    existingQ.subject !== 'General'
  ) {
    merged.subject = existingQ.subject;
  }
  if (
    (!merged.system || merged.system === 'General' || /click\s*to\s*show/i.test(merged.system)) &&
    existingQ.system &&
    existingQ.system !== 'General'
  ) {
    merged.system = existingQ.system;
  }

  // Alternativas COERENTES: escolhe UM ÚNICO conjunto de textos (nunca mistura texto da alt A de um com alt B de outro!)
  const exAlts = Array.isArray(existingQ.alternatives) ? existingQ.alternatives : [];
  const inAlts = Array.isArray(incomingQ.alternatives) ? incomingQ.alternatives : [];
  const finalCorrect = incomingQ.correctChoice || existingQ.correctChoice || '';
  const finalSelected = incomingQ.selectedChoice || existingQ.selectedChoice || '';

  let primaryAlts = [];
  let metaAlts = [];

  if (isIncomingApi && inAlts.length > 0) {
    primaryAlts = inAlts;
    metaAlts = exAlts;
  } else if (isExistingApi && exAlts.length > 0) {
    primaryAlts = exAlts;
    metaAlts = inAlts;
  } else if (inAlts.length > 0) {
    primaryAlts = inAlts;
    metaAlts = exAlts;
  } else {
    primaryAlts = exAlts;
    metaAlts = [];
  }

  merged.alternatives = primaryAlts.map((pa, idx) => {
    const letter = (pa.letter || String.fromCharCode(65 + idx)).toUpperCase();
    const ma = metaAlts.find((a) => a && String(a.letter).toUpperCase() === letter) || {};
    return {
      ...pa,
      letter,
      isCorrect: Boolean(pa.isCorrect || ma.isCorrect || (finalCorrect && letter === finalCorrect)),
      isSelected: Boolean(
        pa.isSelected || ma.isSelected || (finalSelected && letter === finalSelected)
      ),
      correctPercentage:
        pa.correctPercentage !== undefined && pa.correctPercentage !== null
          ? pa.correctPercentage
          : ma.correctPercentage !== undefined && ma.correctPercentage !== null
          ? ma.correctPercentage
          : null
    };
  });
  merged.choices = merged.alternatives;
  merged.questionChoices = merged.alternatives.map((a) => `${a.letter}. ${a.text}`).join('\n');

  // Mantém a tag de fonte mais autoritativa
  if (existingQ.source === 'qbankly-api-content' || incomingQ.source === 'qbankly-api-content') {
    merged.source = 'qbankly-api-content';
  } else if (isExistingApi || isIncomingApi) {
    merged.source = 'qbankly-api';
  }

  // Mescla imagens e notas da mesma questão
  const imgs = new Set([
    ...(Array.isArray(existingQ.questionImages) ? existingQ.questionImages : []),
    ...(Array.isArray(incomingQ.questionImages) ? incomingQ.questionImages : [])
  ]);
  merged.questionImages = Array.from(imgs);
  merged.images = merged.questionImages;

  if ((!merged.notes || merged.notes.length === 0) && Array.isArray(existingQ.notes)) {
    merged.notes = existingQ.notes;
  }

  merged.correctChoice = finalCorrect;
  merged.selectedChoice = finalSelected;
  merged.isAnswered = Boolean(incomingQ.isAnswered || existingQ.isAnswered || finalSelected);
  if (typeof incomingQ.isCorrect === 'boolean') {
    merged.isCorrect = incomingQ.isCorrect;
  } else if (typeof existingQ.isCorrect === 'boolean') {
    merged.isCorrect = existingQ.isCorrect;
  } else if (merged.isAnswered && finalCorrect && finalSelected) {
    merged.isCorrect = finalCorrect === finalSelected;
  }

  buildQuestionMarkdownFromData(merged, merged.questionNumber);
  return merged;
}

// --- Função central para despachar questão para todas as abas abertas do App ---
function broadcastQuestionToAppTabs(questionData, bankName = 'Qbankly Step 2 CK') {
  chrome.storage.local.set({
    pending_question_import: questionData,
    pending_question_timestamp: Date.now()
  });

  chrome.tabs.query({}, (tabs) => {
    const appTabs = tabs.filter((t) => {
      if (!t.url || isQBankDomain(t.url)) return false;
      const u = t.url.toLowerCase();
      const title = (t.title || '').toLowerCase();
      return (
        u.includes('/questions') ||
        u.includes('/questoes') ||
        u.includes('/flashcards') ||
        u.includes('localhost:') ||
        u.includes('.run.app') ||
        u.includes('.web.app') ||
        u.includes('aistudio.google.com') ||
        title.includes('study tools') ||
        title.includes('banco de questões')
      );
    });

    appTabs.forEach((tab) => {
      if (tab.id) {
        try {
          chrome.scripting
            .executeScript({
              target: { tabId: tab.id },
              func: (data, targetBank) => {
                const payload = {
                  type: 'QBANK_QUESTION_SYNC',
                  question: data,
                  bankName: targetBank,
                  qid: data.questionId || data.qid,
                  timestamp: Date.now()
                };
                window.postMessage(payload, '*');
                window.dispatchEvent(new CustomEvent('usmle_import_question', { detail: payload }));
                try {
                  const bc = new BroadcastChannel('usmle_qbank_sync');
                  bc.postMessage(payload);
                  setTimeout(() => bc.close(), 1000);
                } catch (e) {}
              },
              args: [questionData, bankName]
            })
            .catch(() => {});
        } catch (e) {}
      }
    });

    chrome.storage.local.get(['last_connected_app_url'], (store) => {
      const origin = getCleanAppOrigin(store.last_connected_app_url, true);
      fetch(`${origin}/api/import-question`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...questionData, bankName })
      }).catch(() => {});
    });
  });
}

// --- Gerenciamento da Fila de Sessão (/test) ---
function addQuestionToSessionQueue(normalizedQ, onlyIfWrong = false, onlyUpdateExisting = false) {
  if (!normalizedQ || (!normalizedQ.qid && !normalizedQ.internalQuestionId)) return;

  enqueueStorageOp(
    () =>
      new Promise((resolve) => {
        chrome.storage.local.get(['qbankly_session_queue', QUESTION_CACHE_STORAGE_KEY], (res) => {
          const queue = Array.isArray(res.qbankly_session_queue) ? res.qbankly_session_queue : [];
          const cache = res[QUESTION_CACHE_STORAGE_KEY] || {};

          const cachedMatch = findInQuestionCache(cache, normalizedQ);
          let enrichedQ = cachedMatch ? mergeQuestionObjects(cachedMatch, normalizedQ) : normalizedQ;
          buildQuestionMarkdownFromData(enrichedQ, enrichedQ.questionNumber);

          const existingIdx = queue.findIndex((item) => areSameQuestion(item, enrichedQ));

          if (existingIdx >= 0) {
            const mergedQueueItem = mergeQuestionObjects(queue[existingIdx], enrichedQ);
            mergedQueueItem.updatedAt = Date.now();
            queue[existingIdx] = mergedQueueItem;
            chrome.storage.local.set({ qbankly_session_queue: queue }, resolve);
          } else if (!onlyUpdateExisting) {
            if (onlyIfWrong && enrichedQ.isCorrect !== false) {
              resolve();
              return;
            }
            queue.push({
              ...enrichedQ,
              addedAt: Date.now()
            });
            chrome.storage.local.set({ qbankly_session_queue: queue }, resolve);
          } else {
            resolve();
          }
        });
      })
  );
}

// =========================================================================
// LISTENER DE MENSAGENS (Popup / SidePanel / Content Script)
// =========================================================================
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // --- A. Abrir Side Panel Nativo do Chrome / Edge ---
  if (request.type === 'OPEN_SIDE_PANEL') {
    if (chrome.sidePanel && chrome.sidePanel.open) {
      const targetTabId = (sender && sender.tab && sender.tab.id) || request.tabId;
      const targetWindowId = (sender && sender.tab && sender.tab.windowId) || request.windowId;
      if (targetTabId) {
        chrome.sidePanel
          .open({ tabId: targetTabId })
          .then(() => sendResponse({ success: true }))
          .catch(() => {
            if (targetWindowId) {
              chrome.sidePanel
                .open({ windowId: targetWindowId })
                .then(() => sendResponse({ success: true }))
                .catch((err) => sendResponse({ success: false, error: String(err) }));
            } else {
              sendResponse({ success: false });
            }
          });
        return true;
      }
    }
    sendResponse({ success: false, error: 'SidePanel API indisponível neste navegador.' });
    return true;
  }

  // --- B. Salvar Token Capturado pelo Interceptor (world: "MAIN") ---
  if (request.type === 'SAVE_QBANKLY_AUTH_TOKEN') {
    saveAuthToken(request.token, request.url || '');
    sendResponse({ success: true });
    return true;
  }

  // --- C. Consultar Status do Token Qbankly ---
  if (request.type === 'GET_QBANKLY_TOKEN_STATUS') {
    getStoredAuthToken().then((data) => {
      sendResponse({
        success: true,
        hasToken: Boolean(data.qbankly_auth_token),
        token: data.qbankly_auth_token || null,
        updatedAt: data.qbankly_token_updated_at || null,
        lastTestId: data.qbankly_last_test_id || null
      });
    });
    return true;
  }

  // --- D. Processar Payload Interceptado em Tempo Real no Modo /test e /history ---
  if (request.type === 'PROCESS_INTERCEPTED_QBANKLY_PAYLOAD') {
    const { url, data } = request;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      sendResponse({ success: false });
      return true;
    }

    const detectedTestId = extractTestIdFromAnyUrl(url || '');
    const urlQuestionId = extractQuestionIdFromUrl(url || '');
    if (detectedTestId) {
      chrome.storage.local.set({ qbankly_last_test_id: detectedTestId });
    }

    // Desembrulha caso a resposta venha dentro de { data: ... }
    const rootData =
      data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;

    if (!rootData || Array.isArray(rootData)) {
      sendResponse({ success: true, kind: 'ignored_array' });
      return true;
    }

    // Caso 1: É o relatório completo do simulado (/api/v2/history/{testId})
    if (Array.isArray(rootData.userAnswers) && Array.isArray(rootData.questionIds)) {
      const normalizedSummary = buildHistorySummaryFromApiData(rootData, detectedTestId || '');
      chrome.storage.local.set({
        qbankly_last_history_summary: normalizedSummary,
        qbankly_last_test_id: normalizedSummary.id || detectedTestId
      });
      sendResponse({ success: true, kind: 'history_summary', testId: normalizedSummary.id });
      return true;
    }

    // Caso 2: É o conteúdo de uma questão ou resposta de submit (/questions/{id}/content, questions?index=..., /answer)
    let rawQuestionContent = rootData;
    let userAnswerWrapper = rootData.userAnswer || null;

    // Se rootData.question é um objeto (comum no /test quando retorna userAnswer + question aninhado)
    if (rootData.question && typeof rootData.question === 'object' && !Array.isArray(rootData.question)) {
      rawQuestionContent = {
        ...rootData,
        ...rootData.question,
        questionId: urlQuestionId || rootData.questionId || rootData.question.id || rootData.id,
        selectedAnswerId:
          rootData.selectedAnswerId !== undefined
            ? rootData.selectedAnswerId
            : rootData.question.selectedAnswerId,
        isCorrect:
          rootData.isCorrect !== undefined ? rootData.isCorrect : rootData.question.isCorrect,
        answerSeconds:
          rootData.answerSeconds !== undefined
            ? rootData.answerSeconds
            : rootData.question.answerSeconds
      };
      userAnswerWrapper = {
        questionId: rawQuestionContent.questionId,
        selectedAnswerId: rawQuestionContent.selectedAnswerId,
        isCorrect: rawQuestionContent.isCorrect,
        answerSeconds: rawQuestionContent.answerSeconds,
        question: rootData.question
      };
    } else if (urlQuestionId && !rawQuestionContent.questionId) {
      rawQuestionContent = { ...rawQuestionContent, questionId: urlQuestionId };
    }

    const isLikelyQuestionPayload = Boolean(
      rawQuestionContent &&
        (typeof rawQuestionContent.question === 'string' ||
          typeof rawQuestionContent.explanation === 'string' ||
          Array.isArray(rawQuestionContent.answers) ||
          (rawQuestionContent.questionId &&
            (rawQuestionContent.selectedAnswerId !== undefined ||
              rawQuestionContent.corrans !== undefined ||
              typeof rawQuestionContent.isCorrect === 'boolean')))
    );

    if (isLikelyQuestionPayload) {
      const sourceTag =
        typeof url === 'string' && url.includes('/content') ? 'qbankly-api-content' : 'qbankly-api';
      const normalized = normalizeQbanklyQuestion(
        { ...rawQuestionContent, testId: detectedTestId },
        userAnswerWrapper,
        null,
        request.questionNumber || 1,
        sourceTag
      );

      enqueueStorageOp(
        () =>
          new Promise((resolve) => {
            chrome.storage.local.get(
              [
                QUESTION_CACHE_STORAGE_KEY,
                'auto_sync_all_questions',
                'target_qbank_name',
                'qbankly_auto_queue_wrong'
              ],
              (store) => {
                const cache = store[QUESTION_CACHE_STORAGE_KEY] || {};
                const prevCached = findInQuestionCache(cache, normalized);

                const merged = prevCached ? mergeQuestionObjects(prevCached, normalized) : normalized;
                buildQuestionMarkdownFromData(merged, merged.questionNumber);

                saveInQuestionCache(cache, merged);

                const storagePayload = {
                  [QUESTION_CACHE_STORAGE_KEY]: cache
                };
                if (!request.isReplay) {
                  storagePayload.qbankly_current_live_question = merged;
                }

                chrome.storage.local.set(storagePayload, () => {
                  // Se errou a questão em Tutor Mode, adiciona/atualiza automaticamente na Fila de Sessão
                  const autoQueueWrong = store.qbankly_auto_queue_wrong !== false;
                  if (autoQueueWrong && merged.isAnswered && merged.isCorrect === false) {
                    addQuestionToSessionQueue(merged, true, false);
                  } else {
                    addQuestionToSessionQueue(merged, false, true);
                  }

                  if (store.auto_sync_all_questions !== false && merged.hasFullContent) {
                    const targetBank = store.target_qbank_name || merged.bankName || 'Qbankly Step 2 CK';
                    broadcastQuestionToAppTabs(merged, targetBank);
                  }

                  sendResponse({ success: true, kind: 'question_content', question: merged });
                  resolve();
                });
              }
            );
          })
      );
      return true;
    }

    sendResponse({ success: true, kind: 'unknown' });
    return true;
  }

  // --- D2. Sincronizar Questão ao Vivo durante a Resolução (/test) com Atualização Automática do Markdown na Fila ---
  if (request.type === 'SYNC_LIVE_TEST_QUESTION') {
    const incomingQ = request.question;
    if (!incomingQ) {
      sendResponse({ success: false });
      return true;
    }

    enqueueStorageOp(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get(
            [QUESTION_CACHE_STORAGE_KEY, 'qbankly_auto_queue_wrong', 'qbankly_session_queue'],
            (store) => {
              const cache = store[QUESTION_CACHE_STORAGE_KEY] || {};
              const prevCached = findInQuestionCache(cache, incomingQ);

              const merged = prevCached ? mergeQuestionObjects(prevCached, incomingQ) : incomingQ;
              buildQuestionMarkdownFromData(merged, merged.questionNumber);

              saveInQuestionCache(cache, merged);

              chrome.storage.local.set(
                {
                  [QUESTION_CACHE_STORAGE_KEY]: cache,
                  qbankly_current_live_question: merged
                },
                () => {
                  const autoQueueWrong = store.qbankly_auto_queue_wrong !== false;
                  if (autoQueueWrong && merged.isAnswered && merged.isCorrect === false) {
                    addQuestionToSessionQueue(merged, true, false);
                  } else {
                    addQuestionToSessionQueue(merged, false, true);
                  }

                  sendResponse({ success: true, question: merged });
                  resolve();
                }
              );
            }
          );
        })
    );
    return true;
  }

  // --- E. Endpoint 1: Buscar Relatório do Simulado (GET /api/v2/history/{testId}) ---
  if (request.type === 'FETCH_QBANKLY_HISTORY_SUMMARY') {
    (async () => {
      try {
        const tokenData = await getStoredAuthToken();
        const token = request.token || tokenData.qbankly_auth_token;
        const testId = (request.testId || tokenData.qbankly_last_test_id || '').toString().trim();

        if (!token) {
          sendResponse({
            success: false,
            error: 'Token JWT ainda não capturado. Recarregue a página do Qbankly (F5) para conectar.'
          });
          return;
        }
        if (!testId) {
          sendResponse({
            success: false,
            error: 'ID do simulado não identificado. Abra uma tela /history/details?id=... ou /test no Qbankly.'
          });
          return;
        }

        const res = await fetch(`https://qbankly.app/api/v2/history/${encodeURIComponent(testId)}`, {
          method: 'GET',
          headers: {
            Authorization: token,
            Accept: 'application/json'
          }
        });

        if (!res.ok) {
          sendResponse({
            success: false,
            error: `Erro HTTP ${res.status} ao buscar simulado ${testId}. Recarregue a página do Qbankly para renovar o token.`
          });
          return;
        }

        const data = await res.json();
        const summary = buildHistorySummaryFromApiData(data, testId);

        chrome.storage.local.set({
          qbankly_last_history_summary: summary,
          qbankly_last_test_id: summary.id
        });

        sendResponse({ success: true, summary });
      } catch (err) {
        sendResponse({
          success: false,
          error: `Falha ao conectar à API do Qbankly: ${err && err.message ? err.message : String(err)}`
        });
      }
    })();
    return true;
  }

  // --- F. Endpoint 2: Buscar Conteúdo Completo de 1 ou Lote de Questões (/content) com Pausa 150-250ms ---
  if (request.type === 'FETCH_QBANKLY_QUESTIONS_CONTENT_BATCH') {
    (async () => {
      try {
        const tokenData = await getStoredAuthToken();
        const token = request.token || tokenData.qbankly_auth_token;
        const testId = (request.testId || tokenData.qbankly_last_test_id || '').toString().trim();
        const items = Array.isArray(request.items) ? request.items : [];
        const syncToApp = Boolean(request.syncToApp);
        const isHistoryExport = Boolean(request.isHistoryExport);

        const store = await new Promise((resolve) =>
          chrome.storage.local.get(
            [
              QUESTION_CACHE_STORAGE_KEY,
              'target_qbank_name',
              'qbankly_last_history_summary',
              'qbankly_current_live_question'
            ],
            resolve
          )
        );
        const cache = store[QUESTION_CACHE_STORAGE_KEY] || {};
        const liveQ = store.qbankly_current_live_question || null;
        const targetBank = request.bankName || store.target_qbank_name || 'Qbankly Step 2 CK';
        const testMeta = store.qbankly_last_history_summary || { id: testId };

        const results = [];
        let fetchedCount = 0;

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const qInternalId = item.internalQuestionId || item.questionId || item.qid;
          const itemTestId = String(item.testId || testId || '').trim();
          const qNumber = item.questionNumber || i + 1;
          const canFetchApiContent = Boolean(
            token && itemTestId && isRealQuestionId(qInternalId)
          );

          let finalQ = null;

          // 1. Para blocos/simulados (/history/{testId}) ou itens com testId+internalQuestionId:
          // A API /api/v2/history/{testId}/questions/{questionId}/content é SEMPRE a fonte única da verdade!
          // Só usa cache se for exatamente do mesmo testId + mesmo internalQuestionId + fonte oficial 'qbankly-api-content'.
          if (canFetchApiContent) {
            const strictCached = cache[`int:${String(qInternalId).trim()}`];
            const isStrictSameTestCache = Boolean(
              !isHistoryExport &&
                strictCached &&
                strictCached.source === 'qbankly-api-content' &&
                strictCached.hasFullContent &&
                Array.isArray(strictCached.alternatives) &&
                strictCached.alternatives.length > 0 &&
                String(strictCached.testId || '') === itemTestId &&
                areSameQuestion(strictCached, item)
            );

            if (isStrictSameTestCache) {
              finalQ = {
                ...strictCached,
                questionNumber: qNumber
              };
            } else {
              if (fetchedCount > 0) {
                const jitter = 160 + Math.floor(Math.random() * 90);
                await sleep(jitter);
              }
              fetchedCount++;

              const url = `https://qbankly.app/api/v2/history/${encodeURIComponent(
                itemTestId
              )}/questions/${encodeURIComponent(qInternalId)}/content`;

              try {
                const res = await fetch(url, {
                  method: 'GET',
                  headers: {
                    Authorization: token,
                    Accept: 'application/json'
                  }
                });

                if (res.ok) {
                  const rawJson = await res.json();
                  const contentJson =
                    rawJson && rawJson.data && typeof rawJson.data === 'object' && !Array.isArray(rawJson.data)
                      ? rawJson.data
                      : rawJson;

                  const returnedId = contentJson?.questionId ?? contentJson?.id;
                  const idMismatch =
                    isRealQuestionId(returnedId) &&
                    String(returnedId).trim() !== String(qInternalId).trim();

                  if (!idMismatch && contentJson) {
                    const effectiveSelectedId =
                      item.selectedAnswerId !== undefined &&
                      item.selectedAnswerId !== null &&
                      Number(item.selectedAnswerId) > 0
                        ? Number(item.selectedAnswerId)
                        : contentJson.selectedAnswerId;

                    // Constrói a questão PURA a partir do JSON oficial da API + metadados do histórico deste bloco
                    // (NUNCA mescla com DOM ou cache antigo!)
                    finalQ = normalizeQbanklyQuestion(
                      { ...contentJson, testId: itemTestId },
                      {
                        questionId: qInternalId,
                        selectedAnswerId: effectiveSelectedId,
                        isCorrect:
                          typeof item.isCorrect === 'boolean'
                            ? item.isCorrect
                            : contentJson.isCorrect,
                        answerSeconds: item.answerSeconds || contentJson.answerSeconds,
                        question: {
                          id: qInternalId,
                          title: contentJson.title || (item.hasExplicitTitle ? item.qid : undefined),
                          corrans:
                            contentJson.corrans !== undefined && contentJson.corrans !== null
                              ? contentJson.corrans
                              : item.corrans,
                          subject: contentJson.subject || (item.subject ? { name: item.subject } : undefined),
                          system: contentJson.system || (item.system ? { name: item.system } : undefined),
                          Favorite: item.favorite || contentJson.Favorite,
                          correctPercentage:
                            item.globalCorrectPercent !== undefined && item.globalCorrectPercent !== null
                              ? item.globalCorrectPercent
                              : contentJson.correctPercentage
                        }
                      },
                      testMeta,
                      qNumber,
                      'qbankly-api-content'
                    );
                  }
                }
              } catch (e) {}
            }
          }

          // 2. Fallback seguro para Fila de Sessão (/test) sem testId ou caso o fetch /content falhe:
          // Só mescla entradas com identidade 100% verificada por areSameQuestion!
          if (!finalQ) {
            let candidate = { ...item, questionNumber: qNumber };
            const cachedMatch = findInQuestionCache(cache, candidate);
            if (cachedMatch) {
              candidate = mergeQuestionObjects(cachedMatch, candidate);
            }
            if (liveQ && areSameQuestion(candidate, liveQ)) {
              candidate = mergeQuestionObjects(candidate, liveQ);
            }
            finalQ = candidate;
          }

          buildQuestionMarkdownFromData(finalQ, qNumber);
          saveInQuestionCache(cache, finalQ);
          results.push(finalQ);

          if (syncToApp && finalQ) {
            broadcastQuestionToAppTabs(finalQ, targetBank);
          }

          chrome.storage.local.set({
            qbankly_batch_progress: {
              current: i + 1,
              total: items.length,
              qid: finalQ ? finalQ.qid : qInternalId,
              timestamp: Date.now()
            }
          });
        }

        await enqueueStorageOp(
          () =>
            new Promise((resolve) => {
              chrome.storage.local.set(
                {
                  [QUESTION_CACHE_STORAGE_KEY]: cache,
                  qbankly_batch_progress: null
                },
                resolve
              );
            })
        );

        sendResponse({ success: true, questions: results });
      } catch (err) {
        chrome.storage.local.set({ qbankly_batch_progress: null });
        sendResponse({
          success: false,
          error: `Erro no carregamento em lote: ${err && err.message ? err.message : String(err)}`
        });
      }
    })();
    return true;
  }

  // --- G. Gerenciamento da Fila de Sessão (Adicionar, Remover, Limpar) ---
  if (request.type === 'ADD_TO_QBANKLY_QUEUE') {
    const q = request.question;
    if (q) {
      buildQuestionMarkdownFromData(q, q.questionNumber || 1);
      addQuestionToSessionQueue(q, false, false);
    }
    sendResponse({ success: true, question: q });
    return true;
  }

  if (request.type === 'CLEAR_QBANKLY_QUEUE') {
    chrome.storage.local.set({ qbankly_session_queue: [] }, () => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.type === 'REMOVE_FROM_QBANKLY_QUEUE') {
    const targetKey = String(request.qid || request.internalQuestionId || '');
    chrome.storage.local.get(['qbankly_session_queue'], (res) => {
      const queue = Array.isArray(res.qbankly_session_queue) ? res.qbankly_session_queue : [];
      const filtered = queue.filter(
        (item) => String(item.internalQuestionId || item.qid) !== targetKey && String(item.qid) !== targetKey
      );
      chrome.storage.local.set({ qbankly_session_queue: filtered }, () => {
        sendResponse({ success: true, queue: filtered });
      });
    });
    return true;
  }

  // =========================================================================
  // FUNCIONALIDADES ORIGINAIS DO ASSISTENTE (PACER, FLASHCARDS, NOTAS, ANKING)
  // =========================================================================

  // 0. Sincronização e Ação do Pacer de Questões
  if (request.type === 'DISPATCH_PACER_ACTION') {
    const actionPayload = request.action || request.payload || {};

    chrome.storage.local.set({
      pacer_action: actionPayload,
      last_pacer_action_timestamp: Date.now()
    });

    chrome.tabs.query({}, (tabs) => {
      const appTabs = tabs.filter((t) => {
        if (!t.url) return false;
        const u = t.url.toLowerCase();
        const title = (t.title || '').toLowerCase();
        return (
          u.includes('/pacer') ||
          u.includes('/tracker') ||
          u.includes('/questions') ||
          u.includes('/questoes') ||
          u.includes('/flashcards') ||
          u.includes('localhost:') ||
          u.includes('.run.app') ||
          u.includes('.web.app') ||
          u.includes('aistudio.google.com') ||
          title.includes('usmle') ||
          title.includes('study tools') ||
          title.includes('pacer') ||
          title.includes('cardblocks')
        );
      });

      appTabs.forEach((tab) => {
        if (tab.id) {
          try {
            chrome.scripting
              .executeScript({
                target: { tabId: tab.id },
                func: (actData) => {
                  window.postMessage(actData, '*');
                  window.dispatchEvent(new CustomEvent('pacer_action', { detail: actData }));
                  try {
                    localStorage.setItem('pacer_action', JSON.stringify(actData));
                  } catch (e) {}
                  try {
                    const bc = new BroadcastChannel('usmle_pacer_sync');
                    bc.postMessage(actData);
                    setTimeout(() => bc.close(), 1000);
                  } catch (e) {}
                },
                args: [actionPayload]
              })
              .catch(() => {});
          } catch (e) {}
        }
      });

      chrome.storage.local.get(['last_connected_app_url'], (store) => {
        if (store.last_connected_app_url) {
          try {
            const origin = new URL(store.last_connected_app_url).origin;
            fetch(`${origin}/api/pacer-action`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(actionPayload)
            }).catch(() => {});
          } catch (e) {}
        }
      });

      sendResponse({ success: true, count: appTabs.length });
    });

    return true;
  }

  // 1. Sincronização e Importação de Questões
  if (request.type === 'DISPATCH_QUESTION_DATA') {
    const questionData = request.questionData || {};
    const bankName = request.bankName || 'UWorld Step 1';
    broadcastQuestionToAppTabs(questionData, bankName);
    sendResponse({ success: true });
    return true;
  }

  // 2. Criação / Disparo de Flashcard
  if (request.type === 'DISPATCH_FLASHCARD_DATA') {
    const cardData = request.cardData || {};

    chrome.storage.local.set({
      pending_flashcard_import: cardData,
      pending_flashcard_timestamp: Date.now()
    });

    chrome.storage.local.get(['last_connected_app_url'], (store) => {
      const baseOrigin = getCleanAppOrigin(store.last_connected_app_url, true);

      const flashcardsUrl = `${baseOrigin}/flashcards?tab=browse&action=create_card`;

      chrome.tabs.query({}, (tabs) => {
        let matchedTab = tabs.find((t) => {
          if (!t.url || isQBankDomain(t.url)) return false;
          const u = t.url.toLowerCase();
          return (
            u.includes('/flashcards') ||
            u.includes('tab=browse') ||
            u.includes('action=create_card') ||
            u.includes('newcard=true')
          );
        });

        if (!matchedTab) {
          matchedTab = tabs.find((t) => {
            if (!t.url || isQBankDomain(t.url)) return false;
            const title = (t.title || '').toLowerCase();
            const u = (t.url || '').toLowerCase();
            const matchTitle =
              title.includes('study tools') ||
              title.includes('flashcard') ||
              title.includes('cardblocks') ||
              title.includes('uworld assistant');
            const matchDomain =
              u.includes('localhost:') ||
              u.includes('.run.app') ||
              u.includes('.web.app') ||
              u.includes('aistudio.google.com');
            return matchTitle || matchDomain;
          });
        }

        if (matchedTab && matchedTab.id) {
          if (matchedTab.url && !isQBankDomain(matchedTab.url)) {
            chrome.storage.local.set({ last_connected_app_url: matchedTab.url });
          }

          if (matchedTab.windowId) {
            chrome.windows.update(matchedTab.windowId, { focused: true }, () => {});
          }

          const isAlreadyOnFlashcards = matchedTab.url && matchedTab.url.includes('/flashcards');
          if (!isAlreadyOnFlashcards) {
            try {
              const tabOrigin = new URL(matchedTab.url).origin;
              chrome.tabs.update(
                matchedTab.id,
                { active: true, url: `${tabOrigin}/flashcards?tab=browse&action=create_card` },
                () => {}
              );
            } catch (e) {
              chrome.tabs.update(matchedTab.id, { active: true }, () => {});
            }
          } else {
            chrome.tabs.update(matchedTab.id, { active: true }, () => {});
          }

          try {
            chrome.scripting
              .executeScript({
                target: { tabId: matchedTab.id },
                func: (data) => {
                  try {
                    localStorage.setItem('pending_flashcard_import', JSON.stringify(data));
                  } catch (e) {}
                  window.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: data }, '*');
                  window.dispatchEvent(new CustomEvent('usmle_generate_flashcard', { detail: data }));
                  try {
                    const bc = new BroadcastChannel('usmle_flashcards_sync');
                    bc.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: data });
                    setTimeout(() => bc.close(), 1000);
                  } catch (e) {}
                },
                args: [cardData]
              })
              .catch(() => {});
          } catch (e) {}

          chrome.tabs.sendMessage(
            matchedTab.id,
            {
              type: 'USMLE_GENERATE_FLASHCARD',
              payload: cardData
            },
            () => {
              if (chrome.runtime.lastError) {}
            }
          );

          sendResponse({ success: true, openedNew: false, tabId: matchedTab.id });
        } else {
          chrome.tabs.create({ url: flashcardsUrl }, (newTab) => {
            if (newTab && newTab.id) {
              const listener = (tabId, info) => {
                if (tabId === newTab.id && info.status === 'complete') {
                  chrome.tabs.onUpdated.removeListener(listener);
                  setTimeout(() => {
                    try {
                      chrome.scripting
                        .executeScript({
                          target: { tabId: newTab.id },
                          func: (data) => {
                            try {
                              localStorage.setItem('pending_flashcard_import', JSON.stringify(data));
                            } catch (e) {}
                            window.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: data }, '*');
                            window.dispatchEvent(
                              new CustomEvent('usmle_generate_flashcard', { detail: data })
                            );
                            try {
                              const bc = new BroadcastChannel('usmle_flashcards_sync');
                              bc.postMessage({ type: 'USMLE_GENERATE_FLASHCARD', payload: data });
                              setTimeout(() => bc.close(), 1000);
                            } catch (e) {}
                          },
                          args: [cardData]
                        })
                        .catch(() => {});
                    } catch (e) {}
                  }, 800);
                }
              };
              chrome.tabs.onUpdated.addListener(listener);
            }
            sendResponse({ success: true, openedNew: true, tabId: newTab?.id });
          });
        }
      });
    });

    return true;
  }

  // 2.1 Criação / Disparo de Notas no Caderno de Estudos
  if (request.type === 'DISPATCH_NOTE_DATA') {
    const questionData = request.questionData || {};
    const qid = questionData.qid || questionData.questionId || '';

    chrome.storage.local.set({
      pending_note_import: questionData,
      pending_note_timestamp: Date.now()
    });

    chrome.storage.local.get(['last_connected_app_url'], (store) => {
      const baseOrigin = getCleanAppOrigin(store.last_connected_app_url, true);

      const notebooksUrl = `${baseOrigin}/notebooks?action=create_note${qid ? `&qid=${qid}` : ''}`;

      chrome.tabs.query({}, (tabs) => {
        let matchedTab = tabs.find((t) => {
          if (!t.url || isQBankDomain(t.url)) return false;
          const u = t.url.toLowerCase();
          return u.includes('/notebooks') || u.includes('/cadernos') || u.includes('/notes');
        });

        if (!matchedTab) {
          matchedTab = tabs.find((t) => {
            if (!t.url || isQBankDomain(t.url)) return false;
            const title = (t.title || '').toLowerCase();
            const u = (t.url || '').toLowerCase();
            const matchTitle =
              title.includes('study tools') ||
              title.includes('cardblocks') ||
              title.includes('uworld assistant');
            const matchDomain =
              u.includes('localhost:') ||
              u.includes('.run.app') ||
              u.includes('.web.app') ||
              u.includes('aistudio.google.com');
            return matchTitle || matchDomain;
          });
        }

        if (matchedTab && matchedTab.id) {
          if (matchedTab.windowId) {
            chrome.windows.update(matchedTab.windowId, { focused: true }, () => {});
          }

          const isAlreadyOnNotebooks =
            matchedTab.url &&
            (matchedTab.url.includes('/notebooks') || matchedTab.url.includes('/cadernos'));
          if (!isAlreadyOnNotebooks) {
            try {
              const tabOrigin = new URL(matchedTab.url).origin;
              chrome.tabs.update(
                matchedTab.id,
                {
                  active: true,
                  url: `${tabOrigin}/notebooks?action=create_note${qid ? `&qid=${qid}` : ''}`
                },
                () => {}
              );
            } catch (e) {
              chrome.tabs.update(matchedTab.id, { active: true }, () => {});
            }
          } else {
            chrome.tabs.update(matchedTab.id, { active: true }, () => {});
          }

          try {
            chrome.scripting
              .executeScript({
                target: { tabId: matchedTab.id },
                func: (data) => {
                  try {
                    localStorage.setItem('pending_note_import', JSON.stringify(data));
                  } catch (e) {}
                  window.postMessage({ type: 'CREATE_NOTE_FROM_QUESTION', question: data }, '*');
                  window.dispatchEvent(
                    new CustomEvent('usmle_create_note', {
                      detail: { type: 'CREATE_NOTE_FROM_QUESTION', question: data }
                    })
                  );
                  try {
                    const bc = new BroadcastChannel('usmle_qbank_sync');
                    bc.postMessage({ type: 'CREATE_NOTE_FROM_QUESTION', question: data });
                    setTimeout(() => bc.close(), 1000);
                  } catch (e) {}
                },
                args: [questionData]
              })
              .catch(() => {});
          } catch (e) {}

          sendResponse({ success: true, openedNew: false, tabId: matchedTab.id });
        } else {
          chrome.tabs.create({ url: notebooksUrl }, (newTab) => {
            if (newTab && newTab.id) {
              const listener = (tabId, info) => {
                if (tabId === newTab.id && info.status === 'complete') {
                  chrome.tabs.onUpdated.removeListener(listener);
                  setTimeout(() => {
                    try {
                      chrome.scripting
                        .executeScript({
                          target: { tabId: newTab.id },
                          func: (data) => {
                            try {
                              localStorage.setItem('pending_note_import', JSON.stringify(data));
                            } catch (e) {}
                            window.postMessage(
                              { type: 'CREATE_NOTE_FROM_QUESTION', question: data },
                              '*'
                            );
                            window.dispatchEvent(
                              new CustomEvent('usmle_create_note', {
                                detail: { type: 'CREATE_NOTE_FROM_QUESTION', question: data }
                              })
                            );
                            try {
                              const bc = new BroadcastChannel('usmle_qbank_sync');
                              bc.postMessage({ type: 'CREATE_NOTE_FROM_QUESTION', question: data });
                              setTimeout(() => bc.close(), 1000);
                            } catch (e) {}
                          },
                          args: [questionData]
                        })
                        .catch(() => {});
                    } catch (e) {}
                  }, 800);
                }
              };
              chrome.tabs.onUpdated.addListener(listener);
            }
            sendResponse({ success: true, openedNew: true, tabId: newTab?.id });
          });
        }
      });
    });

    return true;
  }

  // 3. Sincronização do Catálogo de Cards
  if (request.type === 'STORE_CARDS_CATALOG') {
    const cards = request.cards || [];
    const appUrl = request.appUrl;
    const updateObj = { cardblocks_qbank_cards: cards };
    if (appUrl && !isQBankDomain(appUrl)) {
      updateObj.last_connected_app_url = appUrl;
    }
    chrome.storage.local.set(updateObj, () => {
      sendResponse({ success: true, count: cards.length });
    });
    return true;
  }

  // 4. Busca de Cards Correspondentes via Servidor
  if (request.type === 'FETCH_MATCHING_CARDS') {
    const qid = request.qid;
    chrome.storage.local.get(
      ['last_connected_app_url', 'cardblocks_qbank_cards'],
      async (store) => {
        let matching = [];
        const cleanQid = (qid || '')
          .toString()
          .replace(/^(?:qid|id|q|#)[:\-_]*/i, '')
          .trim();
        const numQid = cleanQid.replace(/^0+/, '') || cleanQid;

        const cards = store.cardblocks_qbank_cards || [];
        matching = cards.filter((c) => {
          if (!c) return false;
          if (c.qids && Array.isArray(c.qids)) {
            if (c.qids.includes(cleanQid) || c.qids.includes(numQid)) return true;
          }
          if (c.questionId) {
            const cq = c.questionId
              .toString()
              .replace(/^(?:qid|id|q|#)[:\-_]*/i, '')
              .trim();
            if (cq === cleanQid || cq === numQid) return true;
          }
          if (c.deckName && typeof c.deckName === 'string') {
            const dn = c.deckName.toLowerCase();
            if (dn.includes(cleanQid.toLowerCase()) || dn.includes(numQid.toLowerCase()))
              return true;
          }
          if (c.tags && Array.isArray(c.tags)) {
            return c.tags.some((t) => {
              if (!t) return false;
              const tClean = t.replace(/^(?:qid|id|uworld|amboss|#)[:\-_]*/i, '').trim();
              return tClean === cleanQid || tClean === numQid || t.includes(cleanQid);
            });
          }
          return false;
        });

        if (matching.length === 0) {
          try {
            const origin = getCleanAppOrigin(store.last_connected_app_url, true);
            const res = await fetch(
              `${origin}/api/matching-cards?qid=${encodeURIComponent(cleanQid)}`
            );
            if (res.ok) {
              const data = await res.json();
              if (data && Array.isArray(data.cards)) {
                matching = data.cards;
              }
            }
          } catch (e) {}
        }

        sendResponse({ success: true, cards: matching });
      }
    );
    return true;
  }

  // 5. Execução de Ação de Card (Ativar, Agendar, etc.) com Broadcast Universal
  if (request.type === 'DISPATCH_CARD_ACTION') {
    const { cardId, action, qid } = request.payload || {};

    chrome.storage.local.get(
      ['cardblocks_qbank_cards', 'last_connected_app_url'],
      (store) => {
        let cards = store.cardblocks_qbank_cards || [];
        const card = cards.find((c) => c.id === cardId);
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
          chrome.storage.local.set({ cardblocks_qbank_cards: cards });
        }

        chrome.tabs.query({}, (tabs) => {
          tabs.forEach((tab) => {
            if (
              tab.id &&
              tab.url &&
              !isQBankDomain(tab.url) &&
              (tab.url.includes('/flashcards') ||
                tab.url.includes('/questions') ||
                tab.url.includes('localhost:') ||
                tab.url.includes('.run.app'))
            ) {
              try {
                chrome.scripting
                  .executeScript({
                    target: { tabId: tab.id },
                    func: (actPayload) => {
                      window.postMessage({ type: 'CARD_ACTION', payload: actPayload }, '*');
                      window.dispatchEvent(
                        new CustomEvent('usmle_card_action', { detail: actPayload })
                      );
                      try {
                        const bc = new BroadcastChannel('usmle_flashcards_sync');
                        bc.postMessage({ type: 'CARD_ACTION', payload: actPayload });
                        setTimeout(() => bc.close(), 1000);
                      } catch (e) {}
                    },
                    args: [{ cardId, action, qid }]
                  })
                  .catch(() => {});
              } catch (e) {}
            }
          });
        });

        try {
          const origin = getCleanAppOrigin(store.last_connected_app_url, true);
          fetch(`${origin}/api/card-action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cardId, action, qid })
          }).catch(() => {});
        } catch (e) {}

        sendResponse({ success: true });
      }
    );
    return true;
  }

  // =========================================================================
  // 6. CONTROLE REMOTO MOBILE (QR CODE) & TRADUÇÃO BILÍNGUE (EN <-> PT-BR)
  // =========================================================================

  // A. Obter ou Gerar Room ID de Pareamento Mobile
  if (request.type === 'GET_OR_CREATE_REMOTE_ROOM') {
    chrome.storage.local.get(
      ['qbankly_remote_room_id', 'last_connected_app_url', 'qbankly_remote_app_origin'],
      (store) => {
        let roomId = store.qbankly_remote_room_id;
        if (!roomId || request.regenerate) {
          const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
          let code = 'QBK';
          for (let i = 0; i < 3; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
          }
          roomId = code;
          chrome.storage.local.set({ qbankly_remote_room_id: roomId });
        }

        // O QR Code escaneado pelo celular SEMPRE aponta para o domínio público na Vercel (https://usmle-study-tools.vercel.app)
        // a menos que o usuário tenha configurado manualmente outro domínio de produção válido.
        const appOrigin = getCleanAppOrigin(
          store.qbankly_remote_app_origin,
          false
        );

        ensureDesktopMqttRelay(roomId);

        sendResponse({
          success: true,
          roomId,
          appOrigin,
          remoteUrl: `${appOrigin}/remote?room=${encodeURIComponent(roomId)}`
        });
      }
    );
    return true;
  }

  // B. Salvar Room ID ou App Origin Customizado
  if (request.type === 'SET_REMOTE_ROOM_CONFIG') {
    const update = {};
    if (request.roomId) {
      update.qbankly_remote_room_id = String(request.roomId).trim().toUpperCase();
      ensureDesktopMqttRelay(update.qbankly_remote_room_id);
    }
    if (
      request.appOrigin &&
      !isQBankDomain(request.appOrigin) &&
      !isAiStudioVirtualDomain(request.appOrigin)
    ) {
      update.qbankly_remote_app_origin = String(request.appOrigin).trim().replace(/\/+$/, '');
    }
    chrome.storage.local.set(update, () => {
      sendResponse({ success: true, ...update });
    });
    return true;
  }

  // C. Enviar Estado da Questão Atual para a Sala Remota (via Cloud WebSocket MQTT + Fallback Local)
  if (request.type === 'REMOTE_PUSH_STATE') {
    (async () => {
      try {
        const senderTabId = sender && sender.tab && sender.tab.id ? sender.tab.id : null;
        const senderTabActive = Boolean(sender && sender.tab && sender.tab.active);
        const now = Date.now();

        // Impede que 2 abas abertas (ex: duas abas do Qbankly ou /history + /test) fiquem alternando o estado no celular!
        if (senderTabId !== null) {
          if (senderTabActive || request.force || activeRemoteSourceTabId === null || now - activeRemoteSourceLastPushAt > 8000) {
            activeRemoteSourceTabId = senderTabId;
            activeRemoteSourceLastPushAt = now;
          } else if (activeRemoteSourceTabId !== senderTabId) {
            // Outra aba de Q-Bank está ativa e sincronizando: ignora o push desta aba em segundo plano
            sendResponse({
              success: true,
              ignoredSecondaryTab: true,
              mobileConnected: now - mqttMobileLastSeenAt < 35000,
              commands: []
            });
            return;
          } else {
            activeRemoteSourceLastPushAt = now;
          }
        }

        const store = await new Promise((resolve) =>
          chrome.storage.local.get(
            [
              'qbankly_remote_room_id',
              'qbankly_remote_app_origin',
              'last_connected_app_url',
              'pacer_state'
            ],
            resolve
          )
        );

        const roomId = String(request.roomId || store.qbankly_remote_room_id || 'QBK777')
          .trim()
          .toUpperCase();

        // 1. Garante conexão WebSocket em tempo real com os brokers MQTT Cloud (funciona 100% na Vercel sem backend)
        ensureDesktopMqttRelay(roomId);

        remoteStateSeqCounter += 1;
        const enrichedQData = request.questionData
          ? {
              ...request.questionData,
              seq: remoteStateSeqCounter,
              sourceTabId: senderTabId,
              updatedAt: now
            }
          : null;

        const snapshot = {
          type: 'STATE_UPDATE',
          roomId,
          seq: remoteStateSeqCounter,
          sourceTabId: senderTabId,
          state: enrichedQData,
          questionData: enrichedQData,
          pacerState: request.pacerState || store.pacer_state || null,
          ttsState: request.ttsState || null,
          translatedData: request.translatedData || null,
          desktopConnected: true,
          updatedAt: now
        };

        publishDesktopStateToMqtt(roomId, snapshot, Boolean(request.force));

        // Coleta comandos recebidos via MQTT WebSocket
        const allCommands = [...mqttPendingCommands];
        mqttPendingCommands = [];

        let mobileConnected = now - mqttMobileLastSeenAt < 35000;

        // 2. Fallback opcional para servidor local / preview se estiver aberto na mesma máquina
        const localOrigins = new Set();
        if (store.last_connected_app_url && !isQBankDomain(store.last_connected_app_url)) {
          const candidate = getCleanAppOrigin(store.last_connected_app_url, true);
          if (candidate.includes('localhost') || candidate.includes('.run.app')) {
            localOrigins.add(candidate);
          }
        }

        if (localOrigins.size > 0) {
          await Promise.all(
            Array.from(localOrigins).map(async (origin) => {
              try {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 1100);
                const res = await fetch(`${origin}/api/remote/state`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    roomId,
                    questionData: snapshot.questionData,
                    pacerState: snapshot.pacerState,
                    ttsState: snapshot.ttsState,
                    consumeCommands: true
                  }),
                  signal: controller.signal
                });
                clearTimeout(timer);
                if (res.ok) {
                  const data = await res.json();
                  if (data.mobileConnected) mobileConnected = true;
                  if (Array.isArray(data.commands) && data.commands.length > 0) {
                    allCommands.push(...data.commands);
                  }
                }
              } catch (e) {}
            })
          );
        }

        const seenCmdIds = new Set();
        const uniqueCommands = allCommands.filter((cmd) => {
          const id = cmd && (cmd.id || `${cmd.command}_${cmd.timestamp}`);
          if (!id || seenCmdIds.has(id)) return false;
          seenCmdIds.add(id);
          return true;
        });

        chrome.storage.local.set({
          qbankly_remote_mobile_connected: mobileConnected,
          qbankly_remote_last_sync: now
        });

        sendResponse({
          success: true,
          roomId,
          mobileConnected,
          commands: uniqueCommands
        });
      } catch (err) {
        sendResponse({ success: false, error: String(err) });
      }
    })();
    return true;
  }

  // D. Traduzir Texto Médico (EN -> PT-BR) via Google Translate GTX (Livre de CSP no Service Worker)
  if (request.type === 'REMOTE_TRANSLATE_TEXT') {
    (async () => {
      try {
        const rawText = String(request.text || '').trim();
        if (!rawText) {
          sendResponse({ success: true, translatedText: '' });
          return;
        }

        const clean = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const chunks = [];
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

        const translatedParts = [];
        for (const chunk of chunks) {
          const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(
            chunk
          )}`;
          const res = await fetch(url);
          if (res.ok) {
            const json = await res.json();
            if (Array.isArray(json) && Array.isArray(json[0])) {
              translatedParts.push(
                json[0].map((seg) => (seg && seg[0] ? seg[0] : '')).join('')
              );
            } else {
              translatedParts.push(chunk);
            }
          } else {
            translatedParts.push(chunk);
          }
        }

        sendResponse({
          success: true,
          translatedText: translatedParts.join(' ').trim()
        });
      } catch (err) {
        sendResponse({
          success: false,
          translatedText: request.text || '',
          error: String(err)
        });
      }
    })();
    return true;
  }
});

// =========================================================================
// 7. MOTOR CLOUD RELAY SERVERLESS (MQTT-OVER-WSS) PARA VERCEL & MOBILE
// Permite comunicação instantânea (< 40ms) entre a Extensão no PC (qbankly.app)
// e o Celular (https://usmle-study-tools.vercel.app/remote?room=...) sem servidor Node!
// =========================================================================

const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];

let activeMqttRoomId = null;
let mqttConnections = [];
let mqttPendingCommands = [];
let seenMqttCmdIds = new Set();
let mqttMobileLastSeenAt = 0;
let activeRemoteSourceTabId = null;
let activeRemoteSourceLastPushAt = 0;
let remoteStateSeqCounter = 0;
let lastMqttSnapshotByRoom = new Map();
let lastMqttPublishedHashByRoom = new Map();
let lastMqttPublishedTimeByRoom = new Map();

function mqttEncodeVarInt(len) {
  const bytes = [];
  do {
    let b = len % 128;
    len = Math.floor(len / 128);
    if (len > 0) b |= 128;
    bytes.push(b);
  } while (len > 0);
  return new Uint8Array(bytes);
}

function mqttEncodeUtf8(str) {
  const enc = new TextEncoder().encode(str);
  const out = new Uint8Array(2 + enc.length);
  out[0] = (enc.length >> 8) & 0xff;
  out[1] = enc.length & 0xff;
  out.set(enc, 2);
  return out;
}

function mqttConcatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function buildMqttConnectPacket(clientId) {
  const vh = new Uint8Array([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c]);
  const pl = mqttEncodeUtf8(clientId);
  return mqttConcatBytes(new Uint8Array([0x10]), mqttEncodeVarInt(vh.length + pl.length), vh, pl);
}

function buildMqttSubscribePacket(packetId, topic) {
  const vh = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const pl = mqttConcatBytes(mqttEncodeUtf8(topic), new Uint8Array([0x00]));
  return mqttConcatBytes(new Uint8Array([0x82]), mqttEncodeVarInt(vh.length + pl.length), vh, pl);
}

function buildMqttPublishPacket(topic, payloadStr, retain = false) {
  const t = mqttEncodeUtf8(topic);
  const p = new TextEncoder().encode(payloadStr);
  const header = new Uint8Array([0x30 | (retain ? 0x01 : 0x00)]);
  return mqttConcatBytes(header, mqttEncodeVarInt(t.length + p.length), t, p);
}

function parseIncomingMqttStream(buffer, onPublish) {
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

function handleIncomingMqttMessage(roomId, topic, payloadStr) {
  try {
    const data = JSON.parse(payloadStr);
    if (!data) return;

    if (topic.endsWith('/presence')) {
      if (data.role === 'mobile') {
        mqttMobileLastSeenAt = Date.now();
        chrome.storage.local.set({ qbankly_remote_mobile_connected: true });
        // Re-publica apenas quando o celular solicita explicitamente no handshake inicial (evita spam de snapshots antigos a cada 15s)
        if (data.requestState) {
          const cachedSnap = lastMqttSnapshotByRoom.get(roomId);
          if (cachedSnap) {
            publishDesktopStateToMqtt(roomId, cachedSnap, true);
          }
        }
      }
      return;
    }

    if (topic.endsWith('/cmd')) {
      mqttMobileLastSeenAt = Date.now();
      chrome.storage.local.set({ qbankly_remote_mobile_connected: true });

      const cmdType = String(
        (data.command && typeof data.command === 'object' ? data.command.type : data.command) ||
          data.type ||
          ''
      ).trim();
      if (!cmdType) return;

      const cmdPayload =
        (data.command && typeof data.command === 'object' ? data.command.payload : null) ||
        data.payload ||
        {};
      const cmdId = String(data.id || `mqtt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

      if (seenMqttCmdIds.has(cmdId)) return;
      seenMqttCmdIds.add(cmdId);
      if (seenMqttCmdIds.size > 300) {
        const first = seenMqttCmdIds.values().next().value;
        seenMqttCmdIds.delete(first);
      }

      const cmdObj = {
        id: cmdId,
        command: cmdType,
        payload: cmdPayload,
        timestamp: data.timestamp || Date.now()
      };

      if (cmdType === 'REQUEST_SYNC') {
        const cachedSnap = lastMqttSnapshotByRoom.get(roomId);
        if (cachedSnap) {
          publishDesktopStateToMqtt(roomId, cachedSnap, true);
        }
      }

      mqttPendingCommands.push(cmdObj);
      if (mqttPendingCommands.length > 40) {
        mqttPendingCommands.shift();
      }

      // Despacho instantâneo (0ms) APENAS para a aba dona da sessão remota (ou a aba ativa de /test)
      chrome.tabs.query({}, (tabs) => {
        const qbankTabs = tabs.filter((tab) => tab.id && tab.url && isQBankDomain(tab.url));
        const targetTab =
          qbankTabs.find((t) => t.id === activeRemoteSourceTabId) ||
          qbankTabs.find((t) => t.active && t.url && t.url.includes('/test')) ||
          qbankTabs.find((t) => t.url && t.url.includes('/test')) ||
          qbankTabs.find((t) => t.active) ||
          qbankTabs[0];

        if (targetTab && targetTab.id) {
          try {
            chrome.tabs.sendMessage(
              targetTab.id,
              {
                type: 'EXECUTE_REMOTE_COMMAND',
                commandObj: cmdObj
              },
              () => {
                const _ = chrome.runtime.lastError;
              }
            );
          } catch (e) {}
        }
      });
    }
  } catch (e) {}
}

function connectSingleMqttBroker(brokerUrl, roomId) {
  let ws = null;
  let rxBuffer = new Uint8Array(0);
  let pingTimer = null;
  let reconnectTimer = null;
  let isClosedExplicitly = false;

  const cmdTopic = `usmle-qbankly-v3/room/${roomId}/cmd`;
  const presenceTopic = `usmle-qbankly-v3/room/${roomId}/presence`;
  const stateTopic = `usmle-qbankly-v3/room/${roomId}/state`;

  const connect = () => {
    if (isClosedExplicitly || activeMqttRoomId !== roomId) return;
    try {
      ws = new WebSocket(brokerUrl, 'mqtt');
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        if (isClosedExplicitly) return;
        const clientId = `qbk_pc_${roomId}_${Math.random().toString(36).slice(2, 8)}`;
        ws.send(buildMqttConnectPacket(clientId));

        setTimeout(() => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          ws.send(buildMqttSubscribePacket(1, cmdTopic));
          ws.send(buildMqttSubscribePacket(2, presenceTopic));

          const cachedSnap = lastMqttSnapshotByRoom.get(roomId);
          if (cachedSnap) {
            try {
              ws.send(buildMqttPublishPacket(stateTopic, JSON.stringify(cachedSnap), true));
            } catch (e) {}
          }
        }, 120);

        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(new Uint8Array([0xc0, 0x00]));
            } catch (e) {}
          }
        }, 20000);
      };

      ws.onmessage = (evt) => {
        if (!evt.data) return;
        const chunk = new Uint8Array(evt.data);
        rxBuffer = mqttConcatBytes(rxBuffer, chunk);
        rxBuffer = parseIncomingMqttStream(rxBuffer, (topic, payloadStr) => {
          handleIncomingMqttMessage(roomId, topic, payloadStr);
        });
      };

      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (!isClosedExplicitly && activeMqttRoomId === roomId) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {};
    } catch (e) {
      if (!isClosedExplicitly && activeMqttRoomId === roomId) {
        reconnectTimer = setTimeout(connect, 3500);
      }
    }
  };

  connect();

  return {
    publishState(snapshotStr) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(buildMqttPublishPacket(stateTopic, snapshotStr, true));
        } catch (e) {}
      }
    },
    close() {
      isClosedExplicitly = true;
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try {
        if (ws) ws.close();
      } catch (e) {}
    }
  };
}

function ensureDesktopMqttRelay(roomId) {
  const cleanRoom = String(roomId || '').trim().toUpperCase();
  if (!cleanRoom || cleanRoom.length < 3) return;
  if (activeMqttRoomId === cleanRoom && mqttConnections.length > 0) return;

  for (const conn of mqttConnections) {
    try {
      conn.close();
    } catch (e) {}
  }
  mqttConnections = [];
  activeMqttRoomId = cleanRoom;

  for (const brokerUrl of MQTT_BROKERS) {
    mqttConnections.push(connectSingleMqttBroker(brokerUrl, cleanRoom));
  }
}

function publishDesktopStateToMqtt(roomId, snapshot, force = false) {
  const cleanRoom = String(roomId || '').trim().toUpperCase();
  if (!cleanRoom || !snapshot || !snapshot.questionData) return;

  lastMqttSnapshotByRoom.set(cleanRoom, snapshot);

  const q = snapshot.questionData;
  const contentHash = JSON.stringify({
    qid: q.qid,
    qNum: q.questionNumber,
    phase: q.phase,
    isAnswered: q.isAnswered,
    selected: q.selectedChoice,
    correct: q.correctChoice,
    struck: q.struckChoices,
    stemLen: (q.stemText || '').length,
    expLen: (q.explanationText || '').length,
    ttsPlaying: q.tts && q.tts.isPlaying,
    ttsPhrase: q.tts && q.tts.currentPhraseIdx
  });

  const now = Date.now();
  const prevHash = lastMqttPublishedHashByRoom.get(cleanRoom);
  const prevTime = lastMqttPublishedTimeByRoom.get(cleanRoom) || 0;

  if (!force && prevHash === contentHash && now - prevTime < 3500) {
    return;
  }

  lastMqttPublishedHashByRoom.set(cleanRoom, contentHash);
  lastMqttPublishedTimeByRoom.set(cleanRoom, now);

  const jsonStr = JSON.stringify(snapshot);
  for (const conn of mqttConnections) {
    conn.publishState(jsonStr);
  }
}

// Inicializa o Relay MQTT automaticamente ao carregar o Service Worker se já houver sala criada
chrome.storage.local.get(['qbankly_remote_room_id'], (store) => {
  if (store && store.qbankly_remote_room_id) {
    ensureDesktopMqttRelay(store.qbankly_remote_room_id);
  }
});


