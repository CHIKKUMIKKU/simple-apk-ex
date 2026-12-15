package com.snagly.browser

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference

object HeadlessSniffer {

    private val adUrlRegex = Regex(
        "(doubleclick\\.net|googlesyndication\\.com|googleadservices\\.com|popads\\.net|propellerads|exoclick|juicyads|trafficjunky|adskeeper|mgid\\.com|popunder|onclicka|bet365|1xbet)",
        RegexOption.IGNORE_CASE
    )

    @SuppressLint("SetJavaScriptEnabled")
    fun probeUrl(
        context: Context,
        targetUrl: String,
        timeoutMs: Long = 18000L,
        onComplete: (JSONObject) -> Unit
    ) {
        val mainHandler = Handler(Looper.getMainLooper())
        mainHandler.post {
            var finished = false
            val startedAt = System.currentTimeMillis()
            val currentDocUrl = AtomicReference(targetUrl)
            var settleRunnable: Runnable? = null

            val webView = WebView(context.applicationContext)
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

            val observed = CopyOnWriteArrayList<ObservedStream>()
            val earlyHook = try {
                context.assets.open("snagly/snagly_early_hook.js").bufferedReader().use { it.readText() }
            } catch (_: Throwable) { "" }

            fun finishWith(probeJson: JSONObject?) {
                if (finished) return
                finished = true
                settleRunnable?.let { mainHandler.removeCallbacks(it) }
                val out = JSONObject()
                out.put("ok", true)
                out.put("finalUrl", webView.url ?: targetUrl)
                out.put("title", webView.title ?: "")
                val arr = JSONArray()
                for (item in observed.distinctBy { it.url }) {
                    val o = JSONObject().apply {
                        put("url", item.url)
                        put("kind", item.kind)
                        put("ext", item.ext)
                        put("referer", item.referer)
                        put("origin", item.origin)
                        put("docUrl", item.docUrl)
                    }
                    arr.put(o)
                }
                out.put("streams", arr)
                if (probeJson != null) {
                    out.put("probe", probeJson)
                }
                try {
                    webView.stopLoading()
                    webView.destroy()
                } catch (_: Throwable) {
                }
                onComplete(out)
            }

            fun stimulateAndProbeDom(force: Boolean) {
                if (finished) return
                val probeScript = """
                    (function(){
                      try {
                        document.querySelectorAll('video').forEach(function(v){
                          try { v.muted = true; v.preload = 'auto'; var p = v.play(); if(p&&p.catch)p.catch(function(){}); } catch(e){}
                        });
                        var clickSels = [
                          '.vjs-big-play-button',
                          '.jw-display-icon-container',
                          '.jw-icon-display',
                          '.plyr__control--overlaid',
                          '[data-plyr="play"]',
                          '.fp-play',
                          '.play-button',
                          '.btn-play',
                          '[class*="play-btn"]',
                          '[aria-label="Play"]',
                          '[class*="skip-ad"]',
                          '[class*="skipAd"]'
                        ];
                        clickSels.forEach(function(sel){
                          document.querySelectorAll(sel).forEach(function(btn){
                            try { if (btn && btn.offsetParent !== null) btn.click(); } catch(e){}
                          });
                        });
                      } catch(e){}
                      var urls = [];
                      var iframes = [];
                      var seenU = new Set();
                      var addU = function(u, hint) {
                        if (!u || typeof u !== 'string') return;
                        u = u.trim();
                        if (!/^https?:/i.test(u)) return;
                        if (seenU.has(u)) return;
                        seenU.add(u);
                        urls.push({url: u, hintLabel: hint || ''});
                      };
                      try {
                        if (Array.isArray(window.__snaglyEarlyUrls)) {
                          window.__snaglyEarlyUrls.forEach(function(x){ if(x&&x.url) addU(x.url, x.hintLabel || ''); });
                        }
                        if (typeof performance !== 'undefined' && performance.getEntriesByType) {
                          performance.getEntriesByType('resource').forEach(function(e){
                            if (/\.(mp4|m4v|webm|mov|m3u8|mpd)(\?|#|$)/i.test(e.name)) addU(e.name, '');
                          });
                        }
                        document.querySelectorAll('video, video source').forEach(function(el){
                          addU(el.currentSrc || el.src || el.getAttribute('src') || '', el.getAttribute('label') || el.getAttribute('size') || el.getAttribute('res') || '');
                        });
                        document.querySelectorAll('[data-src],[data-sources],[data-config],[data-file],[data-video]').forEach(function(el){
                          ['data-src','data-sources','data-config','data-file','data-video'].forEach(function(attr){
                            var v = el.getAttribute(attr);
                            if (v && /^https?:/i.test(v)) addU(v, '');
                          });
                        });
                        if (typeof window.jwplayer === 'function') {
                          try {
                            var jp = window.jwplayer();
                            var pl = jp && jp.getPlaylist && jp.getPlaylist();
                            if (Array.isArray(pl)) pl.forEach(function(it){
                              (it.sources || []).forEach(function(s){ if (s && s.file) addU(s.file, s.label || ''); });
                            });
                          } catch(e){}
                        }
                        ['playerConfig','videoConfig','flashvars','__INITIAL_STATE__','__NEXT_DATA__'].forEach(function(k){
                          try {
                            var obj = window[k];
                            if (obj && typeof obj === 'object') {
                              var str = JSON.stringify(obj).replace(/\\\//g, '/');
                              var mm = str.match(/https?:\/\/[^\s"'<>\\()]+?\.(?:m3u8|mpd|mp4|webm|m4v)(?:\?[^\s"'<>\\()]*)?/gi);
                              if (mm) mm.slice(0, 20).forEach(function(u){ addU(u, ''); });
                            }
                          } catch(e){}
                        });
                        document.querySelectorAll('iframe').forEach(function(fr){
                          var s = fr.src || fr.getAttribute('data-src') || fr.getAttribute('data-lazy-src') || '';
                          if (/^https?:/i.test(s) && !/(doubleclick|googlesyndication|recaptcha|hcaptcha|facebook\.com\/plugins|disqus)/i.test(s)) {
                            iframes.push(s);
                          }
                        });
                        for (var i = 0; i < document.scripts.length; i++) {
                          var txt = document.scripts[i].textContent || '';
                          if (!txt || txt.length > 500000) continue;
                          var norm = txt.replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u002F/gi, '/');
                          var m = norm.match(/https?:\/\/[^\s"'<>\\()]+?\.(?:m3u8|mpd|mp4|webm|m4v)(?:\?[^\s"'<>\\()]*)?/gi);
                          if (m) m.slice(0, 30).forEach(function(u){ addU(u, ''); });
                        }
                      } catch(e){}
                      return JSON.stringify({
                        title: document.title || '',
                        htmlHead: (document.documentElement ? document.documentElement.outerHTML : '').slice(0, 320000),
                        urls: urls,
                        iframes: iframes.slice(0, 6)
                      });
                    })();
                """.trimIndent()
                webView.evaluateJavascript(probeScript) { raw ->
                    var parsed: JSONObject? = null
                    try {
                        val str = if (raw != null && raw != "null") {
                            org.json.JSONTokener(raw).nextValue().toString()
                        } else ""
                        if (str.startsWith("{")) parsed = JSONObject(str)
                    } catch (_: Throwable) {
                    }
                    val elapsed = System.currentTimeMillis() - startedAt
                    val hasAdaptive = observed.any { it.kind == "hls" || it.kind == "dash" }
                    val domUrlCount = parsed?.optJSONArray("urls")?.length() ?: 0
                    val hasAny = observed.isNotEmpty() || domUrlCount > 0
                    if (force || (hasAdaptive && elapsed >= 2800L) || (hasAny && elapsed >= 5800L)) {
                        finishWith(parsed)
                    }
                }
            }

            fun scheduleSettle(delayMs: Long) {
                if (finished) return
                settleRunnable?.let { mainHandler.removeCallbacks(it) }
                val r = Runnable { stimulateAndProbeDom(false) }
                settleRunnable = r
                mainHandler.postDelayed(r, delayMs)
            }

            webView.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                userAgentString = SnaglyApp.userAgent
            }

            webView.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val u = request?.url?.toString().orEmpty()
                    if (!(u.startsWith("http://") || u.startsWith("https://"))) return true
                    if (request?.isForMainFrame == true && adUrlRegex.containsMatchIn(u)) return true
                    return false
                }

                override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                    if (url != null && url.startsWith("http")) {
                        currentDocUrl.set(url)
                    }
                    if (earlyHook.isNotBlank()) view?.evaluateJavascript(earlyHook, null)
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    mainHandler.postDelayed({ stimulateAndProbeDom(false) }, 1400L)
                    mainHandler.postDelayed({ stimulateAndProbeDom(false) }, 3200L)
                    mainHandler.postDelayed({ stimulateAndProbeDom(false) }, 6000L)
                }

                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val reqUrl = request?.url?.toString().orEmpty()
                    if (reqUrl.startsWith("http") && !adUrlRegex.containsMatchIn(reqUrl)) {
                        val hdrs = request?.requestHeaders
                        val rawRef = hdrs?.get("Referer") ?: hdrs?.get("referer") ?: ""
                        val rawOrg = hdrs?.get("Origin") ?: hdrs?.get("origin") ?: ""
                        val ref = rawRef.ifBlank { currentDocUrl.get() }
                        val c = StreamRegistry.classifyUrl(reqUrl)
                        if (c != null) {
                            observed.add(
                                ObservedStream(
                                    url = reqUrl,
                                    kind = c.first,
                                    ext = c.second,
                                    referer = ref,
                                    origin = rawOrg,
                                    docUrl = ref
                                )
                            )
                            StreamRegistry.recordHeaders(reqUrl, ref, rawOrg)
                            scheduleSettle(if (c.first == "hls" || c.first == "dash") 1600L else 2400L)
                        } else if ((rawRef.isNotBlank() || rawOrg.isNotBlank()) &&
                            Regex("\\.(ts|m4s|key)(\\?|#|$)", RegexOption.IGNORE_CASE).containsMatchIn(reqUrl)
                        ) {
                            StreamRegistry.recordHeaders(reqUrl, ref, rawOrg)
                        }
                    }
                    return super.shouldInterceptRequest(view, request)
                }
            }

            mainHandler.postDelayed({ stimulateAndProbeDom(true) }, timeoutMs)
            webView.loadUrl(targetUrl)
        }
    }
}
