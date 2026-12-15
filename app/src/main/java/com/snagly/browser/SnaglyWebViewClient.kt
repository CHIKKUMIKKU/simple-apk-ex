package com.snagly.browser

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient

class SnaglyWebViewClient(
    private val context: Context,
    private val onUrlChanged: (String) -> Unit,
    private val onBulkUiSync: () -> Boolean
) : WebViewClient() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var lastNotifyAt = 0L
    @Volatile
    private var currentMainUrl: String = ""

    private val earlyHookJs by lazy { readAsset("snagly/snagly_early_hook.js") }
    private val bundleJs by lazy {
        listOf(
            "snagly/detect.js",
            "snagly/socialfix.js",
            "snagly/kvs.js",
            "snagly/vimeofix.js",
            "snagly/hls.js",
            "snagly/dash.js",
            "snagly/pphls.js",
            "snagly/snagly_android_core.js",
            "snagly/snagly_overlay.js",
            "snagly/snagly_bulk.js"
        ).joinToString("\n;\n") { readAsset(it) }
    }

    private fun readAsset(path: String): String {
        return try {
            context.assets.open(path).bufferedReader().use { it.readText() }
        } catch (_: Throwable) {
            ""
        }
    }

    fun injectSnaglyBundle(view: WebView, bulkActive: Boolean) {
        if (bundleJs.isNotBlank()) {
            view.evaluateJavascript(bundleJs, null)
        }
        val flag = if (bulkActive) "true" else "false"
        view.evaluateJavascript(
            "if(window.__snaglySetBulkActive){window.__snaglySetBulkActive($flag);}",
            null
        )
    }

    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val url = request?.url?.toString().orEmpty()
        return !(url.startsWith("http://") || url.startsWith("https://") || url == "about:blank")
    }

    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        if (!url.isNullOrBlank() && url.startsWith("http")) {
            currentMainUrl = url
            StreamRegistry.clearPage(url)
            onUrlChanged(url)
            if (earlyHookJs.isNotBlank()) {
                view?.evaluateJavascript(earlyHookJs, null)
            }
        }
    }

    override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        if (view != null && !url.isNullOrBlank() && url.startsWith("http")) {
            currentMainUrl = url
            onUrlChanged(url)
            injectSnaglyBundle(view, onBulkUiSync())
        }
    }

    override fun shouldInterceptRequest(
        view: WebView?,
        request: WebResourceRequest?
    ): WebResourceResponse? {
        val reqUrl = request?.url?.toString().orEmpty()
        if (reqUrl.startsWith("http")) {
            val headers = request?.requestHeaders
            val rawRef = headers?.get("Referer") ?: headers?.get("referer") ?: ""
            val rawOrg = headers?.get("Origin") ?: headers?.get("origin") ?: ""
            val referer = rawRef.ifBlank { currentMainUrl }
            val origin = rawOrg
            val classified = StreamRegistry.classifyUrl(reqUrl)
            if (classified != null && currentMainUrl.startsWith("http")) {
                StreamRegistry.addStream(
                    currentMainUrl,
                    ObservedStream(
                        url = reqUrl,
                        kind = classified.first,
                        ext = classified.second,
                        referer = referer,
                        origin = origin,
                        docUrl = referer.ifBlank { currentMainUrl }
                    )
                )
                if (view != null) notifyStreamsUpdatedSoon(view)
            } else if ((rawRef.isNotBlank() || rawOrg.isNotBlank()) &&
                Regex("\\.(m3u8|mpd|mp4|m4v|webm|mov|mkv|ts|m4s|key)(\\?|#|$)", RegexOption.IGNORE_CASE).containsMatchIn(reqUrl)
            ) {
                StreamRegistry.recordHeaders(reqUrl, referer, origin)
            }
        }
        return super.shouldInterceptRequest(view, request)
    }

    private fun notifyStreamsUpdatedSoon(view: WebView) {
        val now = System.currentTimeMillis()
        if (now - lastNotifyAt < 700) return
        lastNotifyAt = now
        mainHandler.postDelayed({
            try {
                view.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('snagly:streamsUpdated'));",
                    null
                )
            } catch (_: Throwable) {
            }
        }, 350)
    }
}
