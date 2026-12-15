function stripHashKeepRoute(u) {
  const s = String(u || '');
  const idx = s.indexOf('#');
  return idx < 0 || /^#!?\/./.test(s.slice(idx)) ? s : s.slice(0, idx);
}

(() => {
  if (window.__snaglyBulk) return;
  window.__snaglyBulk = true;

  const ORIGIN = location.origin;
  const AD_HOST_RE = /(^|[\/._\-])(ads?|adserver|adserve|advert|vast|vmap|preroll|midroll|postroll|promo|sponsor|doubleclick|googlesyndication|exoclick|juicyads|trafficjunky|popads)([\/._\-]|$)/i;
  const NAV_SEG_RE = /^\/(login|signin|signup|register|logout|privacy|terms|contact|about|pricing|support|help|faq|cart|checkout|account|settings|dmca|cookie|genre|genres|category|categories|tag|tags|search|filter|sort|archive|feed|rss)(\/|$)/i;
  const VIDEO_ROUTE_RE = /\/(watch|video|videos|v|play|player|stream|embed|episode|episodes|ep|eps|chapter|chapters|movie|movies|film|clip|clips|show|shows|series|anime|drama|cartoon|donghua|lesson|lecture|course|tutorial|vod|view)\b/i;
  const VIDEO_QUERY_RE = /[?&](v|id|vid|video|ep|episode|chapter|play|watch|stream)=/i;
  const EP_TEXT_RE = /\b(episode|ep\.?|eps\.?|part|pt\.?|chapter|ch\.?|season|vol\.?|ova|ona|special|movie|film)\b|\bs\d+\s*e\d+\b|\be\d{1,4}\b/i;
  const EP_SLUG_RE = /(?:episode|ep|part|chapter|chap|cap|e|v)[-_\/]?\d+/i;
  const NOISE_LABEL_RE = /^(next|prev|previous|older|newer|first|last|more|load more|show more|see all|view all|back|home|menu|close|cancel|share|like|dislike|report|comment|comments|reply|login|log in|sign in|sign up|register|download|subscribe|follow|sort|filter|all|none|«|»|‹|›|<|>|\.\.\.)$/i;

  const selected = new Map();
  const checkboxes = new Map();

  let enabled = false;
  let hostEl = null, shadow = null, layerEl = null, barEl = null, toastEl = null, cntEl = null, qSelEl = null;
  let mutObs = null, pollTimer = 0, toastTimer = 0, rescanTimer = 0, rafScheduled = false;
  let lastPageUrl = location.href.split('#')[0];
  let seenCardUrls = new Set();

  let defaultCfg = { defaultBulkQuality: '1080', fallbackOrder: 'lower-first' };
  try {
    if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.getConfigJson) {
      defaultCfg = Object.assign(defaultCfg, JSON.parse(SnaglyBridge.getConfigJson()));
    }
  } catch {}
  let targetQuality = defaultCfg.defaultBulkQuality || '1080';
  const fallbackOrder = defaultCfg.fallbackOrder || 'lower-first';

  function ensureBulkUi() {
    if (hostEl) return;
    hostEl = document.createElement('div');
    hostEl.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    shadow = hostEl.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
        #layer, #ui { position: fixed; inset: 0; pointer-events: none; }
        .cb {
          position: fixed;
          width: 28px;
          height: 28px;
          display: none;
          pointer-events: auto;
          cursor: pointer;
          border-radius: 8px;
          background: rgba(15, 23, 42, .82);
          backdrop-filter: blur(6px);
          border: 2px solid rgba(255, 255, 255, .86);
          align-items: center;
          justify-content: center;
          color: #fff;
          font-size: 15px;
          font-weight: 800;
          box-shadow: 0 4px 12px rgba(0, 0, 0, .45);
        }
        .cb.cb-sm { width: 22px; height: 22px; font-size: 13px; border-radius: 6px; border-width: 1.5px; }
        .cb.on { background: #2563eb; border-color: #fff; }
        .cb.on::after { content: "✓"; }
        #bar {
          position: fixed;
          bottom: 12px;
          left: 50%;
          transform: translateX(-50%);
          pointer-events: auto;
          display: flex;
          gap: 6px;
          align-items: center;
          padding: 7px 10px 7px 12px;
          background: rgba(15, 23, 42, .94);
          backdrop-filter: blur(14px);
          color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, .16);
          border-radius: 16px;
          box-shadow: 0 14px 36px rgba(0, 0, 0, .48);
          font-size: 12px;
          max-width: 96vw;
          flex-wrap: wrap;
          justify-content: center;
        }
        #cnt { font-weight: 700; padding-right: 4px; font-variant-numeric: tabular-nums; }
        #bar button {
          background: rgba(255, 255, 255, .09);
          color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, .14);
          padding: 6px 10px;
          border-radius: 999px;
          font-weight: 600;
          cursor: pointer;
          font-size: 12px;
          white-space: nowrap;
        }
        #bar button.go { background: #2563eb; border-color: transparent; color: #fff; }
        #qsel {
          background: rgba(255, 255, 255, .09);
          color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, .16);
          border-radius: 999px;
          padding: 6px 9px;
          font-size: 12px;
          font-weight: 700;
        }
        #qsel option { background: #0f172a; color: #f8fafc; }
        #bar button[data-a=close] {
          width: 26px;
          height: 26px;
          padding: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 15px;
        }
        #toast {
          position: fixed;
          bottom: 78px;
          left: 50%;
          transform: translateX(-50%);
          background: rgba(15, 23, 42, .96);
          color: #f8fafc;
          border: 1px solid rgba(37, 99, 235, .65);
          padding: 9px 15px;
          border-radius: 10px;
          font-size: 12px;
          font-weight: 600;
          display: none;
          pointer-events: none;
        }
      </style>
      <div id="layer"></div>
      <div id="ui">
        <div id="bar">
          <span id="cnt">0 selected</span>
          <button data-a="page">+ This page</button>
          <button data-a="all">All</button>
          <button data-a="clear">Clear</button>
          <select id="qsel" title="Target quality">
            <option value="best">Best</option>
            <option value="2160">4K</option>
            <option value="1440">1440p</option>
            <option value="1080">1080p</option>
            <option value="720">720p</option>
            <option value="480">480p</option>
            <option value="360">360p</option>
          </select>
          <button data-a="go" class="go">Download</button>
          <button data-a="close" title="Close bulk checkboxes">×</button>
        </div>
        <div id="toast"></div>
      </div>
    `;
    document.documentElement.appendChild(hostEl);
    layerEl = shadow.getElementById('layer');
    barEl = shadow.getElementById('bar');
    toastEl = shadow.getElementById('toast');
    cntEl = shadow.getElementById('cnt');
    qSelEl = shadow.getElementById('qsel');
    qSelEl.value = String(targetQuality);
    qSelEl.addEventListener('change', () => { targetQuality = qSelEl.value; });
    barEl.addEventListener('click', ev => {
      const action = ev.target.closest('[data-a]')?.dataset.a;
      if (action) handleBarAction(action);
    });
    updateCountUi();
  }

  function showToast(msg, ms = 3200) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, ms);
  }

  function updateCountUi() {
    if (!cntEl) return;
    const n = selected.size;
    cntEl.textContent = n + ' selected';
    shadow.querySelector('[data-a=go]').textContent = n ? ('Download (' + n + ')') : 'Download';
  }

  function syncCheckboxClasses() {
    checkboxes.forEach(item => item.el.classList.toggle('on', selected.has(item.url)));
    updateCountUi();
  }

  function resetPageSelection(newUrl) {
    lastPageUrl = newUrl || location.href.split('#')[0];
    seenCardUrls.clear();
    selected.clear();
    checkboxes.forEach(x => x.el.remove());
    checkboxes.clear();
    updateCountUi();
  }

  function checkSpaNavigation() {
    const cur = location.href.split('#')[0];
    if (cur !== lastPageUrl) {
      resetPageSelection(cur);
      return true;
    }
    return false;
  }

  function handleBarAction(action) {
    if (action === 'page') {
      selected.set(stripHashKeepRoute(location.href), document.title || 'Page video');
      syncCheckboxClasses();
      showToast('Page selected');
    } else if (action === 'all') {
      checkboxes.forEach(item => {
        if (item.el.style.display !== 'none') selected.set(item.url, item.title || '');
      });
      syncCheckboxClasses();
    } else if (action === 'clear') {
      selected.clear();
      syncCheckboxClasses();
    } else if (action === 'close') {
      window.__snaglySetBulkActive(false);
      if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.onBulkStateChanged) {
        SnaglyBridge.onBulkStateChanged(false);
      }
    } else if (action === 'go') {
      if (!selected.size) return showToast('Select videos first or tap + This page');
      const items = [...selected].map(([url, title]) => ({ url, title }));
      try {
        if (typeof SnaglyBridge !== 'undefined' && SnaglyBridge.startBulkDownload) {
          const res = JSON.parse(SnaglyBridge.startBulkDownload(JSON.stringify({
            items: items,
            quality: targetQuality,
            fallbackOrder: fallbackOrder
          })));
          showToast((res && res.added ? res.added : items.length) + ' queued in Downloads');
        }
      } catch {
        showToast('Failed to start bulk downloads');
      }
      selected.clear();
      syncCheckboxClasses();
    }
  }

  // Video card & episode scanner faithfully ported from Snagly h5
  const rootHost = h => h.replace(/^www\./, '').split('.').slice(-2).join('.');
  const textOf = el => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const titleOf = el => {
    const t = (el?.getAttribute?.('title') || el?.getAttribute?.('aria-label') || el?.querySelector?.('img')?.alt || textOf(el) || '').trim().split('\n')[0].slice(0, 120);
    if (/^\d{1,4}$/.test(t)) {
      const base = (document.title || '').split(/\s[-|–—]\s/)[0].trim().slice(0, 60);
      return base ? `${base} - Episode ${t}` : `Episode ${t}`;
    }
    return t;
  };
  const findMedia = el => el ? el.querySelector("img,video,picture,canvas,[style*='background-image']") : null;
  const boxedSize = (r, minW = 36, minH = 22) => r && r.width >= minW && r.height >= minH && r.height <= 260;

  function cleanCandidateUrl(href) {
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) return null;
    let u;
    try { u = new URL(href, location.href); } catch { return null; }
    if (!/^https?:$/.test(u.protocol) || AD_HOST_RE.test(u.hostname + u.pathname) || NAV_SEG_RE.test(u.pathname)) return null;
    const clean = stripHashKeepRoute(u.href);
    if ((u.pathname === '/' && !u.search) || clean === stripHashKeepRoute(location.href)) return null;
    return (rootHost(u.hostname) === rootHost(location.hostname) ||
      /\/(watch|video|videos|v|play|embed|view|media|clip|movie|episode|ep)\b/i.test(u.pathname)) ? clean : null;
  }

  function scanBulkCards() {
    const found = new Map();
    const putCard = (url, keyEl, mediaEl, title, isTextTile = false) => {
      if (!url || !keyEl || !mediaEl) return;
      const r = mediaEl.getBoundingClientRect();
      if (isTextTile ? !boxedSize(r, 36, 22) : (r.width < 88 || r.height < 50)) return;
      const area = r.width * r.height;
      const prev = found.get(url);
      if (!prev || (!isTextTile && prev.isTextTile) || (prev.isTextTile === isTextTile && area > prev.area)) {
        found.set(url, { keyEl, mediaEl, url, title: title || titleOf(keyEl), area, isTextTile });
      }
    };

    const textCandidates = [];
    for (const a of document.querySelectorAll('a[href], [data-href], [data-url], [data-link]')) {
      const raw = a.getAttribute('href') || a.dataset?.href || a.dataset?.url || a.dataset?.link || '';
      const url = cleanCandidateUrl(raw);
      if (!url) continue;
      const media = findMedia(a);
      if (media && !a.closest('header, nav, footer')) {
        const mr = media.getBoundingClientRect();
        if (mr.width >= 88 && mr.height >= 50) {
          putCard(url, a, media, titleOf(a), false);
          continue;
        }
      }
      if (found.has(url)) continue;
      const nav = a.closest("header, nav, footer, [role='navigation'], [role='banner'], [role='contentinfo']");
      if (nav) {
        const meta = ((nav.getAttribute('aria-label') || '') + ' ' + (nav.className || '') + ' ' + (nav.id || '')).toLowerCase();
        if (!/\b(episode|episodes|ep|season|chapter|playlist|video|videos|part|parts)\b/.test(meta) && !EP_TEXT_RE.test(textOf(a))) continue;
      }
      if (!boxedSize(a.getBoundingClientRect(), 36, 22)) continue;
      const txt = textOf(a);
      if (!txt || txt.length > 140 || NOISE_LABEL_RE.test(txt)) continue;
      let parsed;
      try { parsed = new URL(url); } catch { continue; }
      const parent = a.parentElement;
      const bucket = parent ? ((parent.tagName === 'LI' || parent.children.length === 1) && parent.parentElement || parent) : null;
      textCandidates.push({
        el: a,
        url,
        txt,
        title: titleOf(a),
        hasEpText: EP_TEXT_RE.test(txt),
        hasVideoUrl: VIDEO_ROUTE_RE.test(parsed.pathname) || VIDEO_QUERY_RE.test(parsed.search) || EP_SLUG_RE.test(parsed.pathname + parsed.search),
        bucket
      });
    }

    const buckets = new Map();
    textCandidates.forEach(c => {
      if (c.bucket) {
        if (!buckets.has(c.bucket)) buckets.set(c.bucket, []);
        buckets.get(c.bucket).push(c);
      }
    });
    textCandidates.forEach(c => {
      if (found.has(c.url)) return;
      const peers = buckets.get(c.bucket) || [];
      const epCount = peers.filter(p => p.hasEpText || p.hasVideoUrl).length;
      if (c.hasEpText || c.hasVideoUrl || (peers.length >= 2 && epCount >= 2)) {
        putCard(c.url, c.el, c.el, c.title, true);
      }
    });
    return [...found.values()];
  }

  function syncCheckboxes() {
    if (!enabled || !layerEl) return;
    checkSpaNavigation();
    const cards = scanBulkCards();
    const byUrl = new Map(cards.map(c => [c.url, c]));

    checkboxes.forEach((item, keyEl) => {
      if (!keyEl.isConnected || byUrl.get(item.url)?.keyEl !== keyEl) {
        item.el.remove();
        checkboxes.delete(keyEl);
      }
    });

    for (const c of cards) {
      if (checkboxes.has(c.keyEl)) {
        const existing = checkboxes.get(c.keyEl);
        if (existing.url === c.url && existing.m === c.mediaEl) {
          existing.el.classList.toggle('cb-sm', !!c.isTextTile);
          existing.el.classList.toggle('on', selected.has(c.url));
          continue;
        }
        existing.el.remove();
        checkboxes.delete(c.keyEl);
      }
      const cb = document.createElement('div');
      cb.className = 'cb' + (c.isTextTile ? ' cb-sm' : '') + (selected.has(c.url) ? ' on' : '');
      cb.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (checkSpaNavigation()) return scheduleRescan();
        if (selected.has(c.url)) selected.delete(c.url);
        else selected.set(c.url, c.title);
        syncCheckboxClasses();
      });
      layerEl.appendChild(cb);
      checkboxes.set(c.keyEl, { url: c.url, el: cb, title: c.title, m: c.mediaEl, isTextTile: !!c.isTextTile });
    }
    seenCardUrls = new Set(cards.map(c => c.url));
    schedulePosition();
  }

  function positionCheckboxes() {
    rafScheduled = false;
    if (checkSpaNavigation()) return scheduleRescan();
    const vh = window.innerHeight || 800;
    checkboxes.forEach((item, keyEl) => {
      if (!keyEl.isConnected) {
        item.el.remove();
        checkboxes.delete(keyEl);
        return;
      }
      const r = item.m.getBoundingClientRect();
      const minW = item.isTextTile ? 36 : 60, minH = item.isTextTile ? 22 : 40;
      if (r.width < minW || r.height < minH || r.bottom <= 0 || r.top >= vh) {
        item.el.style.display = 'none';
      } else {
        item.el.style.display = 'flex';
        if (item.isTextTile && r.height < 54) {
          item.el.classList.add('cb-sm');
          item.el.style.top = Math.max(r.top + (r.height - 22) / 2, 4) + 'px';
          item.el.style.left = Math.max(r.left + 6, 4) + 'px';
        } else {
          item.el.classList.toggle('cb-sm', !!item.isTextTile);
          item.el.style.top = Math.max(r.top + 8, 4) + 'px';
          item.el.style.left = Math.max(r.left + 8, 4) + 'px';
        }
      }
    });
  }

  function schedulePosition() {
    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(positionCheckboxes);
    }
  }

  function scheduleRescan() {
    checkSpaNavigation();
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(syncCheckboxes, 320);
  }

  window.__snaglySetBulkActive = function (active) {
    enabled = !!active;
    if (enabled) {
      ensureBulkUi();
      hostEl.style.display = '';
      if (mutObs) mutObs.disconnect();
      mutObs = new MutationObserver(() => scheduleRescan());
      mutObs.observe(document.documentElement, { childList: true, subtree: true });
      clearInterval(pollTimer);
      pollTimer = setInterval(() => { if (!document.hidden) syncCheckboxes(); }, 1800);
      window.addEventListener('scroll', schedulePosition, true);
      window.addEventListener('resize', schedulePosition);
      syncCheckboxes();
      updateCountUi();
    } else {
      if (mutObs) mutObs.disconnect();
      clearInterval(pollTimer);
      window.removeEventListener('scroll', schedulePosition, true);
      window.removeEventListener('resize', schedulePosition);
      selected.clear();
      checkboxes.forEach(x => x.el.remove());
      checkboxes.clear();
      if (hostEl) hostEl.style.display = 'none';
    }
  };
})();
