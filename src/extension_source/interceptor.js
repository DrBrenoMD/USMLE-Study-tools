// =========================================================================
// Qbankly API Interceptor (Manifest V3 - world: "MAIN")
// Intercepta chamadas fetch e XMLHttpRequest nativas da página do Qbankly
// para capturar o token JWT e as respostas JSON das questões em tempo real,
// com buffer de replay para garantir 0% de perda durante o carregamento inicial.
// =========================================================================

(function () {
  if (window.__qbanklyInterceptorInstalled) return;
  window.__qbanklyInterceptorInstalled = true;

  window.__qbanklyLastAuthToken = null;
  window.__qbanklyApiBuffer = [];

  function emitToExtension(type, payload) {
    try {
      const msg = {
        source: 'QBANKLY_MAIN_INTERCEPTOR',
        type: type,
        payload: payload,
        href: window.location.href,
        timestamp: Date.now()
      };

      if (type === 'QBANKLY_AUTH_TOKEN' && payload && payload.token) {
        window.__qbanklyLastAuthToken = payload.token;
      } else if (type === 'QBANKLY_API_RESPONSE' && payload) {
        window.__qbanklyApiBuffer.push(payload);
        if (window.__qbanklyApiBuffer.length > 80) {
          window.__qbanklyApiBuffer.shift();
        }
      }

      window.postMessage(msg, '*');
    } catch (e) {}
  }

  // Quando o content.js termina de carregar, ele solicita o replay do buffer inicial
  window.addEventListener('message', function (event) {
    if (!event.data || event.data.source !== 'QBANKLY_CONTENT_SCRIPT') return;
    if (event.data.type === 'QBANKLY_REQUEST_INTERCEPTOR_BUFFER') {
      try {
        scanStorageForJwt();
        if (window.__qbanklyLastAuthToken) {
          window.postMessage(
            {
              source: 'QBANKLY_MAIN_INTERCEPTOR',
              type: 'QBANKLY_AUTH_TOKEN',
              payload: { token: window.__qbanklyLastAuthToken },
              isReplay: true,
              href: window.location.href,
              timestamp: Date.now()
            },
            '*'
          );
        }
        const total = window.__qbanklyApiBuffer.length;
        for (let i = 0; i < total; i++) {
          window.postMessage(
            {
              source: 'QBANKLY_MAIN_INTERCEPTOR',
              type: 'QBANKLY_API_RESPONSE',
              payload: window.__qbanklyApiBuffer[i],
              isReplay: true,
              isLastReplay: i === total - 1,
              href: window.location.href,
              timestamp: Date.now()
            },
            '*'
          );
        }
        window.postMessage(
          {
            source: 'QBANKLY_MAIN_INTERCEPTOR',
            type: 'QBANKLY_BUFFER_REPLAY_DONE',
            count: total,
            href: window.location.href,
            timestamp: Date.now()
          },
          '*'
        );
      } catch (e) {}
    }
  });

  // Busca ativa por JWT salvo no localStorage / sessionStorage do Qbankly
  function scanStorageForJwt() {
    try {
      const jwtRegex = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
      const checkStorage = (storageObj) => {
        if (!storageObj) return;
        for (let i = 0; i < storageObj.length; i++) {
          const key = storageObj.key(i);
          if (!key) continue;
          const rawVal = storageObj.getItem(key);
          if (!rawVal) continue;
          const trimmed = rawVal.trim().replace(/^["']|["']$/g, '');
          if (trimmed.toLowerCase().startsWith('bearer eyj')) {
            emitToExtension('QBANKLY_AUTH_TOKEN', { token: trimmed });
            return;
          }
          if (jwtRegex.test(trimmed)) {
            emitToExtension('QBANKLY_AUTH_TOKEN', { token: 'Bearer ' + trimmed });
            return;
          }
          if (trimmed.startsWith('{') && (trimmed.includes('token') || trimmed.includes('eyJ'))) {
            const matchJwt = trimmed.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
            if (matchJwt && matchJwt[0]) {
              emitToExtension('QBANKLY_AUTH_TOKEN', { token: 'Bearer ' + matchJwt[0] });
              return;
            }
          }
        }
      };
      checkStorage(window.localStorage);
      checkStorage(window.sessionStorage);
    } catch (e) {}
  }

  scanStorageForJwt();
  setTimeout(scanStorageForJwt, 1500);

  function isRelevantApiUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    const lower = urlStr.toLowerCase();
    return (
      lower.includes('/api/') ||
      lower.includes('/history') ||
      lower.includes('questions') ||
      lower.includes('/content') ||
      lower.includes('/user-answers') ||
      lower.includes('/answer') ||
      lower.includes('/test')
    );
  }

  function extractAuthHeader(headers) {
    if (!headers) return null;
    try {
      if (typeof headers.get === 'function') {
        return headers.get('Authorization') || headers.get('authorization');
      }
      if (Array.isArray(headers)) {
        const found = headers.find(
          (h) => Array.isArray(h) && h[0] && h[0].toLowerCase() === 'authorization'
        );
        return found ? found[1] : null;
      }
      if (typeof headers === 'object') {
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === 'authorization') {
            return headers[k];
          }
        }
      }
    } catch (e) {}
    return null;
  }

  // 1. Interceptador de window.fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = async function (...args) {
      let reqUrl = '';
      try {
        const input = args[0];
        const init = args[1] || {};
        reqUrl = typeof input === 'string' ? input : (input && input.url) || '';

        const auth =
          extractAuthHeader(init.headers) ||
          (input && typeof input === 'object' ? extractAuthHeader(input.headers) : null);

        if (auth && typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
          emitToExtension('QBANKLY_AUTH_TOKEN', { token: auth });
        }
      } catch (e) {}

      const response = await originalFetch.apply(this, args);

      try {
        const finalUrl = response.url || reqUrl;
        if (isRelevantApiUrl(finalUrl)) {
          const clone = response.clone();
          clone
            .json()
            .then((data) => {
              if (data && typeof data === 'object') {
                emitToExtension('QBANKLY_API_RESPONSE', {
                  url: finalUrl,
                  data: data
                });
              }
            })
            .catch(() => {});
        }
      } catch (e) {}

      return response;
    };
  }

  // 2. Interceptador de XMLHttpRequest (caso o site utilize Axios / XHR)
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__qbanklyUrl = typeof url === 'string' ? url : String(url || '');
      this.__qbanklyMethod = method;
      return origOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
      try {
        if (
          header &&
          header.toLowerCase() === 'authorization' &&
          value &&
          String(value).toLowerCase().startsWith('bearer ')
        ) {
          emitToExtension('QBANKLY_AUTH_TOKEN', { token: value });
        }
      } catch (e) {}
      return origSetRequestHeader.call(this, header, value);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', function () {
        try {
          const url = this.responseURL || this.__qbanklyUrl || '';
          if (isRelevantApiUrl(url) && this.status >= 200 && this.status < 300) {
            if (this.responseType === '' || this.responseType === 'text') {
              const parsed = JSON.parse(this.responseText);
              if (parsed && typeof parsed === 'object') {
                emitToExtension('QBANKLY_API_RESPONSE', {
                  url: url,
                  data: parsed
                });
              }
            } else if (this.responseType === 'json' && this.response) {
              emitToExtension('QBANKLY_API_RESPONSE', {
                url: url,
                data: this.response
              });
            }
          }
        } catch (e) {}
      });
      return origSend.apply(this, args);
    };
  } catch (e) {}
})();
