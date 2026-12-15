package com.snagly.browser

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject

class SnaglyJsBridge(
    private val context: Context,
    private val webViewProvider: () -> WebView?,
    private val onBulkStateCallback: (Boolean) -> Unit
) {
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun getConfigJson(): String {
        return JSONObject().apply {
            put("defaultBulkQuality", "1080")
            put("fallbackOrder", "lower-first")
            put("removeHlsAds", true)
            put("deepHeadlessFallback", true)
        }.toString()
    }

    @JavascriptInterface
    fun getObservedStreams(pageUrl: String): String {
        return StreamRegistry.getStreamsJson(pageUrl)
    }

    @JavascriptInterface
    fun onStreamObserved(pageUrl: String, itemJson: String) {
        try {
            val obj = JSONObject(itemJson)
            val url = obj.optString("url")
            if (url.isBlank()) return
            val c = StreamRegistry.classifyUrl(url) ?: return
            val existing = StreamRegistry.headersFor(url)
            StreamRegistry.addStream(
                pageUrl,
                ObservedStream(
                    url = url,
                    kind = obj.optString("kind").ifBlank { c.first },
                    ext = obj.optString("ext").ifBlank { c.second },
                    size = obj.optLong("size", 0L),
                    referer = existing?.first.orEmpty().ifBlank { pageUrl },
                    origin = existing?.second.orEmpty(),
                    docUrl = existing?.first.orEmpty().ifBlank { pageUrl },
                    hintLabel = obj.optString("hintLabel"),
                    dur = obj.optDouble("dur", 0.0),
                    fromDom = true
                )
            )
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun nativeFetch(
        reqId: String,
        url: String,
        method: String,
        headersJson: String,
        rangeHeader: String,
        binary: Boolean
    ) {
        ioScope.launch {
            val result = JSONObject()
            try {
                val customHeaders = LinkedHashMap<String, String>()
                if (headersJson.isNotBlank() && headersJson != "null") {
                    val hdrs = JSONObject(headersJson)
                    val keys = hdrs.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = hdrs.optString(k)
                        if (v.isNotBlank()) customHeaders[k] = v
                    }
                }
                val res = SnaglyApp.executeWithBrowserRetry(
                    url = url,
                    method = method,
                    customHeaders = customHeaders,
                    rangeHeader = rangeHeader
                )
                res.response.use { resp ->
                    result.put("ok", resp.isSuccessful)
                    result.put("status", resp.code)
                    result.put("finalUrl", resp.request.url.toString())
                    val outHeaders = JSONObject()
                    for (name in resp.headers.names()) {
                        outHeaders.put(name.lowercase(), resp.header(name).orEmpty())
                    }
                    result.put("headers", outHeaders)
                    if (!method.equals("HEAD", ignoreCase = true)) {
                        val bytes = resp.body?.bytes() ?: ByteArray(0)
                        val maxCap = if (binary) minOf(bytes.size, 1024 * 1024) else minOf(bytes.size, 3 * 1024 * 1024)
                        val sliced = if (bytes.size > maxCap) bytes.copyOf(maxCap) else bytes
                        if (binary) {
                            result.put("base64", Base64.encodeToString(sliced, Base64.NO_WRAP))
                        } else {
                            result.put("text", String(sliced, Charsets.UTF_8))
                        }
                    }
                }
            } catch (t: Throwable) {
                result.put("ok", false)
                result.put("status", 0)
                result.put("error", t.message ?: "Network error")
            }

            val jsonArg = JSONObject.quote(result.toString())
            val idArg = JSONObject.quote(reqId)
            mainHandler.post {
                webViewProvider()?.evaluateJavascript(
                    "window.__snaglyNativeFetchDone && window.__snaglyNativeFetchDone($idArg, $jsonArg);",
                    null
                )
            }
        }
    }

    @JavascriptInterface
    fun resolveCardLinkHeadless(reqId: String, targetUrl: String) {
        HeadlessSniffer.probeUrl(context, targetUrl) { payload ->
            val jsonArg = JSONObject.quote(payload.toString())
            val idArg = JSONObject.quote(reqId)
            mainHandler.post {
                webViewProvider()?.evaluateJavascript(
                    "window.__snaglyHeadlessDone && window.__snaglyHeadlessDone($idArg, $jsonArg);",
                    null
                )
            }
        }
    }

    @JavascriptInterface
    fun onBulkStateChanged(enabled: Boolean) {
        mainHandler.post { onBulkStateCallback(enabled) }
    }

    @JavascriptInterface
    fun startSingleDownload(payloadJson: String): String {
        return try {
            val obj = JSONObject(payloadJson)
            val id = DownloadManagerRepo.enqueueResolved(context, obj)
            JSONObject().apply {
                put("ok", true)
                put("id", id)
            }.toString()
        } catch (t: Throwable) {
            JSONObject().apply {
                put("ok", false)
                put("error", t.message ?: "Failed to queue download")
            }.toString()
        }
    }

    @JavascriptInterface
    fun startBulkDownload(payloadJson: String): String {
        return try {
            val obj = JSONObject(payloadJson)
            val items = obj.optJSONArray("items") ?: JSONArray()
            val quality = obj.optString("quality", "1080")
            val fallbackOrder = obj.optString("fallbackOrder", "lower-first")
            var added = 0
            for (i in 0 until items.length()) {
                val it = items.optJSONObject(i) ?: continue
                DownloadManagerRepo.enqueueBulkPage(
                    context = context,
                    pageUrl = it.optString("url"),
                    title = it.optString("title"),
                    targetQuality = quality,
                    fallbackOrder = fallbackOrder
                )
                added++
            }
            JSONObject().apply {
                put("ok", true)
                put("added", added)
            }.toString()
        } catch (t: Throwable) {
            JSONObject().apply {
                put("ok", false)
                put("error", t.message ?: "Bulk queue failed")
            }.toString()
        }
    }
}
