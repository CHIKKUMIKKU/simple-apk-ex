(() => {
  if (globalThis.__snaglyOverlayLoaded) return;
  globalThis.__snaglyOverlayLoaded = true;

  const AD_SEL = [
    "[class*='ad-playing']", "[class*='ad-showing']", "[class*='is-ad']",
    "[class*='vjs-ad']", "[class*='jw-flag-ads']", "[data-ad-playing='true']",
    "[class*='ima-']", "[class*='vast']"
  ].join(',');
  const PREVIEW_RE = /(^|[\/._-])(preview|thumb|thumbnail|hover|teaser|trailer|promo|intro|outro|sample|mediabook|storyboard|sprite|mosaic|gif)([\/._-]|$)/i;

  let hostEl = null, shadow = null, layerEl = null;
  let rafId = 0, activeMenuVideo = null;
  let detectedOnPage = false;
  const overlays = new Map();

  function ensureLayer() {
    const fs = document.fullscreenElement;
    const parent = fs && fs.tagName !== 'VIDEO' && fs.tagName !== 'IFRAME'
      ? fs
      : (document.documentElement || document.body);
    if (!parent) return false;
    if (!hostEl) {
      hostEl = document.createElement('snagly-video-overlay');
      hostEl.style.cssText = 'position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important;margin:0!important;padding:0!important;border:0!important;display:block!important;';
      shadow = hostEl.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial;
          position: fixed;
          inset: 0;
          z-index: 2147483646;
          pointer-events: none;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        * { box-sizing: border-box; }
        .sn-layer { position: fixed; inset: 0; pointer-events: none; }
        .sn-wrap {
          position: fixed;
          pointer-events: none;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 6px;
          opacity: 0;
          transition: opacity 150ms ease;
          transform: translate3d(0, 0, 0);
        }
        .sn-wrap.visible { opacity: 1; }
        .sn-wrap[hidden] { display: none !important; }
        .sn-bar {
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          padding: 3px;
          border-radius: 10px;
          background: rgba(15, 23, 42, 0.88);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          border: 1px solid rgba(255, 255, 255, 0.18);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.36);
        }
        .sn-btn {
          appearance: none;
          border: 0;
          margin: 0;
          height: 28px;
          padding: 0 10px;
          border-radius: 7px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          font: 700 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          color: #ffffff;
          background: #2563eb;
          cursor: pointer;
          white-space: nowrap;
        }
        .sn-btn:active { transform: scale(0.96); }
        .sn-btn svg { width: 14px; height: 14px; flex: none; }
        .sn-btn .sn-chev { width: 12px; height: 12px; opacity: 0.9; margin-left: -1px; }
        .sn-btn[hidden] { display: none !important; }
        .sn-wrap.compact .sn-bar { padding: 2px; border-radius: 8px; }
        .sn-wrap.compact .sn-btn { height: 25px; padding: 0 8px; font-size: 11px; border-radius: 6px; }
        .sn-wrap.micro .sn-btn { width: 26px; height: 26px; padding: 0; }
        .sn-wrap.micro .sn-lbl, .sn-wrap.micro .sn-chev { display: none; }
        .sn-menu {
          pointer-events: auto;
          width: var(--sn-menu-w, 224px);
          max-width: calc(100vw - 16px);
          max-height: var(--sn-menu-h, 250px);
          overflow-y: auto;
          background: rgba(15, 23, 42, 0.96);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          border: 1px solid rgba(255, 255, 255, 0.18);
          border-radius: 11px;
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.52);
          color: #f8fafc;
          padding: 6px;
          display: flex;
          flex-direction: column;
          gap: 4px;
          overscroll-behavior: contain;
        }
        .sn-menu[hidden] { display: none !important; }
        .sn-menu-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 6px 5px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.1);
          font-size: 11px;
          color: #94a3b8;
        }
        .sn-menu-title { font-weight: 700; color: #e2e8f0; }
        .sn-opt {
          appearance: none;
          width: 100%;
          border: 1px solid rgba(255, 255, 255, 0.08);
          background: rgba(255, 255, 255, 0.06);
          color: #f8fafc;
          border-radius: 8px;
          padding: 8px 9px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          text-align: left;
          cursor: pointer;
          font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .sn-opt:active { background: rgba(37, 99, 235, 0.35); }
        .sn-opt:disabled { opacity: 0.58; }
        .sn-opt-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .sn-opt-res { font-size: 12.5px; font-weight: 700; color: #f8fafc; }
        .sn-opt-sub { font-size: 10.5px; font-weight: 500; color: #94a3b8; }
        .sn-opt-tag { flex: none; font-size: 11px; font-weight: 700; color: #93c5fd; }
        .sn-msg {
          padding: 7px 8px;
          border-radius: 8px;
          font-size: 11.5px;
          line-height: 1.35;
          color: #cbd5e1;
          background: rgba(255, 255, 255, 0.06);
        }
        .sn-msg.ok { background: rgba(22, 163, 74, 0.25); color: #bbf7d0; }
        .sn-msg.err { background: rgba(220, 38, 38, 0.25); color: #fecaca; }
      `;
      layerEl = document.createElement('div');
      layerEl.className = 'sn-layer';
      shadow.appendChild(style);
      shadow.appendChild(layerEl);
    }
    if (hostEl.parentNode !== parent) parent.appendChild(hostEl);
    return true;
  }

  function snCardLink(el) {
    try {
      if (!el || el.tagName === 'IFRAME') return '';
      const likely = el.tagName === 'IMG' || el.loop || el.muted || !el.controls ||
        (Number.isFinite(el.duration) && el.duration > 0 && el.duration <= 90);
      if (!likely) return '';
      const here = location.href.split('#')[0];
      const cleanHref = h => {
        try {
          const u = new URL(h, location.href);
          if (!/^https?:$/.test(u.protocol)) return '';
          return u.href.split('#')[0] === here ? '' : u.href;
        } catch { return ''; }
      };
      const a = el.closest && el.closest('a[href]');
      if (a) {
        const r = cleanHref(a.getAttribute('href'));
        if (r) return r;
      }
      const vr = el.getBoundingClientRect();
      const va = Math.max(1, vr.width * vr.height);
      let p = el.parentElement;
      for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
        const ls = p.querySelectorAll ? p.querySelectorAll('a[href]') : [];
        for (const l of ls) {
          const r = cleanHref(l.getAttribute('href'));
          if (!r) continue;
          const lr = l.getBoundingClientRect();
          const w = Math.min(vr.right, lr.right) - Math.max(vr.left, lr.left);
          const hh = Math.min(vr.bottom, lr.bottom) - Math.max(vr.top, lr.top);
          if (w > 0 && hh > 0 && w * hh >= 0.5 * va) return r;
        }
      }
      return '';
    } catch { return ''; }
  }

  function snCardDur(el) {
    try {
      let p = (el.closest && el.closest('a[href]')) || el.parentElement;
      for (let lv = 0; lv < 4 && p; lv++, p = p.parentElement) {
        if (lv > 0 && p.querySelectorAll('img,video').length > 3) break;
        let k = 0;
        for (const x of p.querySelectorAll('span,div,time,b,i,small,p,em')) {
          if (++k > 80) break;
          if (x.childElementCount) continue;
          const t = (x.textContent || '').trim();
          if (t.length < 3 || t.length > 12) continue;
          const m = t.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
          if (m) return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
          const mins = t.match(/^(\d{1,3})\s*min(?:s|utes?)?$/i);
          if (mins) return (+mins[1]) * 60;
        }
      }
    } catch {}
    return 0;
  }

  function snIsVideoCard(im) {
    try {
      const link = snCardLink(im);
      if (!link) return false;
      if (snCardDur(im) > 0) return true;
      const u = new URL(link);
      return u.origin === location.origin &&
        /(^|[\/_.-])(videos?|watch|view|embed|clip|movie|movies|series|show|shows|film|episode|episodes|ep|anime|stream|play|v|viewkey)([\/_.?=-]|$)|[?&](v|viewkey|video_id|ep|id)=/i.test(u.pathname + u.search);
    } catch { return false; }
  }

  function collectSrcHints(el) {
    const out = [], seen = new Set();
    const add = (raw, hint) => {
      const s = String(raw || '').trim();
      if (!s || /^(blob|data|javascript):/i.test(s)) return;
      try {
        const abs = new URL(s, location.href).href;
        if (!/^https?:/i.test(abs) || PREVIEW_RE.test(abs) || seen.has(abs)) return;
        seen.add(abs);
        out.push({ url: abs, hintLabel: hint || '' });
      } catch {}
    };
    if (el && el.tagName !== 'IMG') {
      add(el.currentSrc, '');
      add(el.src, '');
      el.querySelectorAll('source').forEach(s => {
        add(s.src || s.getAttribute('src'), s.getAttribute('label') || s.getAttribute('size') || s.getAttribute('res') || '');
      });
    }
    return out;
  }

  function isVisibleTarget(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest(AD_SEL)) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.02) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 110 || r.height < 64) return false;
    if (el.tagName === 'VIDEO' && el.muted && el.loop && !el.controls && r.width < 170 && r.height < 170 && !(el.duration > 15)) return false;
    return true;
  }

  function fmtSize(n) {
    const b = Number(n) || 0;
    if (!b) return '';
    if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
    if (b >= 1048576) return Math.round(b / 1048576) + ' MB';
    return Math.round(b / 1024) + ' KB';
  }

  function closeMenu(item) {
    if (!item) return;
    item.menuOpen = false;
    item.menuEl.hidden = true;
    if (activeMenuVideo === item.video) activeMenuVideo = null;
    scheduleLayout();
  }

  function refreshButtonVisibility(item) {
    const show = detectedOnPage || !!item.card || !!item.isPlayerFrame || item.video.tagName === 'VIDEO';
    item.dlBtn.hidden = !show;
    if (!show && activeMenuVideo === item.video) closeMenu(item);
  }

  async function startResolutionDownload(item, opt, title) {
    const buttons = item.menuEl.querySelectorAll('.sn-opt');
    buttons.forEach(b => { b.disabled = true; });
    const cleanTitle = (title || document.title || 'video').replace(/\s+[-|]\s+[^-|]{2,40}$/, '').trim() || 'video';
    let resp = { ok: false, error: 'Download bridge unavailable' };
    try {
      if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.startSingleDownload) {
        resp = JSON.parse(SnaglyBridge.startSingleDownload(JSON.stringify({
          pageUrl: location.href,
          title: cleanTitle,
          url: opt.url,
          finalUrl: opt.finalUrl || opt.url,
          audioUrl: opt.audioUrl || '',
          kind: opt.kind || 'hls',
          ext: opt.ext || 'mp4',
          label: opt.label || 'Video',
          size: opt.size || 0,
          dashSegs: opt.dashSegs || null,
          dashAudioSegs: opt.dashAudioSegs || null,
          reqHeaders: opt.reqHeaders || null,
          docUrl: opt.docUrl || location.href
        })));
      }
    } catch (e) {
      resp = { ok: false, error: String(e && e.message || e) };
    }
    setTimeout(() => { buttons.forEach(b => { b.disabled = false; }); }, 450);

    if (resp && resp.ok) {
      item.menuStatus.className = 'sn-msg ok';
      item.menuStatus.hidden = false;
      item.menuStatus.textContent = 'Download started (' + (opt.label || 'Video') + ')';
      setTimeout(() => closeMenu(item), 1500);
    } else {
      item.menuStatus.className = 'sn-msg err';
      item.menuStatus.hidden = false;
      item.menuStatus.textContent = (resp && resp.error) || 'Could not start download.';
    }
  }

  async function openResolutionsMenu(item, silentRefresh) {
    if (!silentRefresh) {
      item.menuList.innerHTML = '';
      item.menuStatus.hidden = false;
      item.menuStatus.className = 'sn-msg';
      item.menuStatus.textContent = 'Getting resolutions, please wait…';
    }
    scheduleLayout();

    const cl = snCardLink(item.video);
    const iframeSrcs = [];
    if (item.video && item.video.tagName === 'IFRAME') {
      const s = item.video.src || item.video.getAttribute('data-src') || '';
      if (/^https?:/i.test(s)) iframeSrcs.push(s);
    } else {
      document.querySelectorAll('iframe').forEach(fr => {
        const r = fr.getBoundingClientRect();
        const s = fr.src || fr.getAttribute('data-src') || '';
        if (r.width >= 240 && r.height >= 140 && /^https?:/i.test(s) && !/(doubleclick|googlesyndication|recaptcha|hcaptcha|disqus|facebook\.com\/plugins|twitter\.com\/widgets)/i.test(s)) {
          iframeSrcs.push(s);
        }
      });
    }
    const res = globalThis.SnaglyCore
      ? await globalThis.SnaglyCore.resolveOverlayResolutions({
          pageUrl: location.href,
          cardLink: cl,
          iframeSrcs: iframeSrcs,
          srcHints: collectSrcHints(item.video),
          videoSrc: (item.video.tagName === 'IMG' || item.video.tagName === 'IFRAME') ? '' : (item.video.currentSrc || item.video.src || ''),
          cardDur: snCardDur(item.video),
          videoW: item.video.videoWidth || 0,
          videoH: item.video.videoHeight || 0,
          videoDur: Number.isFinite(item.video.duration) ? item.video.duration : 0
        }).catch(() => null)
      : null;

    if (!item.menuOpen) return;
    const list = (res && Array.isArray(res.resolutions)) ? res.resolutions : [];
    if (!res || !res.ok || !list.length) {
      item.menuStatus.hidden = false;
      item.menuStatus.className = 'sn-msg err';
      item.menuStatus.textContent = (res && res.error) || 'No downloadable resolutions detected yet.';
      scheduleLayout();
      return;
    }

    detectedOnPage = true;
    item.menuStatus.hidden = true;
    item.menuList.innerHTML = '';

    for (const opt of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sn-opt';

      const main = document.createElement('span');
      main.className = 'sn-opt-main';

      const resEl = document.createElement('span');
      resEl.className = 'sn-opt-res';
      resEl.textContent = opt.label || (opt.h ? (opt.h >= 2160 ? '4K (2160p)' : opt.h + 'p') : 'Video');

      const subEl = document.createElement('span');
      subEl.className = 'sn-opt-sub';
      const meta = [
        opt.sizeText || (opt.isLive ? 'Live capture' : (fmtSize(opt.size) || 'Size varies')),
        opt.kind === 'hls' ? 'HLS' : opt.kind === 'dash' ? 'DASH' : (opt.ext || 'MP4').toUpperCase()
      ].filter(Boolean);
      subEl.textContent = meta.join(' · ');

      main.appendChild(resEl);
      main.appendChild(subEl);

      const tag = document.createElement('span');
      tag.className = 'sn-opt-tag';
      tag.textContent = 'Save';

      btn.appendChild(main);
      btn.appendChild(tag);
      btn.onclick = ev => {
        ev.stopPropagation();
        startResolutionDownload(item, opt, res.title || '');
      };
      item.menuList.appendChild(btn);
    }
    scheduleLayout();
  }

  function attachOverlay(el) {
    if (overlays.has(el) || !ensureLayer()) return;
    const wrap = document.createElement('div');
    wrap.className = 'sn-wrap';

    const bar = document.createElement('div');
    bar.className = 'sn-bar';

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'sn-btn dl';
    dlBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5v10m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="sn-lbl">Download</span><span class="sn-chev"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
    dlBtn.title = 'Select resolution to download';
    bar.appendChild(dlBtn);

    const menuEl = document.createElement('div');
    menuEl.className = 'sn-menu';
    menuEl.hidden = true;

    const head = document.createElement('div');
    head.className = 'sn-menu-head';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'sn-menu-title';
    titleSpan.textContent = 'Detected Resolutions';
    head.appendChild(titleSpan);

    const status = document.createElement('div');
    status.className = 'sn-msg';
    status.hidden = true;

    const menuList = document.createElement('div');
    menuList.style.cssText = 'display:flex;flex-direction:column;gap:4px;';

    menuEl.appendChild(head);
    menuEl.appendChild(status);
    menuEl.appendChild(menuList);

    wrap.appendChild(bar);
    wrap.appendChild(menuEl);
    layerEl.appendChild(wrap);

    const item = {
      video: el,
      wrap: wrap,
      dlBtn: dlBtn,
      menuEl: menuEl,
      menuStatus: status,
      menuList: menuList,
      menuOpen: false,
      pointerInside: false,
      hoverUntil: Date.now() + 4000,
      card: el.tagName === 'IMG',
      isPlayerFrame: el.tagName === 'IFRAME',
      cardLink: snCardLink(el),
      cleanup: null
    };

    dlBtn.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (item.menuOpen) {
        closeMenu(item);
      } else {
        for (const other of overlays.values()) {
          if (other !== item && other.menuOpen) closeMenu(other);
        }
        activeMenuVideo = item.video;
        item.menuOpen = true;
        item.menuEl.hidden = false;
        openResolutionsMenu(item, false);
      }
    });

    const keepVisible = () => {
      item.hoverUntil = Date.now() + 4000;
      refreshButtonVisibility(item);
      scheduleLayout();
    };
    el.addEventListener('touchstart', keepVisible, { passive: true });
    el.addEventListener('play', keepVisible, { passive: true });
    el.addEventListener('loadedmetadata', keepVisible, { passive: true });

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => scheduleLayout());
      ro.observe(el);
    }

    item.cleanup = () => {
      el.removeEventListener('touchstart', keepVisible);
      el.removeEventListener('play', keepVisible);
      el.removeEventListener('loadedmetadata', keepVisible);
      if (ro) ro.disconnect();
      wrap.remove();
    };

    overlays.set(el, item);
    refreshButtonVisibility(item);
    scheduleLayout();
  }

  let scanT = 0, scanW = 0;
  function scanCards() {
    const now = Date.now();
    if (now - scanT < 650) {
      clearTimeout(scanW);
      scanW = setTimeout(scanCards, 680);
      return;
    }
    scanT = now;
    const vh = window.innerHeight || 800;
    let cnt = 0;
    for (const [k, w] of overlays) {
      if (k.tagName !== 'IMG') continue;
      const r = k.getBoundingClientRect();
      if (!k.isConnected || r.bottom < -2500 || r.top > vh + 3000) {
        if (w.cleanup) w.cleanup();
        overlays.delete(k);
        continue;
      }
      cnt++;
    }
    if (cnt >= 120) return;
    for (const im of document.querySelectorAll('a[href] img')) {
      if (cnt >= 120) break;
      if (overlays.has(im)) continue;
      const r = im.getBoundingClientRect();
      if (r.width < 120 || r.height < 68) continue;
      const ratio = r.width / r.height;
      if (ratio < 0.52 || ratio > 2.6) continue;
      if (r.bottom < -600 || r.top > vh + 1200) continue;
      if (im.closest('nav,footer,[role=navigation]')) continue;
      if (!snIsVideoCard(im)) continue;
      if ((ratio < 1.2 || ratio > 2.4) && !(snCardDur(im) > 0) && !/\/(movie|movies|series|show|shows|film|episode|watch|video|videos|clip|anime|stream)\b/i.test(snCardLink(im))) continue;
      attachOverlay(im);
      const ov = overlays.get(im);
      if (ov) { ov.card = true; cnt++; }
    }
    scheduleLayout();
  }

  const AD_IFRAME_RE = /(doubleclick|googlesyndication|googleadservices|recaptcha|hcaptcha|facebook\.com\/plugins|twitter\.com\/widgets|disqus|analytics|adservice|chat)/i;
  const PLAYER_IFRAME_RE = /(embed|player|upcloud|megacloud|vidcloud|rabbit|stream|video|vimeo|dailymotion|dood|voe|filemoon|jwplayer|hls)/i;

  function isPlayerIframe(fr) {
    if (!fr || fr.tagName !== 'IFRAME' || fr.closest('nav,footer,[role=navigation]')) return false;
    if (fr.closest(AD_SEL)) return false;
    const r = fr.getBoundingClientRect();
    if (r.width < 240 || r.height < 140) return false;
    const ratio = r.width / Math.max(1, r.height);
    if (ratio < 0.85 || ratio > 2.8) return false;
    const src = fr.src || fr.getAttribute('data-src') || fr.getAttribute('data-lazy-src') || '';
    if (src && AD_IFRAME_RE.test(src)) return false;
    const idcls = (fr.id || '') + ' ' + (fr.className || '');
    return detectedOnPage || PLAYER_IFRAME_RE.test(src) || PLAYER_IFRAME_RE.test(idcls) || (r.width >= 280 && r.height >= 170);
  }

  function scanMediaElements() {
    scanCards();
    for (const [el, item] of overlays) {
      if (!el.isConnected) {
        if (activeMenuVideo === el) activeMenuVideo = null;
        if (item.cleanup) item.cleanup();
        overlays.delete(el);
      }
    }
    let hasMainVideo = false;
    document.querySelectorAll('video').forEach(v => {
      const r = v.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 120 && isVisibleTarget(v)) hasMainVideo = true;
      if (overlays.has(v)) refreshButtonVisibility(overlays.get(v));
      else attachOverlay(v);
    });
    if (!hasMainVideo) {
      document.querySelectorAll('iframe').forEach(fr => {
        if (isPlayerIframe(fr)) {
          if (overlays.has(fr)) refreshButtonVisibility(overlays.get(fr));
          else attachOverlay(fr);
        }
      });
    } else {
      for (const [el, item] of overlays) {
        if (el.tagName === 'IFRAME' && !item.menuOpen) {
          if (item.cleanup) item.cleanup();
          overlays.delete(el);
        }
      }
    }
    scheduleLayout();
  }

  function hideDupVideoOverCard(el, item) {
    if (item.menuOpen || el.tagName === 'IMG' || el.tagName === 'IFRAME') return false;
    const link = snCardLink(el);
    if (!link) return false;
    for (const [k, ov] of overlays) {
      if (k.tagName === 'IMG' && k.isConnected && ov.cardLink === link) return true;
    }
    return false;
  }

  function layoutAll() {
    rafId = 0;
    if (!ensureLayer()) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    for (const [el, item] of overlays) {
      if (!isVisibleTarget(el) || hideDupVideoOverCard(el, item)) {
        item.wrap.hidden = true;
        continue;
      }
      const r = el.getBoundingClientRect();
      const left = Math.max(0, r.left), top = Math.max(0, r.top);
      const right = Math.min(vw, r.right), visW = right - left;
      const visH = Math.min(vh, r.bottom) - top;
      if (visW < 100 || visH < 60 || r.bottom <= 0 || r.top >= vh) {
        item.wrap.hidden = true;
        continue;
      }
      item.wrap.hidden = false;
      refreshButtonVisibility(item);
      const compact = visW < 340 || r.width < 340 || visH < 180;
      const micro = visW < 180 || r.width < 180;
      item.wrap.classList.toggle('compact', compact);
      item.wrap.classList.toggle('micro', micro);

      const pad = compact ? 8 : 10;
      const posRight = Math.max(8, vw - (right - pad));
      const posTop = Math.max(8, Math.min(vh - 42, top + pad));
      const menuW = Math.max(188, Math.min(248, vw - 24));
      const menuH = Math.max(110, Math.min(260, vh - posTop - 48));

      item.wrap.style.setProperty('--sn-menu-w', Math.round(menuW) + 'px');
      item.wrap.style.setProperty('--sn-menu-h', Math.round(menuH) + 'px');
      item.wrap.style.top = Math.round(posTop) + 'px';
      item.wrap.style.right = Math.round(posRight) + 'px';
      item.wrap.style.left = 'auto';
      item.wrap.classList.add('visible');
    }
  }

  function scheduleLayout() {
    if (!rafId) rafId = requestAnimationFrame(layoutAll);
  }

  function checkDetectedState() {
    try {
      if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.getObservedStreams) {
        const list = JSON.parse(SnaglyBridge.getObservedStreams(location.href) || '[]');
        if (list.length > 0) detectedOnPage = true;
      }
      if (!detectedOnPage && document.querySelector('video')) detectedOnPage = true;
      for (const item of overlays.values()) refreshButtonVisibility(item);
      scheduleLayout();
    } catch {}
  }

  document.addEventListener('click', ev => {
    if (!activeMenuVideo) return;
    const path = ev.composedPath ? ev.composedPath() : [];
    if (hostEl && path.includes(hostEl)) return;
    const item = overlays.get(activeMenuVideo);
    if (item) closeMenu(item);
  }, true);

  window.addEventListener('scroll', () => { scanCards(); scheduleLayout(); }, { capture: true, passive: true });
  window.addEventListener('resize', scheduleLayout, { passive: true });
  document.addEventListener('fullscreenchange', () => { ensureLayer(); scheduleLayout(); });
  window.addEventListener('snagly:streamsUpdated', () => {
    checkDetectedState();
    if (activeMenuVideo) {
      const item = overlays.get(activeMenuVideo);
      if (item && item.menuOpen) openResolutionsMenu(item, true);
    }
  });

  if (document.documentElement) {
    new MutationObserver(() => scanMediaElements()).observe(document.documentElement, { childList: true, subtree: true });
  }
  scanMediaElements();
  checkDetectedState();
  setInterval(() => {
    if (document.visibilityState === 'visible') checkDetectedState();
  }, 3000);
})();
