(function (globalScope) {
  "use strict";

  const VIMEO_HOST_RE = /(^|\.)vimeo\.com$/i;
  const VIMEO_CDN_RE = /(^|\.)vimeocdn\.com$/i;
  const RESERVED_SEGMENTS = new Set([
    "config", "embed", "review", "settings", "analytics", "download", "stats",
    "comments", "edit", "likes", "followers", "following", "videos", "about", "share"
  ]);

  function toHttpUrl(raw, base) {
    const str = String(raw || "").trim();
    if (!str || /^(?:data|blob|javascript):/i.test(str)) return "";
    try {
      const normalized = str.startsWith("//") ? "https:" + str : str;
      const href = new URL(normalized, base || "https://player.vimeo.com/").href;
      return /^https?:\/\//i.test(href) ? href : "";
    } catch {
      return "";
    }
  }

  function unescapeStr(s) {
    return String(s || "")
      .replace(/\\u0026/gi, "&")
      .replace(/\\u002F/gi, "/")
      .replace(/\\x2F/gi, "/")
      .replace(/\\u003A/gi, ":")
      .replace(/\\x3A/gi, ":")
      .replace(/\\u003F/gi, "?")
      .replace(/\\u003D/gi, "=")
      .replace(/\\\//g, "/")
      .replace(/&amp;/g, "&");
  }

  function buildConfigUrl(id, hash) {
    return "https://player.vimeo.com/video/" + id + "/config" + (hash ? "?h=" + encodeURIComponent(hash) : "");
  }

  function buildEmbedUrl(id, hash) {
    return "https://player.vimeo.com/video/" + id + (hash ? "?h=" + encodeURIComponent(hash) : "");
  }

  function extractIdAndHash(rawUrl) {
    let u;
    try {
      const str = String(rawUrl || "").trim();
      if (!str) return null;
      u = new URL(str.startsWith("//") ? "https:" + str : str);
    } catch {
      return null;
    }
    if (!VIMEO_HOST_RE.test(u.hostname)) return null;

    const path = u.pathname.replace(/\/+$/, "");
    let id = "";
    let hash = u.searchParams.get("h") || "";

    let m = /^\/video\/(\d{5,14})(?:\/(?!config$)([a-z0-9_-]{6,32}))?(?:\/config)?$/i.exec(path);
    if (m) {
      id = m[1];
      if (!hash && m[2]) hash = m[2];
    }

    if (!id && !/^player\./i.test(u.hostname)) {
      m =
        /^\/(?:manage\/videos|video)\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/(?:[^/]+\/)?review\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/channels\/[^/]+\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/groups\/[^/]+\/videos\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/(?:album|showcase)\/\d+\/video\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/ondemand\/[^/]+\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/event\/\d+\/videos\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/event\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path) ||
        /^\/(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?$/i.exec(path);
      if (m) {
        id = m[1];
        const seg2 = m[2] || "";
        if (!hash && seg2 && !RESERVED_SEGMENTS.has(seg2.toLowerCase())) {
          hash = seg2;
        }
      }
    }

    if (!id) {
      const qId = u.searchParams.get("clip_id") || u.searchParams.get("video_id") || "";
      if (/^\d{5,14}$/.test(qId)) id = qId;
    }

    if (!id) return null;

    const explicitConfig =
      /^player\.vimeo\.com$/i.test(u.hostname) &&
      /^\/video\/\d{5,14}(?:\/[a-z0-9_-]{6,32})?\/config$/i.test(path);

    return {
      id,
      hash: hash || "",
      configUrl: explicitConfig ? u.origin + u.pathname + u.search : buildConfigUrl(id, hash),
      embedUrl: buildEmbedUrl(id, hash),
      explicitConfig,
    };
  }

  function codecRank(codecs) {
    const c = String(codecs || "").toLowerCase().trim();
    if (!c) return 3;
    if (/(?:^|,|\s)avc[13](?:\.|$|,|\s)/i.test(c) || /\bavc[13]\b/i.test(c)) return 0;
    if (/\b(?:hvc1|hev1|hevc)\b/i.test(c)) return 1;
    if (/\b(?:vp0?9|vp8)\b/i.test(c)) return 2;
    if (/\bav0?1\b/i.test(c)) return 5;
    return 4;
  }

  function hasNonEmptyObj(v) {
    return !!v && (
      v === true ||
      (typeof v === "object" && Object.keys(v).some((k) => {
        const val = v[k];
        return !!val && (typeof val !== "object" || Object.keys(val).length > 0);
      }))
    );
  }

  function unwrapConfig(obj, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 5) return null;
    if (obj.clip && obj.player && typeof obj.player === "object") {
      const inner = unwrapConfig(obj.player, depth + 1) || obj.player;
      const mergedVideo = Object.assign({}, obj.clip, inner.video || {});
      return Object.assign({}, inner, {
        video: mergedVideo,
        config_url: inner.config_url || obj.player.config_url || obj.config_url || "",
      });
    }
    if (obj.request || obj.files || (obj.video && (obj.video.files || toHttpUrl(obj.config_url)))) return obj;
    if (toHttpUrl(obj.config_url) && /vimeo\.com/i.test(obj.config_url)) return obj;
    return (
      unwrapConfig(obj.clip_page_config, depth + 1) ||
      unwrapConfig(obj.playerConfig, depth + 1) ||
      unwrapConfig(obj.player, depth + 1) ||
      unwrapConfig(obj.v, depth + 1) ||
      unwrapConfig(obj.props && obj.props.pageProps, depth + 1) ||
      null
    );
  }

  function parseConfig(rawCfg, sourceUrl) {
    const n = unwrapConfig(rawCfg);
    if (!n) return null;

    const req = n.request || {};
    const files = req.files || n.files || (n.video && n.video.files) || {};
    const vid = n.video || n.clip || n;

    let id = vid.id ? String(vid.id) : (vid.clip_id ? String(vid.clip_id) : (n.clip_id ? String(n.clip_id) : (/^\d{5,14}$/.test(String(n.id || "")) ? String(n.id) : "")));
    let hash = vid.unlisted_hash || n.unlisted_hash || "";

    if (!id && sourceUrl) {
      const ref = extractIdAndHash(sourceUrl);
      if (ref) {
        id = ref.id;
        hash = hash || ref.hash;
      }
    }
    if (!id && n.config_url) {
      const ref = extractIdAndHash(n.config_url);
      if (ref) {
        id = ref.id;
        hash = hash || ref.hash;
      }
    }

    const title = typeof (vid.title || vid.name || n.title) === "string" ? (vid.title || vid.name || n.title).trim() : "";
    const dur = Number.isFinite(+vid.duration) && +vid.duration > 0 ? +vid.duration : 0;

    const thumb = (function pickThumb(v) {
      if (!v || typeof v !== "object") return "";
      const thumbs = v.thumbs;
      if (thumbs && typeof thumbs === "object") {
        const keys = Object.keys(thumbs)
          .filter((k) => /^\d+$/.test(k) && thumbs[k])
          .sort((a, b) => Number(b) - Number(a));
        for (const k of keys) {
          const u = toHttpUrl(thumbs[k]);
          if (u) return u;
        }
        if (thumbs.base) {
          const u = toHttpUrl(thumbs.base);
          if (u) return u;
        }
      }
      return toHttpUrl(v.thumbnail_url || v.thumb || "");
    })(vid);

    const progressive = [];
    const seenProg = new Set();
    const progList = Array.isArray(files.progressive) ? files.progressive : [];
    for (const p of progList) {
      if (!p || !p.url) continue;
      const u = toHttpUrl(p.url);
      if (!u || seenProg.has(u)) continue;
      seenProg.add(u);
      const qMatch = /(\d{3,4})p/i.exec(String(p.quality || ""));
      const h = (+p.height || (qMatch ? +qMatch[1] : 0)) | 0;
      const w = (+p.width || 0) | 0;
      const fps = Number.isFinite(+p.fps) ? +p.fps : 0;
      const size = Number.isFinite(+p.size) && +p.size > 0 ? +p.size : 0;
      progressive.push({
        url: u,
        w,
        h,
        fps,
        size,
        label: p.quality || (h ? h + "p" : ""),
        mime: p.mime || "video/mp4",
      });
    }
    progressive.sort((a, b) => b.h - a.h || b.w - a.w || b.fps - a.fps);

    const hls = [];
    const seenHls = new Set();
    const addHls = (rawU, cdnName, cdnObj) => {
      const u = toHttpUrl(rawU);
      if (!u || seenHls.has(u)) return;
      seenHls.add(u);
      const isDrm = /\/drm\//i.test(u) || !!(cdnObj && cdnObj.drm);
      hls.push({ url: u, cdn: cdnName || "", drm: isDrm });
    };

    const hlsGroup = files.hls || {};
    const cdns = hlsGroup.cdns && typeof hlsGroup.cdns === "object" ? hlsGroup.cdns : {};
    const cdnNames = Object.keys(cdns);
    if (hlsGroup.default_cdn && cdns[hlsGroup.default_cdn]) {
      cdnNames.sort((a, b) => (a === hlsGroup.default_cdn ? -1 : b === hlsGroup.default_cdn ? 1 : 0));
    }
    for (const name of cdnNames) {
      const c = cdns[name];
      if (c && typeof c === "object") {
        if (c.avc_url) addHls(c.avc_url, name, c);
        if (c.url) addHls(c.url, name, c);
      }
    }
    if (hlsGroup.avc_url) addHls(hlsGroup.avc_url, hlsGroup.default_cdn || "", hlsGroup);
    if (hlsGroup.url) addHls(hlsGroup.url, hlsGroup.default_cdn || "", hlsGroup);
    if (hlsGroup.default) addHls(hlsGroup.default, hlsGroup.default_cdn || "", hlsGroup);

    if (!id) {
      const probeUrl = (progressive[0] && progressive[0].url) || (hls[0] && hls[0].url) || "";
      const mId = /\/video\/(\d{5,14})\//i.exec(probeUrl);
      if (mId) id = mId[1];
    }

    const configUrl = toHttpUrl(n.config_url || "") || (id ? buildConfigUrl(id, hash) : "");

    const subs = [];
    const seenSubs = new Set();
    const rawTracks = Array.isArray(req.text_tracks)
      ? req.text_tracks
      : Array.isArray(vid.text_tracks) ? vid.text_tracks : [];
    for (const t of rawTracks) {
      if (!t || !t.url) continue;
      const u = toHttpUrl(t.url, "https://player.vimeo.com/");
      if (u && !seenSubs.has(u)) {
        seenSubs.add(u);
        subs.push({
          url: u,
          lang: String(t.lang || "").trim(),
          name: String(t.label || t.name || t.lang || "").trim(),
          format: "srt",
        });
      }
    }

    const reqDrm = hasNonEmptyObj(req.drm) || !!vid.drm || !!hlsGroup.drm;
    const allHlsDrm = hls.length > 0 && hls.every((h) => h.drm);
    const hasPlayable = progressive.length > 0 || hls.some((h) => !h.drm);
    const drm = !hasPlayable && (
      reqDrm ||
      allHlsDrm ||
      hasNonEmptyObj(files.dash && files.dash.cdns && Object.values(files.dash.cdns).some((c) => c && /\/drm\//i.test(c.url || "")))
    );

    if (!progressive.length && !hls.length && !configUrl && !drm) return null;

    return {
      id,
      hash,
      title,
      dur,
      thumb,
      drm: drm || (!hasPlayable && reqDrm),
      configUrl,
      progressive,
      hls,
      subs,
    };
  }

  function extractBalancedJson(text, markerRe) {
    const m = markerRe.exec(text);
    if (!m) return null;
    const start = text.indexOf("{", m.index + m[0].length - 1);
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < text.length && i < start + 400000; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
          }
        }
      }
    }
    return null;
  }

  function extractConfigsAndUrlsFromHtml(html, baseUrl) {
    const configs = [];
    const signedUrls = [];
    const seenUrls = new Set();

    const addUrl = (u) => {
      const full = toHttpUrl(unescapeStr(u), baseUrl || "https://player.vimeo.com/");
      if (full && !seenUrls.has(full) && /player\.vimeo\.com\/video\/\d+/i.test(full) && /\/config/i.test(full)) {
        seenUrls.add(full);
        signedUrls.push(full);
      }
    };

    const raw = String(html || "");
    if (!raw) return { configs, signedUrls };

    const markers = [
      /(?:window\.)?playerConfig\s*=\s*\{/g,
      /(?:window\.)?(?:vimeo\.)?clip_page_config\s*=\s*\{/g,
      /"playerConfig"\s*:\s*\{/g,
      /"clip_page_config"\s*:\s*\{/g,
    ];
    for (const re of markers) {
      let match;
      while ((match = re.exec(raw)) !== null) {
        const obj = extractBalancedJson(raw.slice(match.index), /\{/);
        if (obj) configs.push(obj);
        if (configs.length >= 6) break;
      }
    }

    const nextMatch = /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(raw);
    if (nextMatch && nextMatch[1]) {
      try { configs.push(JSON.parse(nextMatch[1])); } catch {}
    }

    const clean = unescapeStr(raw);
    for (const m of clean.matchAll(/(?:https?:)?\/\/player\.vimeo\.com\/video\/\d{5,14}(?:\/[a-z0-9_-]{6,32})?\/config(?:\?[^"'\s<>\\()]*)?/gi)) {
      addUrl(m[0]);
    }
    for (const m of clean.matchAll(/"config_url"\s*:\s*"([^"]+)"/gi)) {
      addUrl(m[1]);
    }
    for (const m of clean.matchAll(/data-(?:vimeo-)?config-url\s*=\s*["']([^"']+)["']/gi)) {
      addUrl(m[1]);
    }

    return { configs, signedUrls };
  }

  const fetchCache = new Map();

  globalScope.VimeoFix = {
    isVimeoUrl(u) {
      try {
        return VIMEO_HOST_RE.test(new URL(String(u || "")).hostname);
      } catch {
        return false;
      }
    },

    isVimeoCdnUrl(u) {
      try {
        const parsed = new URL(String(u || ""));
        return VIMEO_CDN_RE.test(parsed.hostname) || VIMEO_HOST_RE.test(parsed.hostname) || /\/vod-adaptive(?:-ak)?\b/i.test(parsed.pathname);
      } catch {
        return false;
      }
    },

    extractIdAndHash,

    extractRefsFromHtml(html, baseUrl) {
      const refs = [];
      const byKey = new Map();

      const addRef = (r) => {
        if (!r || !r.id) return;
        const key = r.id + "|" + (r.hash || "");
        const existing = byKey.get(key);
        if (existing) {
          if (r.explicitConfig && !existing.explicitConfig) {
            existing.configUrl = r.configUrl;
            existing.explicitConfig = true;
          }
          return;
        }
        if (r.hash) {
          const idx = refs.findIndex((x) => x.id === r.id && !x.hash);
          if (idx >= 0) {
            const [removed] = refs.splice(idx, 1);
            byKey.delete(removed.id + "|");
            if (removed.explicitConfig && !r.explicitConfig) {
              r = { ...r, configUrl: removed.configUrl, explicitConfig: true };
            }
          }
        } else {
          const withHash = refs.find((x) => x.id === r.id && x.hash);
          if (withHash) {
            if (r.explicitConfig && !withHash.explicitConfig) {
              withHash.configUrl = r.configUrl;
              withHash.explicitConfig = true;
            }
            return;
          }
        }
        byKey.set(key, r);
        refs.push(r);
      };

      const baseRef = extractIdAndHash(baseUrl);
      if (baseRef) addRef(baseRef);

      const clean = unescapeStr(html);
      if (!clean) return refs;

      for (const m of clean.matchAll(/(?:https?:)?\/\/player\.vimeo\.com\/video\/(\d{5,14})(?:\/[a-z0-9_-]{6,32})?\/config(?:\?[^"'\s<>\\()]*)?/gi)) {
        const ref = extractIdAndHash(m[0]);
        if (ref) addRef(ref);
      }

      for (const m of clean.matchAll(/data-(?:vimeo-)?config-url\s*=\s*["']([^"']+)["']/gi)) {
        const ref = extractIdAndHash(m[1]);
        if (ref) addRef(ref);
      }

      for (const m of clean.matchAll(/"config_url"\s*:\s*"((?:https?:)?\/\/player\.vimeo\.com\/[^"]+)"/gi)) {
        const ref = extractIdAndHash(m[1]);
        if (ref) addRef(ref);
      }

      for (const m of clean.matchAll(/(?:https?:)?\/\/player\.vimeo\.com\/video\/(\d{5,14})(?:\/[a-z0-9_-]{6,32})?(?:\?[^"'\s<>\\()]*)?/gi)) {
        const ref = extractIdAndHash(m[0]);
        if (ref) addRef(ref);
      }

      for (const m of clean.matchAll(/(?:https?:)?\/\/(?:www\.)?vimeo\.com\/(?:channels\/[^/"'\s<>]+\/|groups\/[^/"'\s<>]+\/videos\/|(?:album|showcase)\/\d+\/video\/|manage\/videos\/|video\/|[^/"'\s<>]+\/review\/|ondemand\/[^/"'\s<>]+\/|event\/)?(\d{5,14})(?:\/([a-z0-9_-]{6,32}))?(?:\?[^"'\s<>\\()]*)?/gi)) {
        const ref = extractIdAndHash(m[0]);
        if (ref) addRef(ref);
      }

      for (const m of clean.matchAll(/data-vimeo-id\s*=\s*["'](\d{5,14})["']([^>]*)/gi)) {
        const ctx = clean.slice(Math.max(0, m.index - 140), Math.min(clean.length, m.index + m[0].length + 140));
        const hm = /data-vimeo-hash\s*=\s*["']([a-z0-9_-]{6,32})["']/i.exec(ctx);
        const hash = hm ? hm[1] : "";
        addRef({
          id: m[1],
          hash,
          configUrl: buildConfigUrl(m[1], hash),
          embedUrl: buildEmbedUrl(m[1], hash),
          explicitConfig: false,
        });
      }

      if (/vimeo/i.test(clean)) {
        for (const m of clean.matchAll(/"(?:clipId|clip_id|vimeoId|vimeo_id)"\s*:\s*["']?(\d{5,14})["']?/gi)) {
          addRef({
            id: m[1],
            hash: "",
            configUrl: buildConfigUrl(m[1], ""),
            embedUrl: buildEmbedUrl(m[1], ""),
            explicitConfig: false,
          });
        }
      }

      return refs;
    },

    codecRank,

    sortOpts(opts) {
      if (!Array.isArray(opts) || opts.length < 2) return opts;
      return opts.sort((a, b) =>
        (b.h || 0) - (a.h || 0) ||
        codecRank(a.codecs) - codecRank(b.codecs) ||
        (b.bw || b.bandwidth || 0) - (a.bw || a.bandwidth || 0)
      );
    },

    parseConfig,

    async fetchConfig(refOrUrl, tabUrl, setRefererFn, opts = {}) {
      const ref = typeof refOrUrl === "string"
        ? extractIdAndHash(refOrUrl) || { id: "", hash: "", configUrl: toHttpUrl(refOrUrl), embedUrl: "" }
        : { ...refOrUrl };
      if (!ref) return null;
      if (ref.id && !ref.embedUrl) ref.embedUrl = buildEmbedUrl(ref.id, ref.hash);
      if (ref.id && !ref.configUrl) ref.configUrl = buildConfigUrl(ref.id, ref.hash);
      if (!ref.configUrl && !ref.embedUrl) return null;

      const cacheKey = (ref.id || "") + "|" + (ref.hash || "") + "|" + (ref.configUrl || ref.embedUrl || "");
      if (!opts.force && fetchCache.has(cacheKey)) {
        const entry = fetchCache.get(cacheKey);
        if (entry && Date.now() - entry.t < 20000) return entry.val;
      }

      const configUrls = [];
      const addCfgUrl = (u) => {
        const cleanU = toHttpUrl(u);
        if (cleanU && !configUrls.includes(cleanU)) configUrls.push(cleanU);
      };
      if (ref.configUrl) addCfgUrl(ref.configUrl);
      if (ref.id) addCfgUrl(buildConfigUrl(ref.id, ref.hash));

      const referers = [];
      const addRef = (r) => {
        if (typeof r === "string" && /^https?:\/\//i.test(r) && !referers.includes(r)) referers.push(r);
      };
      if (tabUrl) addRef(tabUrl);
      if (ref.embedUrl) addRef(ref.embedUrl);
      addRef("https://vimeo.com/");
      addRef("https://player.vimeo.com/");

      const doFetch = async (url, referer) => {
        if (typeof setRefererFn === "function") {
          await setRefererFn(referer, url).catch(() => {});
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 9000);
        const onAbort = () => ctrl.abort();
        if (opts.signal) {
          if (opts.signal.aborted) {
            clearTimeout(timer);
            return null;
          }
          opts.signal.addEventListener("abort", onAbort, { once: true });
        }
        try {
          const res = await fetch(url, { credentials: "include", cache: "no-store", signal: ctrl.signal });
          if (!res.ok) return { status: res.status, data: null, text: "" };
          const ct = String(res.headers.get("content-type") || "").toLowerCase();
          const text = await res.text().catch(() => "");
          if (!text) return { status: res.status, data: null, text: "" };
          if (ct.includes("json") || /^\s*[\[{]/.test(text)) {
            try { return { status: res.status, data: JSON.parse(text), text }; } catch {}
          }
          return { status: res.status, data: null, text };
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
          if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
        }
      };

      const storeCache = (val) => {
        fetchCache.set(cacheKey, { t: Date.now(), val });
        if (fetchCache.size > 40) fetchCache.delete(fetchCache.keys().next().value);
        return val;
      };

      const isPlayable = (p) => !!(p && (p.progressive.length || p.hls.length || p.drm));

      for (const cfgUrl of configUrls) {
        for (const refUrl of referers) {
          const res = await doFetch(cfgUrl, refUrl);
          if (!res) continue;
          if (res.data) {
            let parsed = parseConfig(res.data, cfgUrl);
            if (parsed && !isPlayable(parsed) && parsed.configUrl && parsed.configUrl !== cfgUrl) {
              const res2 = await doFetch(parsed.configUrl, refUrl);
              if (res2 && res2.data) parsed = parseConfig(res2.data, parsed.configUrl) || parsed;
            }
            if (isPlayable(parsed)) {
              return storeCache({ parsed, configUrl: cfgUrl, usedReferer: refUrl });
            }
          } else if (res.status === 200 && res.text && /<html|playerConfig|clip_page_config/i.test(res.text)) {
            const { configs, signedUrls } = extractConfigsAndUrlsFromHtml(res.text, cfgUrl);
            for (const c of configs) {
              const parsed = parseConfig(c, cfgUrl);
              if (isPlayable(parsed)) return storeCache({ parsed, configUrl: cfgUrl, usedReferer: refUrl });
            }
            for (const su of signedUrls.slice(0, 3)) {
              if (configUrls.includes(su)) continue;
              const sRes = await doFetch(su, cfgUrl);
              if (sRes && sRes.data) {
                const parsed = parseConfig(sRes.data, su);
                if (isPlayable(parsed)) return storeCache({ parsed, configUrl: su, usedReferer: refUrl });
              }
            }
          }
          if (res.status === 404 || res.status === 410) break;
        }
      }

      const htmlUrls = [];
      if (ref.embedUrl) htmlUrls.push(ref.embedUrl);
      if (ref.id) {
        const pageUrl = "https://vimeo.com/" + ref.id + (ref.hash ? "/" + encodeURIComponent(ref.hash) : "");
        if (!htmlUrls.includes(pageUrl)) htmlUrls.push(pageUrl);
      }

      for (const htmlUrl of htmlUrls) {
        for (const refUrl of referers) {
          const res = await doFetch(htmlUrl, refUrl);
          if (!res || res.status !== 200 || !res.text) continue;

          const { configs, signedUrls } = extractConfigsAndUrlsFromHtml(res.text, htmlUrl);
          for (const c of configs) {
            const parsed = parseConfig(c, htmlUrl);
            if (isPlayable(parsed)) {
              return storeCache({ parsed, configUrl: parsed.configUrl || htmlUrl, usedReferer: refUrl });
            }
            if (parsed && parsed.configUrl && !signedUrls.includes(parsed.configUrl)) {
              signedUrls.unshift(parsed.configUrl);
            }
          }

          for (const su of signedUrls.slice(0, 4)) {
            const cfgRes = await doFetch(su, htmlUrl);
            if (cfgRes && cfgRes.data) {
              const parsed = parseConfig(cfgRes.data, su);
              if (isPlayable(parsed)) {
                return storeCache({ parsed, configUrl: su, usedReferer: htmlUrl });
              }
            }
          }
          break;
        }
      }

      return null;
    },
  };
})(globalThis);