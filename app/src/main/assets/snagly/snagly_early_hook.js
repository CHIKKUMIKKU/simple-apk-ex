(function () {
  if (window.__snaglyEarlyHooked) return;
  window.__snaglyEarlyHooked = true;
  window.__snaglyEarlyUrls = window.__snaglyEarlyUrls || [];

  var seen = new Set();
  var AD_PATH_RE = /(^|[\/._-])(vast|vmap|preroll|midroll|postroll|doubleclick|googlesyndication|googleadservices|imasdk|adserver|adserve|adtag|adunit|ad_?url|exoclick|juicyads|trafficjunky|popads|sponsor|commercial|companion)([\/._-]|$)/i;
  var AD_KEY_RE = /(preroll|midroll|postroll|vast|vmap|doubleclick|ad_?(?:url|tag|src|file|video|media|unit|slot|break|pod)|ads?|sponsor|companion|preview|thumb|thumbnail|poster|teaser|trailer)["']?\s*[:=]\s*["']?$/i;
  var MEDIA_RE = /\.(?:mp4|m4v|webm|mov|m3u8|mpd)(?![a-z0-9])(?:\?[^\s"'<>\\()]*)?/i;
  var SKIP_EXT_RE = /\.(m4s|ts|cmfv|cmfa|aac|mp3|ogg|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|css|wasm)(\?|#|$)/i;

  function reportUrl(rawUrl, hintLabel, kindHint) {
    try {
      if (!rawUrl || typeof rawUrl !== 'string') return;
      var trimmed = rawUrl.trim();
      if (!trimmed || /^(?:data|blob|javascript):/i.test(trimmed)) return;
      var abs = new URL(trimmed.startsWith('//') ? location.protocol + trimmed : trimmed, location.href).href;
      if (!/^https?:/i.test(abs) || AD_PATH_RE.test(abs)) return;
      var key = abs.split('#')[0];
      if (seen.has(key)) return;
      seen.add(key);
      var item = {
        url: abs,
        hintLabel: String(hintLabel || '').slice(0, 24),
        kind: kindHint || (/\.m3u8/i.test(abs) ? 'hls' : /\.mpd/i.test(abs) ? 'dash' : 'file')
      };
      window.__snaglyEarlyUrls.push(item);
      if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.onStreamObserved) {
        SnaglyBridge.onStreamObserved(location.href, JSON.stringify(item));
      }
    } catch (_) {}
  }

  function scanTextBlob(text, sourceUrl) {
    try {
      if (!text || typeof text !== 'string' || text.length > 600000) return;
      if (sourceUrl && AD_PATH_RE.test(String(sourceUrl))) return;
      if (!/\.(?:mp4|m3u8|mpd)/i.test(text)) return;
      var clean = text
        .replace(/\\u0026/gi, '&')
        .replace(/\\u002F/gi, '/')
        .replace(/\\x2F/gi, '/')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&');

      var reAbs = /(?:https?:)?\/\/[^\s"'<>\\()]+?\.(?:mp4|m4v|webm|mov|m3u8|mpd)(?![a-z0-9])(?:\?[^\s"'<>\\()]*)?/gi;
      var m;
      while ((m = reAbs.exec(clean)) !== null) {
        var ctxBefore = clean.slice(Math.max(0, m.index - 80), m.index);
        if (AD_KEY_RE.test(ctxBefore)) continue;
        var ctxAround = clean.slice(Math.max(0, m.index - 140), Math.min(clean.length, m.index + m[0].length + 140));
        if (/<(?:Ad|InLine|Wrapper|VAST|AdParameters|TrackingEvents)\b/i.test(ctxAround)) continue;
        var qm = /(?:label|quality|res|height|size)["']?\s*[:=]\s*["']?([^"',}\]]{1,20})/i.exec(ctxAround);
        reportUrl(m[0], qm ? qm[1] : '');
      }
    } catch (_) {}
  }

  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function () {
      var args = arguments;
      var reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      if (reqUrl && MEDIA_RE.test(reqUrl) && !SKIP_EXT_RE.test(reqUrl)) {
        reportUrl(reqUrl, '');
      }
      var p = origFetch.apply(this, args);
      try {
        if (!SKIP_EXT_RE.test(String(reqUrl)) && !AD_PATH_RE.test(String(reqUrl))) {
          p.then(function (res) {
            if (!res || !res.ok || typeof res.clone !== 'function') return;
            var ct = (res.headers && res.headers.get('content-type') || '').toLowerCase();
            if (/mpegurl/i.test(ct)) reportUrl(res.url || reqUrl, '', 'hls');
            else if (/dash\+xml/i.test(ct)) reportUrl(res.url || reqUrl, '', 'dash');
            else if (/json|xml|javascript|text/i.test(ct)) {
              res.clone().text().then(function (txt) {
                scanTextBlob(txt, reqUrl);
              }).catch(function () {});
            }
          }).catch(function () {});
        }
      } catch (_) {}
      return p;
    };
  }

  if (window.XMLHttpRequest && window.XMLHttpRequest.prototype) {
    var origOpen = window.XMLHttpRequest.prototype.open;
    var origSend = window.XMLHttpRequest.prototype.send;
    window.XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__snaglyReqUrl = typeof url === 'string' ? url : String(url || '');
      } catch (_) {}
      return origOpen.apply(this, arguments);
    };
    window.XMLHttpRequest.prototype.send = function () {
      try {
        var xhr = this;
        var url = xhr.__snaglyReqUrl || '';
        if (url && MEDIA_RE.test(url) && !SKIP_EXT_RE.test(url)) {
          reportUrl(url, '');
        }
        if (!SKIP_EXT_RE.test(url) && !AD_PATH_RE.test(url)) {
          xhr.addEventListener('loadend', function () {
            try {
              if (xhr.status < 200 || xhr.status >= 300) return;
              var ct = (xhr.getResponseHeader && xhr.getResponseHeader('content-type') || '').toLowerCase();
              if (/mpegurl/i.test(ct)) reportUrl(xhr.responseURL || url, '', 'hls');
              else if (/dash\+xml/i.test(ct)) reportUrl(xhr.responseURL || url, '', 'dash');
              else if ((!xhr.responseType || xhr.responseType === 'text') && /json|xml|javascript|text/i.test(ct)) {
                scanTextBlob(xhr.responseText || '', url);
              }
            } catch (_) {}
          }, { once: true });
        }
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  }

  function scanInlineScripts() {
    try {
      var scripts = document.scripts || [];
      for (var i = 0; i < scripts.length; i++) {
        var sc = scripts[i];
        if (!sc || sc.src) continue;
        var txt = sc.textContent || '';
        if (txt && /\.(?:mp4|m3u8|mpd)/i.test(txt)) scanTextBlob(txt, '');
      }
    } catch (_) {}
  }

  scanInlineScripts();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanInlineScripts, { once: true });
  }
})();
