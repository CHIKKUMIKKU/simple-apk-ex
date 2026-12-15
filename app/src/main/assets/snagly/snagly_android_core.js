(function (globalScope) {
  if (globalScope.SnaglyCore) return;

  var pendingFetches = new Map();
  var pendingHeadless = new Map();
  var seqCounter = 0;
  var kvsCache = new Map();
  var cardLinkCache = new Map();
  var masterCache = new Map();

  globalScope.__snaglyNativeFetchDone = function (reqId, jsonStr) {
    var entry = pendingFetches.get(reqId);
    if (!entry) return;
    pendingFetches.delete(reqId);
    try {
      entry.resolve(JSON.parse(jsonStr));
    } catch (e) {
      entry.reject(e);
    }
  };

  globalScope.__snaglyHeadlessDone = function (reqId, jsonStr) {
    var entry = pendingHeadless.get(reqId);
    if (!entry) return;
    pendingHeadless.delete(reqId);
    try {
      entry.resolve(JSON.parse(jsonStr));
    } catch (e) {
      entry.resolve(null);
    }
  };

  function b64ToBytes(b64) {
    if (!b64) return new Uint8Array(0);
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function nativeFetch(url, opts) {
    opts = opts || {};
    if (typeof SnaglyBridge === 'undefined' || !SnaglyBridge.nativeFetch) {
      return Promise.reject(new Error('Bridge unavailable'));
    }
    var reqId = 'nf_' + (++seqCounter) + '_' + Date.now();
    var method = (opts.method || 'GET').toUpperCase();
    var headersJson = opts.headers ? JSON.stringify(opts.headers) : '';
    var rangeHeader = opts.range ? ('bytes=' + opts.range[0] + '-' + opts.range[1]) : (opts.rangeHeader || '');
    var binary = !!opts.binary;

    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pendingFetches.has(reqId)) {
          pendingFetches.delete(reqId);
          reject(new Error('Request timed out'));
        }
      }, opts.timeoutMs || 12000);

      pendingFetches.set(reqId, {
        resolve: function (res) { clearTimeout(timer); resolve(res); },
        reject: function (err) { clearTimeout(timer); reject(err); }
      });

      try {
        SnaglyBridge.nativeFetch(reqId, String(url), method, headersJson, rangeHeader, binary);
      } catch (e) {
        clearTimeout(timer);
        pendingFetches.delete(reqId);
        reject(e);
      }
    });
  }

  function resolveViaHeadlessWebView(targetUrl) {
    if (typeof SnaglyBridge === 'undefined' || !SnaglyBridge.resolveCardLinkHeadless) {
      return Promise.resolve(null);
    }
    var reqId = 'hl_' + (++seqCounter) + '_' + Date.now();
    return new Promise(function (resolve) {
      var timer = setTimeout(function () {
        pendingHeadless.delete(reqId);
        resolve(null);
      }, 17000);
      pendingHeadless.set(reqId, {
        resolve: function (val) { clearTimeout(timer); resolve(val); }
      });
      try {
        SnaglyBridge.resolveCardLinkHeadless(reqId, targetUrl);
      } catch (_) {
        clearTimeout(timer);
        pendingHeadless.delete(reqId);
        resolve(null);
      }
    });
  }

  // Override HLS network helpers to bypass CORS via SnaglyBridge.nativeFetch
  if (globalScope.HLS) {
    globalScope.HLS.fetchBuf = async function (url, opts) {
      opts = opts || {};
      var res = await nativeFetch(url, {
        method: 'GET',
        headers: opts.headers || {},
        range: opts.range || null,
        binary: true,
        timeoutMs: 11000
      });
      if (!res || !res.ok) {
        throw new globalScope.HLS.HttpError(res ? res.status : 0);
      }
      return b64ToBytes(res.base64 || '');
    };

    globalScope.HLS.fetchText = async function (url, opts) {
      opts = opts || {};
      var res = await nativeFetch(url, {
        method: 'GET',
        headers: opts.headers || {},
        binary: false,
        timeoutMs: 11000
      });
      if (!res || !res.ok) {
        throw new globalScope.HLS.HttpError(res ? res.status : 0);
      }
      return res.text || '';
    };

    globalScope.HLS.fetchPrefix = async function (url, byteCount, opts) {
      opts = opts || {};
      var res = await nativeFetch(url, {
        method: 'GET',
        headers: opts.headers || {},
        range: [0, Math.max(1023, (byteCount || 524288) - 1)],
        binary: true,
        timeoutMs: 10000
      });
      if (!res || !res.ok) {
        throw new globalScope.HLS.HttpError(res ? res.status : 0);
      }
      return b64ToBytes(res.base64 || '');
    };

    globalScope.HLS.probeFile = async function (url, opts) {
      opts = opts || {};
      var hdrs = opts.headers || {};
      var badCt = function (ct) {
        ct = String(ct || '').toLowerCase();
        return !!ct && /(text\/html|text\/plain|application\/json|application\/xml|image\/)/i.test(ct);
      };
      try {
        var r1 = await nativeFetch(url, { method: 'HEAD', headers: hdrs, timeoutMs: 8000 });
        if (r1 && r1.ok && !badCt(r1.headers && r1.headers['content-type'])) {
          var len = Number(r1.headers && r1.headers['content-length']) || 0;
          if (len > 0) return { ok: true, size: len, dead: false, finalUrl: r1.finalUrl || url };
        }
        if (r1 && (r1.status === 404 || r1.status === 410)) {
          return { ok: false, size: 0, dead: true, finalUrl: url };
        }
      } catch (_) {}

      try {
        var r2 = await nativeFetch(url, { method: 'GET', headers: hdrs, range: [0, 0], binary: true, timeoutMs: 8000 });
        if (r2 && r2.ok && !badCt(r2.headers && r2.headers['content-type'])) {
          var cr = /\/(\d+)\s*$/.exec((r2.headers && r2.headers['content-range']) || '');
          var sz = cr ? Number(cr[1]) : (Number(r2.headers && r2.headers['content-length']) || 0);
          return { ok: true, size: sz, dead: false, finalUrl: r2.finalUrl || url };
        }
        return {
          ok: false,
          size: 0,
          dead: !!(r2 && (r2.status === 404 || r2.status === 410)),
          finalUrl: url
        };
      } catch (_) {
        return { ok: false, size: 0, dead: false, finalUrl: url };
      }
    };

    globalScope.HLS.sizeOf = async function (url, opts) {
      var p = await globalScope.HLS.probeFile(url, opts);
      return p.size || 0;
    };
  }

  // Override VimeoFix.fetchConfig to route through nativeFetch
  if (globalScope.VimeoFix) {
    var origVimeoParse = globalScope.VimeoFix.parseConfig;
    globalScope.VimeoFix.fetchConfig = async function (refOrUrl, tabUrl) {
      var ref = typeof refOrUrl === 'string'
        ? (globalScope.VimeoFix.extractIdAndHash(refOrUrl) || { id: '', hash: '', configUrl: refOrUrl, embedUrl: '' })
        : Object.assign({}, refOrUrl);
      if (!ref) return null;
      var configUrl = ref.configUrl || (ref.id ? ('https://player.vimeo.com/video/' + ref.id + '/config' + (ref.hash ? '?h=' + encodeURIComponent(ref.hash) : '')) : '');
      if (!configUrl) return null;
      var headers = { Referer: tabUrl || ref.embedUrl || 'https://vimeo.com/' };
      try {
        var r = await nativeFetch(configUrl, { headers: headers, timeoutMs: 9000 });
        if (r && r.ok && r.text) {
          var parsedJson = null;
          try { parsedJson = JSON.parse(r.text); } catch (_) {}
          if (parsedJson) {
            var parsed = origVimeoParse(parsedJson, configUrl);
            if (parsed) return { parsed: parsed, configUrl: configUrl, usedReferer: headers.Referer };
          }
        }
      } catch (_) {}
      return null;
    };
  }

  function hostOf(u) {
    try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (_) { return ''; }
  }

  function normUrl(u) {
    return String(u || '').split('#')[0];
  }

  function fmtSize(bytes) {
    var b = Number(bytes) || 0;
    if (!b) return '';
    var mb = b / 1048576;
    if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
    return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
  }

  function fmtResLabel(h, kind, isLive) {
    var n = Number(h) || 0;
    if (n >= 2160) return '4K (2160p)';
    if (n > 0) return n + 'p';
    if (isLive) return 'Live capture';
    if (kind === 'hls') return 'HLS';
    if (kind === 'dash') return 'DASH';
    return 'Video';
  }

  function buildReqHeaders(item, fallbackDoc) {
    var out = {};
    var rh = item && item.reqHeaders;
    var ref = (rh && (rh.referer || rh.Referer)) || '';
    var org = (rh && (rh.origin || rh.Origin)) || '';
    if (!ref) {
      var d = (item && item.docUrl) || fallbackDoc || '';
      if (/^https?:/i.test(d)) ref = d;
    }
    if (ref) out.Referer = ref;
    if (org) out.Origin = org;
    return out;
  }

  function normalizeBridgeHeaders(reqHdrs, fallbackRef) {
    var ref = (reqHdrs && (reqHdrs.Referer || reqHdrs.referer)) || '';
    var org = (reqHdrs && (reqHdrs.Origin || reqHdrs.origin)) || '';
    if (!ref && /^https?:/i.test(fallbackRef || '')) ref = fallbackRef;
    if (!ref && !org) return null;
    return { referer: ref, origin: org };
  }

  function estimateBitrateForHeight(h) {
    var n = Number(h) || 0;
    if (n >= 2160) return 14000000;
    if (n >= 1440) return 8000000;
    if (n >= 1080) return 4500000;
    if (n >= 720) return 2200000;
    if (n >= 480) return 1100000;
    if (n >= 360) return 650000;
    if (n > 0) return 400000;
    return 1800000;
  }

  function probeCurrentDom() {
    var players = [];
    var sources = [];
    var vimeoRefs = [];
    var seenSrc = new Set();
    var seenVim = new Set();
    var PREVIEW_RE = /(^|[\/._-])(preview|thumb|thumbnail|hover|teaser|trailer|promo|intro|outro|sample|mediabook|storyboard|sprite|mosaic|gif)([\/._-]|$)/i;
    var AD_SEL = "[class*='ad-playing'],[class*='ad-showing'],[class*='is-ad'],[class*='vjs-ad'],[class*='jw-flag-ads'],[data-ad-playing='true'],[class*='ima-'],[class*='vast']";

    var absUrl = function (raw) {
      var s = String(raw || '').trim();
      if (!s || /^(data|blob|javascript):/i.test(s)) return null;
      try {
        var href = new URL(s.startsWith('//') ? location.protocol + s : s, location.href).href;
        return /^https?:/i.test(href) ? href : null;
      } catch (_) { return null; }
    };

    var addSource = function (url, hintLabel, dur, fromPlayer, fromCluster) {
      if (!url || PREVIEW_RE.test(url)) return;
      var k = normUrl(url);
      if (seenSrc.has(k)) return;
      seenSrc.add(k);
      sources.push({
        url: url,
        hintLabel: hintLabel || '',
        dur: dur || 0,
        fromPlayer: !!fromPlayer,
        fromCluster: !!fromCluster
      });
    };

    try {
      document.querySelectorAll('video').forEach(function (v) {
        if (v.closest(AD_SEL)) return;
        var rect = v.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.width < 110 && rect.height < 64) return;
        var dur = Number.isFinite(v.duration) ? v.duration : 0;
        var src = absUrl(v.currentSrc || v.src || '');
        if (src && !PREVIEW_RE.test(src)) {
          players.push({
            src: src,
            w: v.videoWidth || 0,
            h: v.videoHeight || 0,
            dur: dur,
            playing: !v.paused && !v.ended && v.readyState > 2,
            area: Math.round(rect.width * rect.height)
          });
        }
        v.querySelectorAll('source').forEach(function (s) {
          var u = absUrl(s.src || s.getAttribute('src'));
          if (u) {
            var lbl = s.getAttribute('label') || s.getAttribute('title') || s.getAttribute('size') || s.getAttribute('res') || s.getAttribute('data-res') || '';
            addSource(u, lbl, dur, true, true);
          }
        });
      });

      if (Array.isArray(window.__snaglyEarlyUrls)) {
        window.__snaglyEarlyUrls.forEach(function (x) {
          if (x && x.url) addSource(x.url, x.hintLabel || '', 0, false, true);
        });
      }

      if (typeof performance !== 'undefined' && performance.getEntriesByType) {
        performance.getEntriesByType('resource').forEach(function (entry) {
          if (/\.(mp4|m4v|webm|mov|m3u8|mpd)(\?|#|$)/i.test(entry.name)) {
            addSource(entry.name, '', 0, false, true);
          }
        });
      }

      document.querySelectorAll('script:not([src])').forEach(function (sc) {
        var txt = (sc.textContent || '')
          .replace(/\\u0026/gi, '&')
          .replace(/\\u002F/gi, '/')
          .replace(/\\x2F/gi, '/')
          .replace(/\\\//g, '/')
          .replace(/&amp;/g, '&');
        if (!txt || txt.length > 500000 || !/\.(mp4|m4v|webm|mov|m3u8|mpd)/i.test(txt)) return;
        var matches = txt.match(/(?:https?:)?\/\/[^\s"'<>\\()]+?\.(?:mp4|m4v|webm|mov|m3u8|mpd)(?![a-z0-9])(?:\?[^\s"'<>\\()]*)?/gi) || [];
        matches.slice(0, 30).forEach(function (m) {
          var u = absUrl(m);
          if (u) addSource(u, '', 0, false, true);
        });
      });

      if (globalScope.VimeoFix) {
        var htmlAll = (document.documentElement ? document.documentElement.innerHTML : '').slice(0, 350000);
        globalScope.VimeoFix.extractRefsFromHtml(htmlAll, location.href).forEach(function (r) {
          var k = r.id + '|' + (r.hash || '');
          if (!seenVim.has(k)) {
            seenVim.add(k);
            vimeoRefs.push(r);
          }
        });
      }
    } catch (_) {}

    return { players: players, sources: sources, vimeoRefs: vimeoRefs };
  }

  async function findMasterFor(mediaUrl, reqHdrs) {
    var cacheKey = mediaUrl + '|' + ((reqHdrs && reqHdrs.Referer) || '');
    if (masterCache.has(cacheKey)) return masterCache.get(cacheKey);
    var p = (async function () {
      var u;
      try { u = new URL(mediaUrl); } catch (_) { return null; }
      var parts = u.pathname.split('/');
      parts.pop();
      var dirs = [parts.join('/') + '/'];
      if (parts.length > 1) dirs.push(parts.slice(0, -1).join('/') + '/');
      var names = ['master.m3u8', 'playlist.m3u8', 'index.m3u8', 'hls.m3u8', 'manifest.m3u8'];
      var candidates = [];
      for (var d of dirs) {
        for (var n of names) {
          var cand = u.origin + d + n + u.search;
          if (new URL(cand).pathname !== u.pathname && !candidates.includes(cand)) {
            candidates.push(cand);
          }
        }
      }
      for (var c of candidates) {
        try {
          var text = await globalScope.HLS.fetchText(c, { tries: 1, headers: reqHdrs || {} });
          if (text && /#EXT-X-STREAM-INF/i.test(text)) {
            var parsed = globalScope.HLS.parseMaster(text, c);
            if (parsed && parsed.variants && parsed.variants.length >= 2) {
              return { url: c, text: text };
            }
          }
        } catch (_) {}
      }
      return null;
    })().catch(function () { return null; });
    masterCache.set(cacheKey, p);
    return p;
  }

  async function kvsVariantsForPage(pageUrl) {
    if (kvsCache.has(pageUrl)) return kvsCache.get(pageUrl);
    var list = [];
    try {
      var r = await nativeFetch(pageUrl, { headers: { Referer: pageUrl }, timeoutMs: 8000 });
      if (r && r.ok && r.text && typeof kvsParse === 'function') {
        list = kvsParse(r.text.slice(0, 3000000), pageUrl) || [];
      }
    } catch (_) {}
    kvsCache.set(pageUrl, list);
    return list;
  }

  async function expandMp4Siblings(candList, pageUrl) {
    var existing = new Set(candList.map(function (c) { return normUrl(c.url); }));
    var out = candList.slice();
    var tiers = [2160, 1440, 1080, 720, 480, 360];
    var probePromises = [];

    candList.forEach(function (item) {
      if (item.kind !== 'file' || item.audio) return;
      var m = /(^|[^0-9])(2160|1440|1080|720|480|360)(p?)(?=[^0-9]|$)/i.exec(item.url);
      if (!m) return;
      var reqHdrs = buildReqHeaders(item, pageUrl);
      tiers.forEach(function (t) {
        if (String(t) === m[2]) return;
        var altUrl = item.url.slice(0, m.index + m[1].length) + t + m[3] + item.url.slice(m.index + m[0].length);
        var clean = normUrl(altUrl);
        if (existing.has(clean)) return;
        existing.add(clean);
        probePromises.push(
          globalScope.HLS.probeFile(altUrl, { headers: reqHdrs }).then(function (p) {
            if (p && p.ok && p.size > 204800) {
              out.push({
                url: p.finalUrl || altUrl,
                kind: 'file',
                ext: item.ext || 'mp4',
                audio: false,
                size: p.size,
                h: t,
                dur: item.dur || 0,
                hintLabel: t + 'p',
                docUrl: item.docUrl || pageUrl,
                reqHeaders: item.reqHeaders || null,
                fromCluster: true,
                manual: true
              });
            }
          }).catch(function () {})
        );
      });
    });

    if (probePromises.length) {
      await Promise.all(probePromises.slice(0, 14));
    }
    return out;
  }

  async function analyzeStream(item, domProbe, pageUrl) {
    var players = (domProbe && domProbe.players) || [];
    var lead = players[0] || null;
    var reqHdrs = buildReqHeaders(item, pageUrl);
    var savedReqHdrs = normalizeBridgeHeaders(reqHdrs, item.docUrl || pageUrl);
    var base = {
      v: item,
      key: item.url,
      kind: item.kind || 'hls',
      ext: item.ext || 'mp4',
      audio: !!item.audio,
      fromDom: !!item.fromDom,
      fromNet: !!item.fromNet,
      fromCluster: !!item.fromCluster,
      reqHeaders: savedReqHdrs,
      docUrl: item.docUrl || pageUrl || '',
      title: item.title || ''
    };

    if (base.kind === 'file') {
      var cleanU = normUrl(item.url);
      var matchPlayer = players.find(function (p) { return p.src && normUrl(p.src) === cleanU; });
      var w = (matchPlayer ? matchPlayer.w : 0) || item.w || 0;
      var h = (matchPlayer ? matchPlayer.h : 0) || item.h || 0;
      var dur = (matchPlayer ? matchPlayer.dur : 0) || item.dur || (lead ? lead.dur : 0);
      var size = item.size || 0;

      var probed = await globalScope.HLS.probeFile(item.url, { headers: reqHdrs }).catch(function () { return { ok: false, dead: false, size: 0 }; });
      if (probed.dead) return null;
      if (probed.size > size) size = probed.size;
      if (!item.manual && size > 0 && size < 204800) return null;

      if (!h && !base.audio) {
        h = globalScope.Detect.inferRes(item.url, item.hintLabel || '');
      }
      if ((!h && !base.audio) || !dur) {
        try {
          var prefix = await globalScope.HLS.fetchPrefix(item.url, 524288, { headers: reqHdrs });
          if (!h && !base.audio) {
            var dims = globalScope.Detect.probeDims(prefix, item.ext || 'mp4');
            if (dims) { w = dims.w; h = dims.h; }
          }
          if (!dur && globalScope.Detect.probeDur) {
            var pd = globalScope.Detect.probeDur(prefix, item.ext || 'mp4');
            if (pd > 1) dur = pd;
          }
        } catch (_) {}
      }

      return Object.assign({}, base, {
        size: size,
        w: w,
        h: h,
        dur: dur,
        isLive: false,
        finalUrl: probed.finalUrl || item.url,
        stem: globalScope.Detect.stemKey(item.url),
        activePlayer: !!matchPlayer,
        preview: globalScope.Detect.isPreview(item.url, item.hintLabel || '')
      });
    }

    if (base.kind === 'dash') {
      var mpdText = '';
      try { mpdText = await globalScope.HLS.fetchText(item.url, { tries: 2, headers: reqHdrs }); } catch (_) {}
      if (!mpdText) return null;
      var mpd = globalScope.DASH.parseMpd(mpdText, item.url);
      if (!mpd || !mpd.variants.length) return null;
      var aud = mpd.audio && mpd.audio[0] ? mpd.audio[0] : null;
      var dashDur = mpd.live ? 0 : (mpd.dur || (mpd.variants[0] && mpd.variants[0].dur) || (lead ? lead.dur : 0) || 0);
      var qDash = mpd.variants.map(function (v, idx) {
        return {
          url: item.url,
          w: v.width,
          h: v.height,
          bw: v.bandwidth,
          fps: v.fps || 0,
          codecs: v.codecs || '',
          liveVariantIdx: idx,
          dashSegs: v.segs,
          dashAudioSegs: aud ? aud.segs : null,
          size: (!mpd.live && dashDur) ? Math.round(((v.bandwidth + (aud && aud.bw || 0)) * dashDur) / 8) : 0
        };
      });
      return Object.assign({}, base, {
        q: qDash,
        dur: dashDur,
        isLive: !!mpd.live,
        drm: !!mpd.drm,
        size: (qDash[0] && qDash[0].size) || 0,
        w: (qDash[0] && qDash[0].w) || 0,
        h: (qDash[0] && qDash[0].h) || 0,
        preview: false
      });
    }

    // HLS analysis
    var hlsText = '';
    try { hlsText = await globalScope.HLS.fetchText(item.url, { tries: 2, headers: reqHdrs }); } catch (_) {}
    var masterUrl = item.url;
    if (!hlsText) {
      var altMaster = await findMasterFor(item.url, reqHdrs);
      if (altMaster) {
        hlsText = altMaster.text;
        masterUrl = altMaster.url;
      }
    }
    if (!hlsText) {
      if (item.fromNet) {
        var hFallback = globalScope.Detect.inferRes(item.url, item.hintLabel || '') || item.h || (lead ? lead.h : 0);
        var durFb = item.dur || (lead ? lead.dur : 0) || 0;
        var estFb = durFb > 0 ? Math.round((estimateBitrateForHeight(hFallback) * durFb) / 8) : 0;
        return Object.assign({}, base, {
          q: [{ url: item.url, audioUrl: null, w: lead ? lead.w : 0, h: hFallback, bw: 0, fps: 0, codecs: '', size: estFb }],
          dur: durFb,
          isLive: false,
          drm: false,
          size: estFb,
          w: lead ? lead.w : 0,
          h: hFallback,
          preview: false
        });
      }
      return null;
    }

    if (!/#EXT-X-STREAM-INF/i.test(hlsText) && /#EXTINF/i.test(hlsText)) {
      var foundMaster = await findMasterFor(item.url, reqHdrs);
      if (foundMaster) {
        hlsText = foundMaster.text;
        masterUrl = foundMaster.url;
      }
    }

    var master = globalScope.HLS.parseMaster(hlsText, masterUrl);
    var totalDur = item.dur || (lead ? lead.dur : 0) || 0;
    var isDrm = !!item.drm;
    var isLive = false;
    var variantsOut = [];

    if (master && master.variants.length) {
      isDrm = isDrm || !!master.drm;
      var parsedMediaByUrl = new Map();
      for (var i = 0; i < Math.min(3, master.variants.length); i++) {
        try {
          var vUrl = master.variants[i].url;
          var vMediaTxt = await globalScope.HLS.fetchText(vUrl, { tries: 2, headers: reqHdrs });
          var vMedia = globalScope.HLS.parseMedia(vMediaTxt, vUrl);
          parsedMediaByUrl.set(vUrl, vMedia);
          if (vMedia.segments.length) {
            isLive = !vMedia.endlist;
            if (!isLive && vMedia.total > 0) totalDur = vMedia.total;
            else if (isLive) totalDur = 0;
            isDrm = isDrm || vMedia.drm;
            break;
          }
        } catch (_) {}
      }

      var dedupMap = new Set();
      var uniqueMasterVariants = [];
      master.variants.forEach(function (v) {
        var k = v.height + '-' + v.bandwidth;
        if (dedupMap.has(k)) return;
        dedupMap.add(k);
        uniqueMasterVariants.push(v);
      });

      var sizeJobs = uniqueMasterVariants.slice(0, 6).map(async function (v) {
        var audGrp = v.audioGroup && master.audio[v.audioGroup];
        var audTrack = audGrp ? (audGrp.find(function (a) { return a.def; }) || audGrp[0]) : null;
        var vDur = totalDur;
        var estBytes = (!isLive && v.bandwidth && vDur > 0) ? Math.round((v.bandwidth * vDur) / 8) : 0;

        if (!isLive && !isDrm && estBytes <= 0) {
          try {
            var vm = parsedMediaByUrl.get(v.url);
            if (!vm) {
              var vmTxt = await globalScope.HLS.fetchText(v.url, { tries: 1, headers: reqHdrs });
              vm = globalScope.HLS.parseMedia(vmTxt, v.url);
              parsedMediaByUrl.set(v.url, vm);
            }
            if (vm && vm.segments.length) {
              if (vm.total > 0) vDur = vm.total;
              if (!totalDur && vDur > 0) totalDur = vDur;
              var midSeg = vm.segments[Math.floor(vm.segments.length / 2)] || vm.segments[0];
              if (midSeg && midSeg.url && midSeg.dur > 0 && vDur > 0) {
                var pSeg = await globalScope.HLS.probeFile(midSeg.url, { headers: reqHdrs }).catch(function () { return { size: 0 }; });
                if (pSeg && pSeg.size > 0) {
                  estBytes = Math.round((pSeg.size / midSeg.dur) * vDur);
                }
              }
            }
          } catch (_) {}
          if (estBytes <= 0 && vDur > 0) {
            estBytes = Math.round((estimateBitrateForHeight(v.height) * vDur) / 8);
          }
        }

        return {
          url: v.url,
          audioUrl: audTrack ? audTrack.url : null,
          w: v.width,
          h: v.height,
          bw: v.bandwidth || (vDur > 0 && estBytes > 0 ? Math.round((8 * estBytes) / vDur) : 0),
          fps: v.fps || 0,
          codecs: v.codecs || '',
          size: estBytes
        };
      });
      variantsOut = await Promise.all(sizeJobs);
    } else {
      var media = globalScope.HLS.parseMedia(hlsText, item.url);
      if (!media.segments.length) return null;
      isLive = !media.endlist;
      totalDur = isLive ? 0 : (media.total || totalDur);
      isDrm = media.drm;
      var estSz = 0;
      var resH = globalScope.Detect.inferRes(item.url, item.hintLabel || '') || item.h || (lead ? lead.h : 0);
      if (!isDrm && !isLive && media.segments.length) {
        var sampleSeg = media.segments[Math.floor(media.segments.length / 2)] || media.segments[0];
        var pSeg = sampleSeg ? await globalScope.HLS.probeFile(sampleSeg.url, { headers: reqHdrs }).catch(function () { return { size: 0 }; }) : { size: 0 };
        if (pSeg.size && sampleSeg.dur && totalDur) {
          estSz = Math.round((pSeg.size / sampleSeg.dur) * totalDur);
        }
      }
      if (!isLive && estSz <= 0 && totalDur > 0) {
        estSz = Math.round((estimateBitrateForHeight(resH) * totalDur) / 8);
      }
      variantsOut.push({
        url: item.url,
        audioUrl: null,
        w: lead ? lead.w : 0,
        h: resH,
        bw: totalDur > 0 && estSz > 0 ? Math.round((8 * estSz) / totalDur) : 0,
        fps: 0,
        codecs: '',
        size: estSz
      });
    }

    if (globalScope.VimeoFix && globalScope.VimeoFix.sortOpts) {
      globalScope.VimeoFix.sortOpts(variantsOut);
    }
    var seenH = new Set();
    var uniqueQ = [];
    variantsOut.forEach(function (q) {
      var key = q.h || ('x' + uniqueQ.length);
      if (!seenH.has(key)) {
        seenH.add(key);
        uniqueQ.push(q);
      }
    });
    uniqueQ.sort(function (a, b) { return (b.h || 0) - (a.h || 0); });

    return Object.assign({}, base, {
      q: uniqueQ,
      dur: totalDur,
      isLive: isLive,
      drm: isDrm,
      size: (uniqueQ[0] && uniqueQ[0].size) || 0,
      w: (uniqueQ[0] && uniqueQ[0].w) || 0,
      h: (uniqueQ[0] && uniqueQ[0].h) || 0,
      preview: globalScope.Detect.isPreview(item.url)
    });
  }

  function groupAndScore(analyzedList, domProbe, pageUrl) {
    var list = analyzedList.slice();
    if (globalScope.SocialFix) {
      var igAud = list.filter(function (e) { return e.kind === 'file' && e.audio && globalScope.SocialFix.isIgTrack(e); });
      var igVid = list.filter(function (e) { return e.kind === 'file' && !e.audio && globalScope.SocialFix.isIgTrack(e); });
      if (igAud.length && igVid.length) {
        igVid.forEach(function (v) {
          var match = globalScope.SocialFix.pickAudio({ igAsset: v.igAsset, dur: v.dur }, igAud.map(function (a) {
            return { url: a.key, igAsset: a.igAsset, dur: a.dur, size: a.size, t: a.v && a.v.t };
          }));
          if (match) v.pairAudioUrl = match.url;
        });
        list = list.filter(function (e) { return !igAud.includes(e); });
      }
    }

    var filtered = list.filter(function (e) { return !e.preview && !e.audio; });
    var hlsDash = filtered.filter(function (e) { return e.kind === 'hls' || e.kind === 'dash'; })
      .sort(function (a, b) { return (b.q ? b.q.length : 0) - (a.q ? a.q.length : 0) || (b.size || 0) - (a.size || 0); });

    var mp4Items = filtered.filter(function (e) { return e.kind === 'file'; });
    var groups = [];
    mp4Items.forEach(function (item) {
      var g = groups.find(function (x) {
        return x.stem === item.stem || (item.dur > 0 && x.dur > 0 && Math.abs(x.dur - item.dur) <= 2);
      });
      if (!g) {
        g = { stem: item.stem, dur: item.dur, items: [] };
        groups.push(g);
      }
      if (!g.items.some(function (x) { return x.key === item.key; })) g.items.push(item);
    });

    var groupedFiles = groups.map(function (g) {
      var sorted = g.items.slice().sort(function (a, b) {
        return (b.h || 0) - (a.h || 0) || (b.size || 0) - (a.size || 0);
      });
      var seenH = new Set();
      var q = [];
      sorted.forEach(function (e) {
        var k = e.h ? String(e.h) : normUrl(e.key);
        if (!seenH.has(k)) {
          seenH.add(k);
          q.push({
            url: e.key,
            finalUrl: e.finalUrl || e.key,
            audioUrl: e.pairAudioUrl || null,
            w: e.w || 0,
            h: e.h || 0,
            ext: e.ext || 'mp4',
            size: e.size || 0
          });
        }
      });
      var lead = sorted[0];
      return Object.assign({}, lead, {
        q: q,
        size: q[0] ? q[0].size : lead.size,
        h: q[0] ? q[0].h : lead.h,
        w: q[0] ? q[0].w : lead.w
      });
    });

    var combined = hlsDash.concat(groupedFiles);
    var hasLong = combined.some(function (e) { return (e.dur || 0) >= 60; });
    return combined.map(function (e) {
      var sc = globalScope.Detect.scoreCandidate(e, { tabUrl: pageUrl, hasLong: hasLong });
      return Object.assign({}, e, { _score: sc.score, _excluded: sc.excluded });
    }).filter(function (e) { return !e._excluded; })
      .sort(function (a, b) {
        return b._score - a._score || (b.q ? b.q.length : 1) - (a.q ? a.q.length : 1) || (b.size || 0) - (a.size || 0);
      });
  }

  function extractIframeUrlsFromHtml(rawHtml, baseUrl) {
    var out = [];
    var seen = new Set();
    var adIframeRe = /(doubleclick|googlesyndication|googleadservices|recaptcha|hcaptcha|facebook\.com\/plugins|twitter\.com\/widgets|disqus|analytics|chat|adservice)/i;
    var add = function (u) {
      try {
        var href = new URL(String(u || '').trim(), baseUrl).href;
        if (!/^https?:/i.test(href) || adIframeRe.test(href) || seen.has(href)) return;
        seen.add(href);
        out.push(href);
      } catch (_) {}
    };
    var re = /<iframe[^>]+(?:src|data-src|data-lazy-src)=["']([^"']+)["']/gi;
    var m;
    while ((m = re.exec(rawHtml)) !== null) {
      add(m[1]);
    }
    out.sort(function (a, b) {
      var score = function (u) {
        return /(embed|player|upcloud|megacloud|vidcloud|rabbit|stream|video|vimeo|dailymotion|dood|voe|filemoon)/i.test(u) ? 1 : 0;
      };
      return score(b) - score(a);
    });
    return out.slice(0, 3);
  }

  async function resolveFromHtml(pageUrl, cardDur, extraHeaders, depth) {
    depth = depth || 0;
    var reqHdrs = extraHeaders || { Referer: pageUrl };
    var r = await nativeFetch(pageUrl, { headers: reqHdrs, timeoutMs: 10000 }).catch(function () { return null; });
    if (!r || !r.ok || !r.text) return null;
    var finalPageUrl = r.finalUrl || pageUrl;
    var raw = r.text.slice(0, 3000000);
    var txt = raw.replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u002F/gi, '/').replace(/\\x2F/gi, '/').replace(/&amp;/g, '&');
    var found = new Set();
    var add = function (u) {
      try {
        var href = new URL(u, finalPageUrl).href;
        if (/^https?:/i.test(href)) found.add(href);
      } catch (_) {}
    };
    for (var m1 of txt.matchAll(/https?:\/\/[^\s"'<>\\)]+?\.(?:m3u8|mpd|mp4|webm|mov|m4v)(?:\?[^\s"'<>\\)]*)?/gi)) add(m1[0]);
    for (var m2 of txt.matchAll(/<(?:source|video)[^>]+src=["']([^"']+)["']/gi)) add(m2[1]);
    for (var m3 of txt.matchAll(/<meta[^>]+(?:og:video(?::url|:secure_url)?|twitter:player:stream)["'][^>]*content=["']([^"']+)["']/gi)) add(m3[1]);
    for (var m4 of txt.matchAll(/["'](?:file|src|url|hls|mp4|source)["']\s*:\s*["'](https?:\/\/[^"']+)["']/gi)) {
      if (/\.(?:m3u8|mpd|mp4|webm|mov|m4v)(\?|$|#)/i.test(m4[1]) || /\/(playlist|master|manifest)\b/i.test(m4[1])) {
        add(m4[1]);
      }
    }

    var candMap = new Map();
    for (var u of found) {
      if (candMap.size >= 24) break;
      if (globalScope.Detect.isJunk(u, finalPageUrl) || globalScope.Detect.isPreview(u)) continue;
      var cls = globalScope.Detect.classify(u, '');
      if (!cls || cls.audio) continue;
      candMap.set(u, {
        url: u,
        kind: cls.kind,
        ext: cls.ext || 'mp4',
        audio: false,
        size: 0,
        t: Date.now(),
        hintLabel: '',
        dur: 0,
        fromDom: true,
        fromCluster: true,
        manual: true,
        docUrl: finalPageUrl,
        reqHeaders: { referer: finalPageUrl }
      });
    }

    if (typeof kvsParse === 'function') {
      var kvsItems = kvsParse(raw, finalPageUrl) || [];
      kvsItems.forEach(function (k) {
        if (!candMap.has(k.url)) {
          candMap.set(k.url, {
            url: k.url,
            kind: 'file',
            ext: 'mp4',
            audio: false,
            size: 0,
            t: Date.now(),
            hintLabel: k.label || (k.tier ? k.tier + 'p' : ''),
            dur: 0,
            fromDom: true,
            fromCluster: true,
            manual: true,
            docUrl: finalPageUrl,
            reqHeaders: { referer: finalPageUrl }
          });
        }
      });
    }

    if (globalScope.VimeoFix) {
      var refs = globalScope.VimeoFix.extractRefsFromHtml(raw, finalPageUrl);
      for (var vr of refs.slice(0, 2)) {
        var vc = await globalScope.VimeoFix.fetchConfig(vr, finalPageUrl).catch(function () { return null; });
        if (vc && vc.parsed) {
          (vc.parsed.progressive || []).forEach(function (p) {
            candMap.set(p.url, {
              url: p.url, kind: 'file', ext: 'mp4', size: p.size || 0,
              w: p.w || 0, h: p.h || 0, hintLabel: p.label || (p.h ? p.h + 'p' : ''),
              dur: vc.parsed.dur || 0, title: vc.parsed.title || '', docUrl: finalPageUrl,
              reqHeaders: { referer: vc.usedReferer || finalPageUrl }, manual: true
            });
          });
          (vc.parsed.hls || []).filter(function (h) { return !h.drm; }).forEach(function (h) {
            candMap.set(h.url, {
              url: h.url, kind: 'hls', ext: 'mp4', dur: vc.parsed.dur || 0,
              title: vc.parsed.title || '', docUrl: finalPageUrl,
              reqHeaders: { referer: vc.usedReferer || finalPageUrl }, manual: true
            });
          });
        }
      }
    }

    var tm = raw.match(/<title[^>]*>([^<]{1,300})<\/title>/i);
    var title = tm ? tm[1].replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').trim() : '';

    if (candMap.size === 0 && depth < 1) {
      var iframes = extractIframeUrlsFromHtml(txt, finalPageUrl);
      if (iframes.length) {
        var subResults = await Promise.all(iframes.map(function (ifrUrl) {
          return resolveFromHtml(ifrUrl, cardDur, { Referer: finalPageUrl }, depth + 1).catch(function () { return null; });
        }));
        var mergedEntries = [];
        subResults.forEach(function (sr) {
          if (sr && sr.entries) mergedEntries = mergedEntries.concat(sr.entries);
        });
        if (mergedEntries.length) {
          mergedEntries.sort(function (a, b) {
            return (b._score || 0) - (a._score || 0) || (b.q ? b.q.length : 1) - (a.q ? a.q.length : 1) || (b.size || 0) - (a.size || 0);
          });
          return { entries: mergedEntries, title: title || (subResults[0] && subResults[0].title) || '', url: finalPageUrl };
        }
      }
    }

    var list = await expandMp4Siblings(Array.from(candMap.values()), finalPageUrl);
    if (!list.length) return null;
    var emptyProbe = { players: [], sources: [], vimeoRefs: [] };
    var analyzed = (await Promise.all(list.map(function (x) {
      return analyzeStream(x, emptyProbe, finalPageUrl).catch(function () { return null; });
    }))).filter(Boolean);
    var entries = groupAndScore(analyzed, emptyProbe, finalPageUrl);
    if (cardDur > 0) {
      var filtered = entries.filter(function (e) {
        return !e.dur || Math.abs(e.dur - cardDur) <= Math.max(4, cardDur * 0.15);
      });
      if (filtered.length) entries = filtered;
    }
    if (!entries.length) return null;
    return { entries: entries, title: title, url: finalPageUrl };
  }

  async function resolveViaCardLink(link, cardDur, forceFresh) {
    var key = normUrl(link);
    if (!forceFresh) {
      var cached = cardLinkCache.get(key);
      if (cached && Date.now() - cached.at < 45000) return cached.value;
    } else {
      cardLinkCache.delete(key);
    }

    var quick = await resolveFromHtml(link, cardDur, null, 0).catch(function () { return null; });
    if (quick && quick.entries && quick.entries.length) {
      cardLinkCache.set(key, { at: Date.now(), value: quick });
      return quick;
    }

    var hl = await resolveViaHeadlessWebView(link).catch(function () { return null; });
    if (!hl) return null;
    var finalLink = hl.finalUrl || link;
    var candMap = new Map();
    var addRaw = function (u, kind, hint, ref, org, docU) {
      if (!u || globalScope.Detect.isJunk(u, finalLink) || globalScope.Detect.isPreview(u)) return;
      var cls = globalScope.Detect.classify(u, '');
      var k = kind || (cls && cls.kind) || 'file';
      var ext = (cls && cls.ext) || 'mp4';
      var useDoc = docU || ref || finalLink;
      var hdrObj = (ref || org) ? { referer: ref || useDoc, origin: org || '' } : { referer: useDoc };
      if (!candMap.has(u)) {
        candMap.set(u, {
          url: u,
          kind: k,
          ext: ext,
          hintLabel: hint || '',
          docUrl: useDoc,
          reqHeaders: hdrObj,
          fromNet: !!kind,
          fromDom: !kind,
          manual: true
        });
      }
    };
    (hl.streams || []).forEach(function (s) {
      addRaw(s.url, s.kind, '', s.referer || '', s.origin || '', s.docUrl || finalLink);
    });
    if (hl.probe && Array.isArray(hl.probe.urls)) {
      hl.probe.urls.forEach(function (u) {
        addRaw(u.url, '', u.hintLabel || '', finalLink, '', finalLink);
      });
    }
    if (hl.probe && hl.probe.htmlHead) {
      var rawHead = hl.probe.htmlHead;
      if (typeof kvsParse === 'function') {
        try {
          (kvsParse(rawHead, finalLink) || []).forEach(function (k) {
            addRaw(k.url, 'file', k.label || (k.tier ? k.tier + 'p' : ''), finalLink, '', finalLink);
          });
        } catch (_) {}
      }
      if (globalScope.VimeoFix) {
        try {
          var vRefs = globalScope.VimeoFix.extractRefsFromHtml(rawHead, finalLink);
          for (var vr of vRefs.slice(0, 2)) {
            var vc = await globalScope.VimeoFix.fetchConfig(vr, finalLink).catch(function () { return null; });
            if (vc && vc.parsed) {
              (vc.parsed.progressive || []).forEach(function (p) {
                addRaw(p.url, 'file', p.label || (p.h ? p.h + 'p' : ''), vc.usedReferer || finalLink, '', finalLink);
              });
              (vc.parsed.hls || []).filter(function (h) { return !h.drm; }).forEach(function (h) {
                addRaw(h.url, 'hls', '', vc.usedReferer || finalLink, '', finalLink);
              });
            }
          }
        } catch (_) {}
      }
    }

    var list = await expandMp4Siblings(Array.from(candMap.values()).slice(0, 20), finalLink);
    if (!list.length && hl.probe && Array.isArray(hl.probe.iframes) && hl.probe.iframes.length) {
      for (var ifr of hl.probe.iframes.slice(0, 2)) {
        var ifrRes = await resolveFromHtml(ifr, cardDur, { Referer: finalLink }, 1).catch(function () { return null; });
        if (ifrRes && ifrRes.entries && ifrRes.entries.length) {
          var outIfr = { entries: ifrRes.entries, title: (hl.probe && hl.probe.title) || hl.title || ifrRes.title || '', url: finalLink };
          cardLinkCache.set(key, { at: Date.now(), value: outIfr });
          return outIfr;
        }
      }
    }
    if (!list.length) return null;
    var probe = { players: [], sources: [], vimeoRefs: [] };
    var analyzed = (await Promise.all(list.map(function (x) {
      return analyzeStream(x, probe, finalLink).catch(function () { return null; });
    }))).filter(Boolean);
    var entries = groupAndScore(analyzed, probe, finalLink);
    if (cardDur > 0) {
      var filteredHl = entries.filter(function (e) {
        return !e.dur || Math.abs(e.dur - cardDur) <= Math.max(4, cardDur * 0.15);
      });
      if (filteredHl.length) entries = filteredHl;
    }
    if (!entries.length) return null;
    var out = { entries: entries, title: (hl.probe && hl.probe.title) || hl.title || '', url: finalLink };
    cardLinkCache.set(key, { at: Date.now(), value: out });
    return out;
  }

  function pickEntryForPlayer(entries, req) {
    var list = (entries || []).filter(function (e) { return e && !e.audio; });
    if (!list.length) return null;
    var vSrc = normUrl(req && req.videoSrc);
    if (vSrc && /^https?:/i.test(vSrc)) {
      var m = list.find(function (e) {
        return normUrl(e.key) === vSrc || (e.q || []).some(function (q) { return normUrl(q.url) === vSrc; });
      });
      if (m) return m;
    }
    var hints = (req && req.srcHints || []).map(function (h) { return normUrl(typeof h === 'string' ? h : (h && h.url)); }).filter(Boolean);
    if (hints.length) {
      var m2 = list.find(function (e) {
        return hints.includes(normUrl(e.key)) || (e.q || []).some(function (q) { return hints.includes(normUrl(q.url)); });
      });
      if (m2) return m2;
    }
    var dur = Number(req && req.videoDur) || 0;
    if (list.length > 1 && dur > 0) {
      var byDur = list.filter(function (e) { return e.dur > 0 && Math.abs(e.dur - dur) <= 2.5; })
        .sort(function (a, b) { return Math.abs(a.dur - dur) - Math.abs(b.dur - dur); });
      if (byDur[0]) return byDur[0];
    }
    return list[0];
  }

  async function resolveCurrentTabEntries(req) {
    var pageUrl = (req && req.pageUrl) || location.href;
    var candMap = new Map();
    var addCand = function (item) {
      if (!item || !item.url) return;
      if (globalScope.Detect.isJunk(item.url, pageUrl) || globalScope.Detect.isPreview(item.url, item.hintLabel || '')) return;
      var cls = globalScope.Detect.classify(item.url, '');
      if (!cls || (cls.kind === 'file' && cls.audio && !item.igAsset)) return;
      var cur = candMap.get(item.url);
      if (!cur) {
        candMap.set(item.url, Object.assign({
          kind: cls.kind,
          ext: cls.ext || 'mp4',
          audio: !!cls.audio,
          size: 0,
          t: Date.now(),
          docUrl: pageUrl
        }, item));
      } else {
        if (item.hintLabel && !cur.hintLabel) cur.hintLabel = item.hintLabel;
        if (item.size > (cur.size || 0)) cur.size = item.size;
        if (item.fromDom) cur.fromDom = true;
        if (item.reqHeaders && (!cur.reqHeaders || !cur.reqHeaders.referer)) cur.reqHeaders = item.reqHeaders;
        if (item.docUrl && cur.docUrl === pageUrl) cur.docUrl = item.docUrl;
      }
    };

    try {
      if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.getObservedStreams) {
        var observed = JSON.parse(SnaglyBridge.getObservedStreams(pageUrl) || '[]');
        observed.forEach(function (o) { addCand(Object.assign({}, o, { fromNet: true })); });
      }
    } catch (_) {}

    var domProbe = probeCurrentDom();
    domProbe.players.forEach(function (p) { addCand({ url: p.src, w: p.w, h: p.h, dur: p.dur, fromDom: true }); });
    domProbe.sources.forEach(function (s) { addCand(Object.assign({}, s, { fromDom: true })); });
    (req && req.srcHints || []).forEach(function (h) {
      addCand({ url: typeof h === 'string' ? h : (h && h.url), hintLabel: h && h.hintLabel || '', fromDom: true });
    });

    if (typeof kvsParse === 'function') {
      var hasKvsMarker = Array.from(candMap.values()).some(function (x) { return /\/get_file\//i.test(x.url); });
      if (hasKvsMarker || /flashvars|video_alt_url/i.test((document.body && document.body.innerHTML || '').slice(0, 100000))) {
        var kvsList = await kvsVariantsForPage(pageUrl).catch(function () { return []; });
        kvsList.forEach(function (k) {
          addCand({ url: k.url, kind: 'file', ext: 'mp4', hintLabel: k.label || (k.tier ? k.tier + 'p' : ''), manual: true, fromDom: true });
        });
      }
    }

    if (globalScope.VimeoFix && (globalScope.VimeoFix.isVimeoUrl(pageUrl) || (domProbe.vimeoRefs && domProbe.vimeoRefs.length))) {
      var refs = (domProbe.vimeoRefs || []).slice(0, 3);
      var pageRef = globalScope.VimeoFix.extractIdAndHash(pageUrl);
      if (pageRef && !refs.some(function (r) { return r.id === pageRef.id; })) refs.unshift(pageRef);
      for (var vr of refs.slice(0, 3)) {
        var vc = await globalScope.VimeoFix.fetchConfig(vr, pageUrl).catch(function () { return null; });
        if (vc && vc.parsed) {
          (vc.parsed.progressive || []).forEach(function (p) {
            addCand({ url: p.url, kind: 'file', ext: 'mp4', size: p.size || 0, w: p.w || 0, h: p.h || 0, hintLabel: p.label || '', dur: vc.parsed.dur || 0, title: vc.parsed.title || '', reqHeaders: { referer: vc.usedReferer || pageUrl }, manual: true });
          });
          (vc.parsed.hls || []).filter(function (h) { return !h.drm; }).forEach(function (h) {
            addCand({ url: h.url, kind: 'hls', ext: 'mp4', dur: vc.parsed.dur || 0, title: vc.parsed.title || '', reqHeaders: { referer: vc.usedReferer || pageUrl }, manual: true });
          });
        }
      }
    }

    if (candMap.size === 0 && req && Array.isArray(req.iframeSrcs) && req.iframeSrcs.length) {
      for (var ifr of req.iframeSrcs.slice(0, 2)) {
        var ifrRes = await resolveFromHtml(ifr, 0, { Referer: pageUrl }, 1).catch(function () { return null; });
        if (ifrRes && ifrRes.entries && ifrRes.entries.length) {
          return ifrRes.entries;
        }
      }
    }

    var allCands = await expandMp4Siblings(Array.from(candMap.values()).slice(0, 24), pageUrl);
    if (!allCands.length) return [];
    var analyzed = (await Promise.all(allCands.map(function (c) {
      return analyzeStream(c, domProbe, pageUrl).catch(function () { return null; });
    }))).filter(Boolean);
    return groupAndScore(analyzed, domProbe, pageUrl);
  }

  async function resolveOverlayResolutions(req) {
    var entry = null;
    if (req && req.cardLink) {
      var cr = await resolveViaCardLink(req.cardLink, Number(req.cardDur) || 0, false).catch(function () { return null; });
      if (cr && cr.entries && cr.entries.length) {
        var picked = pickEntryForPlayer(cr.entries, { videoDur: Number(req.cardDur) || 0 });
        if (picked) entry = Object.assign({}, picked, { title: picked.title || cr.title || '', docUrl: picked.docUrl || cr.url || req.cardLink });
      }
    }
    if (!entry) {
      var entries = await resolveCurrentTabEntries(req);
      entry = pickEntryForPlayer(entries, req);
    }
    if (!entry) {
      return { ok: false, error: 'No downloadable video stream detected on this player.', resolutions: [] };
    }
    if ((entry.kind === 'hls' || entry.kind === 'dash') && entry.drm) {
      return { ok: false, error: 'This stream is DRM protected.', title: entry.title || document.title || 'video', resolutions: [] };
    }

    var isSegmented = entry.kind === 'hls' || entry.kind === 'dash';
    var rawQ = (entry.q && entry.q.length ? entry.q : [{
      url: entry.key,
      finalUrl: entry.finalUrl || entry.key,
      audioUrl: entry.pairAudioUrl || null,
      w: entry.w || 0,
      h: entry.h || 0,
      bw: 0,
      fps: 0,
      codecs: '',
      size: entry.size || 0,
      ext: entry.ext || 'mp4'
    }]).slice().sort(function (a, b) {
      return (Number(b.h) || 0) - (Number(a.h) || 0) || (Number(b.bw) || 0) - (Number(a.bw) || 0) || (Number(b.size) || 0) - (Number(a.size) || 0);
    });

    var seen = new Set();
    var resolutions = [];
    rawQ.forEach(function (q) {
      var h = Number(q.h) || 0;
      var k = h > 0 ? String(h) : (entry.kind + '|' + q.url);
      if (seen.has(k)) return;
      seen.add(k);
      var sz = Number(q.size) || (entry.kind === 'file' ? Number(entry.size) || 0 : 0);
      resolutions.push({
        url: q.url,
        finalUrl: q.finalUrl || q.url,
        audioUrl: q.audioUrl || entry.pairAudioUrl || null,
        kind: entry.kind,
        ext: q.ext || entry.ext || 'mp4',
        w: Number(q.w) || Number(entry.w) || 0,
        h: h,
        bw: Number(q.bw) || 0,
        fps: Number(q.fps) || 0,
        codecs: q.codecs || '',
        dur: Number(entry.dur) || 0,
        size: sz,
        sizeText: entry.isLive ? 'Live capture' : (sz ? (isSegmented ? '~' : '') + fmtSize(sz) : 'Size varies'),
        isLive: !!entry.isLive,
        dashSegs: Array.isArray(q.dashSegs) ? q.dashSegs : null,
        dashAudioSegs: Array.isArray(q.dashAudioSegs) ? q.dashAudioSegs : null,
        reqHeaders: entry.reqHeaders || null,
        docUrl: entry.docUrl || req.pageUrl || location.href,
        label: fmtResLabel(h, entry.kind, entry.isLive),
        proOnly: false
      });
    });

    return {
      ok: resolutions.length > 0,
      error: resolutions.length ? '' : 'No downloadable video stream detected on this player.',
      title: entry.title || document.title || 'video',
      resolutions: resolutions
    };
  }

  async function resolveBulkItem(req) {
    if (typeof req === 'string') {
      try { req = JSON.parse(req); } catch (_) { req = {}; }
    }
    req = req || {};
    var pageUrl = req.pageUrl;
    if (!pageUrl || !/^https?:/i.test(pageUrl)) return null;

    var quality = req.quality || '1080';
    var fallbackOrder = req.fallbackOrder || 'lower-first';
    var res = null;

    if (!req.forceFresh) {
      try {
        if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.getObservedStreams) {
          var observed = JSON.parse(SnaglyBridge.getObservedStreams(pageUrl) || '[]');
          if (Array.isArray(observed) && observed.length) {
            var emptyProbe = { players: [], sources: [], vimeoRefs: [] };
            var netCands = observed
              .filter(function (o) { return o && o.url && !globalScope.Detect.isJunk(o.url, pageUrl) && !globalScope.Detect.isPreview(o.url, o.hintLabel || ''); })
              .map(function (o) { return Object.assign({}, o, { fromNet: true }); });
            if (netCands.length) {
              var analyzedObs = (await Promise.all(netCands.slice(0, 12).map(function (c) {
                return analyzeStream(c, emptyProbe, pageUrl).catch(function () { return null; });
              }))).filter(Boolean);
              var groupedObs = groupAndScore(analyzedObs, emptyProbe, pageUrl);
              if (groupedObs.length) {
                res = { entries: groupedObs, title: (groupedObs[0] && groupedObs[0].title) || '', url: pageUrl };
              }
            }
          }
        }
      } catch (_) {}
    }

    if (!res || !res.entries || !res.entries.length) {
      res = await resolveFromHtml(pageUrl, 0, null, 0).catch(function () { return null; });
    }
    if ((!res || !res.entries || !res.entries.length) && req.deepFallback !== false) {
      res = await resolveViaCardLink(pageUrl, 0, !!req.forceFresh).catch(function () { return null; });
    }
    if (!res || !res.entries || !res.entries.length) return null;

    var entry = res.entries[0];
    var variants = (entry.q && entry.q.length ? entry.q : [{
      url: entry.key,
      finalUrl: entry.finalUrl || entry.key,
      audioUrl: entry.pairAudioUrl || null,
      h: entry.h || 0,
      w: entry.w || 0,
      bw: 0,
      ext: entry.ext || 'mp4',
      size: entry.size || 0
    }]).map(function (q) {
      return Object.assign({}, q, {
        height: q.h || 0,
        width: q.w || 0,
        bandwidth: q.bw || q.size || 0
      });
    });

    var picked = globalScope.PPHLS ? globalScope.PPHLS.pickVariant(variants, quality, fallbackOrder).v : variants[0];
    if (!picked) return null;

    var h = picked.h || picked.tier || 0;
    return {
      url: picked.finalUrl || picked.url,
      audioUrl: picked.audioUrl || entry.pairAudioUrl || '',
      kind: entry.kind === 'file' ? 'mp4' : entry.kind,
      ext: picked.ext || entry.ext || 'mp4',
      title: res.title || entry.title || '',
      label: h ? (h >= 2160 ? '4K' : h + 'p') : (entry.kind === 'hls' ? 'HLS' : 'Video'),
      dashSegs: picked.dashSegs || null,
      dashAudioSegs: picked.dashAudioSegs || null,
      reqHeaders: entry.reqHeaders || { referer: res.url || pageUrl }
    };
  }

  globalScope.SnaglyCore = {
    nativeFetch: nativeFetch,
    resolveOverlayResolutions: resolveOverlayResolutions,
    resolveBulkItem: resolveBulkItem
  };
})(globalThis);
