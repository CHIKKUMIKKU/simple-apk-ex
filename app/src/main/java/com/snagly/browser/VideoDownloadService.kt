package com.snagly.browser

import android.app.Notification
import android.app.NotificationManager
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.core.app.NotificationCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class VideoDownloadService : LifecycleService() {

    companion object {
        const val ACTION_ENQUEUE = "com.snagly.browser.action.ENQUEUE"
        const val EXTRA_JOB_ID = "job_id"
        private const val NOTIF_ID = 4102
    }

    private val queueSemaphore = Semaphore(2)

    override fun onBind(intent: Intent): IBinder? {
        return super.onBind(intent)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        startForeground(NOTIF_ID, buildNotification("Snagly Browser", "Preparing video download…", 0, true))
        val jobId = intent?.getStringExtra(EXTRA_JOB_ID).orEmpty()
        if (jobId.isNotBlank()) {
            lifecycleScope.launch {
                queueSemaphore.withPermit {
                    processJob(jobId)
                }
                val anyRunning = DownloadManagerRepo.items.value.any {
                    it.status == DownloadStatus.QUEUED ||
                        it.status == DownloadStatus.RESOLVING ||
                        it.status == DownloadStatus.DOWNLOADING ||
                        it.status == DownloadStatus.MUXING
                }
                if (!anyRunning) {
                    stopForeground(STOP_FOREGROUND_DETACH)
                    stopSelf()
                }
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun processJob(jobId: String) {
        var item = DownloadManagerRepo.getItem(jobId) ?: return
        if (DownloadManagerRepo.isCancelled(jobId)) return

        try {
            val wasBulk = item.isBulkResolve
            if (item.isBulkResolve) {
                DownloadManagerRepo.update(jobId) {
                    it.copy(status = DownloadStatus.RESOLVING, stage = "Getting resolutions, please wait…")
                }
                updateNotification(item.title, "Resolving video stream…", 0, true)
                val (resolved, resolveErr) = resolveBulkItemViaWebView(item, forceFresh = false)
                if (resolved == null) {
                    throw IllegalStateException(resolveErr?.takeIf { it.isNotBlank() } ?: "No downloadable video found on page")
                }

                if (DownloadManagerRepo.isCancelled(jobId)) return
                val reqHdrs = resolved.optJSONObject("reqHeaders")
                val chosenUrl = resolved.optString("url")
                val resolvedTitle = resolved.optString("title")
                val qLabel = resolved.optString("label").ifBlank { item.label }
                DownloadManagerRepo.update(jobId) {
                    it.copy(
                        title = if (resolvedTitle.isNotBlank()) DownloadManagerRepo.sanitizeFileName(resolvedTitle) else it.title,
                        streamUrl = chosenUrl,
                        audioUrl = resolved.optString("audioUrl"),
                        kind = resolved.optString("kind", "mp4"),
                        ext = resolved.optString("ext", "mp4"),
                        label = qLabel,
                        referer = reqHdrs?.optString("referer").orEmpty().ifBlank { it.pageUrl },
                        origin = reqHdrs?.optString("origin").orEmpty(),
                        dashSegsJson = resolved.optJSONArray("dashSegs")?.toString().orEmpty(),
                        dashAudioSegsJson = resolved.optJSONArray("dashAudioSegs")?.toString().orEmpty()
                    )
                }
                item = DownloadManagerRepo.getItem(jobId) ?: return
            }

            if (DownloadManagerRepo.isCancelled(jobId)) return
            val workDir = File(cacheDir, "dl_$jobId").apply { mkdirs() }
            try {
                var finalFile: File? = null
                var finalExt = item.ext.ifBlank { "mp4" }

                for (attempt in 0..1) {
                    try {
                        when (item.kind) {
                            "hls" -> {
                                finalFile = downloadHls(item, workDir)
                                finalExt = "mp4"
                            }
                            "dash" -> {
                                finalFile = downloadDash(item, workDir)
                                finalExt = "mp4"
                            }
                            else -> {
                                finalFile = if (item.audioUrl.isNotBlank()) {
                                    val vFile = File(workDir, "video.$finalExt")
                                    val aFile = File(workDir, "audio.m4a")
                                    downloadDirectFile(jobId, item.title, item.streamUrl, item.referer, item.origin, vFile, 0, 50)
                                    downloadDirectFile(jobId, item.title, item.audioUrl, item.referer, item.origin, aFile, 50, 90)
                                    DownloadManagerRepo.update(jobId) { it.copy(status = DownloadStatus.MUXING, stage = "Merging audio & video…", progress = 94) }
                                    val merged = File(workDir, "merged.mp4")
                                    if (TsToMp4Muxer.muxAudioAndVideo(vFile.absolutePath, aFile.absolutePath, merged.absolutePath)) {
                                        finalExt = "mp4"
                                        merged
                                    } else {
                                        vFile
                                    }
                                } else {
                                    val outFile = File(workDir, "direct.$finalExt")
                                    downloadDirectFile(jobId, item.title, item.streamUrl, item.referer, item.origin, outFile, 0, 99)
                                    outFile
                                }
                            }
                        }
                        break
                    } catch (dlErr: Throwable) {
                        val msg = dlErr.message.orEmpty()
                        val isAuthOrExpired = msg.contains("HTTP 401") ||
                            msg.contains("HTTP 403") ||
                            msg.contains("HTTP 404") ||
                            msg.contains("HTTP 410")
                        if (attempt == 0 && !wasBulk && isAuthOrExpired &&
                            !DownloadManagerRepo.isCancelled(jobId) && item.pageUrl.startsWith("http")
                        ) {
                            workDir.listFiles()?.forEach { it.deleteRecursively() }
                            DownloadManagerRepo.update(jobId) {
                                it.copy(status = DownloadStatus.RESOLVING, stage = "Refreshing video link…", progress = 0)
                            }
                            val targetQ = Regex("(\\d{3,4})p", RegexOption.IGNORE_CASE).find(item.label)?.groupValues?.get(1)
                                ?: item.targetQuality
                            val (fresh, _) = resolveBulkItemViaWebView(
                                item.copy(targetQuality = targetQ),
                                forceFresh = true
                            )
                            val freshUrl = fresh?.optString("url").orEmpty()
                            if (fresh != null && freshUrl.isNotBlank()) {
                                val reqHdrs = fresh.optJSONObject("reqHeaders")
                                DownloadManagerRepo.update(jobId) {
                                    it.copy(
                                        streamUrl = freshUrl,
                                        audioUrl = fresh.optString("audioUrl"),
                                        kind = fresh.optString("kind", it.kind),
                                        ext = fresh.optString("ext", it.ext),
                                        referer = reqHdrs?.optString("referer").orEmpty().ifBlank { it.pageUrl },
                                        origin = reqHdrs?.optString("origin").orEmpty(),
                                        dashSegsJson = fresh.optJSONArray("dashSegs")?.toString().orEmpty(),
                                        dashAudioSegsJson = fresh.optJSONArray("dashAudioSegs")?.toString().orEmpty()
                                    )
                                }
                                item = DownloadManagerRepo.getItem(jobId) ?: return
                                finalExt = item.ext.ifBlank { "mp4" }
                                continue
                            }
                        }
                        throw dlErr
                    }
                }

                val outReady = finalFile ?: throw IllegalStateException("Download produced no output")
                if (DownloadManagerRepo.isCancelled(jobId)) return
                DownloadManagerRepo.update(jobId) { it.copy(stage = "Saving to Downloads/Snagly…", progress = 99) }
                val savedUri = saveFileToDownloads(outReady, item.title, finalExt)
                val finalBytes = outReady.length()
                DownloadManagerRepo.update(jobId) {
                    it.copy(
                        status = DownloadStatus.DONE,
                        stage = "Saved in Downloads/Snagly",
                        progress = 100,
                        bytesDownloaded = finalBytes,
                        totalBytes = finalBytes,
                        contentUriString = savedUri?.toString().orEmpty()
                    )
                }
                updateNotification(item.title, "Saved in Downloads/Snagly", 100, false)
            } finally {
                workDir.deleteRecursively()
            }
        } catch (t: Throwable) {
            if (!DownloadManagerRepo.isCancelled(jobId)) {
                val msg = t.message ?: "Download failed"
                DownloadManagerRepo.update(jobId) {
                    it.copy(status = DownloadStatus.ERROR, stage = msg, error = msg)
                }
                updateNotification(item.title, "Failed: $msg", 0, false)
            }
        }
    }

    private suspend fun resolveBulkItemViaWebView(
        item: DownloadItem,
        forceFresh: Boolean = false
    ): Pair<JSONObject?, String?> {
        val deferred = CompletableDeferred<Pair<JSONObject?, String?>>()
        val bridge = SnaglyJsBridge(applicationContext, { null }, {})
        var webViewRef: WebView? = null
        withContext(Dispatchers.Main) {
            val wv = WebView(applicationContext)
            webViewRef = wv
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
            wv.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                userAgentString = SnaglyApp.userAgent
            }
            val resolverBridge = object {
                @android.webkit.JavascriptInterface
                fun nativeFetch(reqId: String, url: String, method: String, hdrs: String, rng: String, bin: Boolean) {
                    lifecycleScope.launch(Dispatchers.IO) {
                        val res = fetchForResolver(url, method, hdrs, rng, bin)
                        val arg = JSONObject.quote(res.toString())
                        val idArg = JSONObject.quote(reqId)
                        withContext(Dispatchers.Main) {
                            wv.evaluateJavascript("window.__snaglyNativeFetchDone && window.__snaglyNativeFetchDone($idArg, $arg);", null)
                        }
                    }
                }

                @android.webkit.JavascriptInterface
                fun resolveCardLinkHeadless(reqId: String, targetUrl: String) {
                    HeadlessSniffer.probeUrl(applicationContext, targetUrl) { payload ->
                        val arg = JSONObject.quote(payload.toString())
                        val idArg = JSONObject.quote(reqId)
                        wv.post {
                            wv.evaluateJavascript("window.__snaglyHeadlessDone && window.__snaglyHeadlessDone($idArg, $arg);", null)
                        }
                    }
                }

                @android.webkit.JavascriptInterface
                fun getConfigJson(): String = bridge.getConfigJson()

                @android.webkit.JavascriptInterface
                fun getObservedStreams(pageUrl: String): String = StreamRegistry.getStreamsJson(pageUrl)

                @android.webkit.JavascriptInterface
                fun onBulkResolved(jsonStr: String) {
                    try {
                        val o = JSONObject(jsonStr)
                        if (o.optBoolean("ok")) {
                            deferred.complete(o.optJSONObject("result") to null)
                        } else {
                            deferred.complete(null to o.optString("error").ifBlank { "No downloadable video found on page" })
                        }
                    } catch (e: Throwable) {
                        deferred.complete(null to (e.message ?: "Resolver parse error"))
                    }
                }
            }
            wv.addJavascriptInterface(resolverBridge, "SnaglyBridge")
            val scripts = listOf(
                "snagly/detect.js",
                "snagly/socialfix.js",
                "snagly/kvs.js",
                "snagly/vimeofix.js",
                "snagly/hls.js",
                "snagly/dash.js",
                "snagly/pphls.js",
                "snagly/snagly_android_core.js"
            ).joinToString("\n;\n") {
                try { assets.open(it).bufferedReader().use { r -> r.readText() } } catch (_: Throwable) { "" }
            }
            val reqJson = JSONObject().apply {
                put("pageUrl", item.pageUrl)
                put("quality", item.targetQuality)
                put("fallbackOrder", item.fallbackOrder)
                put("removeAds", true)
                put("deepFallback", true)
                put("forceFresh", forceFresh)
            }.toString()
            var started = false
            wv.webViewClient = object : android.webkit.WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    if (started) return
                    started = true
                    wv.evaluateJavascript(scripts, null)
                    wv.evaluateJavascript(
                        """
                        (function(){
                          try {
                            var _req = JSON.parse(${JSONObject.quote(reqJson)});
                            SnaglyCore.resolveBulkItem(_req).then(function(res){
                              SnaglyBridge.onBulkResolved(JSON.stringify({ ok: !!res, result: res, error: res ? '' : 'No downloadable video stream detected on page' }));
                            }).catch(function(err){
                              SnaglyBridge.onBulkResolved(JSON.stringify({ ok: false, error: String(err && err.message || err) }));
                            });
                          } catch (e) {
                            SnaglyBridge.onBulkResolved(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
                          }
                        })();
                        """.trimIndent(),
                        null
                    )
                }
            }
            wv.loadDataWithBaseURL("https://snagly.local/", "<html><body></body></html>", "text/html", "utf-8", null)
        }
        val awaited = withTimeoutOrNull(30000L) { deferred.await() }
        withContext(Dispatchers.Main) {
            try {
                webViewRef?.stopLoading()
                webViewRef?.destroy()
            } catch (_: Throwable) {
            }
        }
        return awaited ?: (null to "Stream resolution timed out")
    }

    private fun fetchForResolver(
        url: String,
        method: String,
        headersJson: String,
        rangeHeader: String,
        binary: Boolean
    ): JSONObject {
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
                        result.put("base64", android.util.Base64.encodeToString(sliced, android.util.Base64.NO_WRAP))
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
        return result
    }

    private suspend fun downloadDirectFile(
        jobId: String,
        title: String,
        url: String,
        referer: String,
        origin: String,
        dest: File,
        minPct: Int,
        maxPct: Int
    ) = withContext(Dispatchers.IO) {
        DownloadManagerRepo.update(jobId) {
            it.copy(status = DownloadStatus.DOWNLOADING, stage = "Downloading…")
        }
        val res = SnaglyApp.executeWithBrowserRetry(
            url = url,
            method = "GET",
            referer = referer,
            origin = origin
        )
        res.response.use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            val total = resp.body?.contentLength()?.takeIf { it > 0 } ?: 0L
            val bodyStream = resp.body?.byteStream() ?: throw IllegalStateException("Empty body")
            FileOutputStream(dest).use { out ->
                val buf = ByteArray(32 * 1024)
                var readTotal = 0L
                var lastUi = 0L
                while (true) {
                    if (DownloadManagerRepo.isCancelled(jobId)) throw IllegalStateException("Cancelled")
                    val n = bodyStream.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    readTotal += n
                    val now = System.currentTimeMillis()
                    if (now - lastUi > 350L) {
                        lastUi = now
                        val pct = if (total > 0) {
                            minPct + ((readTotal * (maxPct - minPct)) / total).toInt()
                        } else {
                            minOf(maxPct, minPct + 15)
                        }
                        DownloadManagerRepo.update(jobId) {
                            it.copy(
                                progress = pct,
                                bytesDownloaded = readTotal,
                                totalBytes = total,
                                stage = "Downloading… $pct%"
                            )
                        }
                        updateNotification(title, "Downloading… $pct%", pct, total <= 0L)
                    }
                }
            }
        }
    }

    private data class HlsSegment(
        val url: String,
        val keyUri: String?,
        val keyIv: String?,
        val mapUrl: String?
    )

    private suspend fun downloadHls(item: DownloadItem, workDir: File): File = withContext(Dispatchers.IO) {
        DownloadManagerRepo.update(item.id) {
            it.copy(status = DownloadStatus.DOWNLOADING, stage = "Loading HLS playlist…")
        }
        var mediaUrl = item.streamUrl
        var playlistText = fetchText(mediaUrl, item.referer, item.origin)
        var pickedAudioUrl = item.audioUrl

        if (playlistText.contains("#EXT-X-STREAM-INF")) {
            val lines = playlistText.lines().map { it.trim() }
            val variants = mutableListOf<Pair<Int, String>>()
            val wantH = item.targetQuality.toIntOrNull() ?: 1080
            for (i in lines.indices) {
                if (lines[i].startsWith("#EXT-X-STREAM-INF:")) {
                    val resMatch = Regex("RESOLUTION=\\d+x(\\d+)").find(lines[i])
                    val h = resMatch?.groupValues?.get(1)?.toIntOrNull() ?: 0
                    var next = i + 1
                    while (next < lines.size && (lines[next].isEmpty() || lines[next].startsWith("#"))) next++
                    if (next < lines.size) {
                        variants.add(h to resolveRelUrl(mediaUrl, lines[next]))
                    }
                } else if (pickedAudioUrl.isBlank() && lines[i].startsWith("#EXT-X-MEDIA:") && lines[i].contains("TYPE=AUDIO")) {
                    val uriMatch = Regex("URI=\"([^\"]+)\"").find(lines[i])
                    if (uriMatch != null) pickedAudioUrl = resolveRelUrl(mediaUrl, uriMatch.groupValues[1])
                }
            }
            if (variants.isNotEmpty()) {
                val exact = variants.firstOrNull { it.first == wantH }
                val chosen = exact
                    ?: if (item.targetQuality == "best") variants.maxByOrNull { it.first }
                    else variants.filter { it.first <= wantH }.maxByOrNull { it.first } ?: variants.minByOrNull { it.first }
                if (chosen != null) {
                    mediaUrl = chosen.second
                    playlistText = fetchText(mediaUrl, item.referer, item.origin)
                }
            }
        }

        val segments = parseHlsSegments(playlistText, mediaUrl)
        if (segments.isEmpty()) throw IllegalStateException("No HLS segments found")

        val videoTrackFile = File(workDir, "video_stream.bin")
        val isFmp4 = segments.any { it.mapUrl != null }
        downloadHlsSegmentsToFile(item.id, item.title, segments, item.referer, item.origin, videoTrackFile, 0, if (pickedAudioUrl.isNotBlank()) 70 else 90)

        var audioTrackFile: File? = null
        if (pickedAudioUrl.isNotBlank()) {
            val audioPlaylist = fetchText(pickedAudioUrl, item.referer, item.origin)
            val audioSegs = parseHlsSegments(audioPlaylist, pickedAudioUrl)
            if (audioSegs.isNotEmpty()) {
                audioTrackFile = File(workDir, "audio_stream.bin")
                downloadHlsSegmentsToFile(item.id, item.title, audioSegs, item.referer, item.origin, audioTrackFile, 70, 90)
            }
        }

        DownloadManagerRepo.update(item.id) {
            it.copy(status = DownloadStatus.MUXING, stage = "Muxing MP4…", progress = 93)
        }
        updateNotification(item.title, "Muxing MP4…", 93, false)

        val mp4Out = File(workDir, "output.mp4")
        if (audioTrackFile != null && !isFmp4) {
            val vMp4 = File(workDir, "v_tmp.mp4")
            val aMp4 = File(workDir, "a_tmp.mp4")
            val vOk = TsToMp4Muxer.remuxToMp4(videoTrackFile.absolutePath, vMp4.absolutePath)
            val aOk = TsToMp4Muxer.remuxToMp4(audioTrackFile.absolutePath, aMp4.absolutePath)
            if (vOk && aOk && TsToMp4Muxer.muxAudioAndVideo(vMp4.absolutePath, aMp4.absolutePath, mp4Out.absolutePath)) {
                return@withContext mp4Out
            }
        }
        if (audioTrackFile != null && isFmp4) {
            if (TsToMp4Muxer.muxAudioAndVideo(videoTrackFile.absolutePath, audioTrackFile.absolutePath, mp4Out.absolutePath)) {
                return@withContext mp4Out
            }
        }
        if (!isFmp4) {
            if (TsToMp4Muxer.remuxToMp4(videoTrackFile.absolutePath, mp4Out.absolutePath)) {
                return@withContext mp4Out
            }
        }
        videoTrackFile
    }

    private suspend fun downloadDash(item: DownloadItem, workDir: File): File = withContext(Dispatchers.IO) {
        val vArr = JSONArray(item.dashSegsJson.ifBlank { "[]" })
        if (vArr.length() == 0) throw IllegalStateException("No DASH segments available")
        val vSegs = mutableListOf<HlsSegment>()
        var lastMap: String? = null
        for (i in 0 until vArr.length()) {
            val s = vArr.getJSONObject(i)
            val mapUrl = s.optJSONObject("map")?.optString("url")
            vSegs.add(HlsSegment(s.getString("url"), null, null, if (mapUrl != lastMap) { lastMap = mapUrl; mapUrl } else null))
        }
        val videoFile = File(workDir, "dash_v.mp4")
        val hasAudio = item.dashAudioSegsJson.isNotBlank() && item.dashAudioSegsJson != "[]"
        downloadHlsSegmentsToFile(item.id, item.title, vSegs, item.referer, item.origin, videoFile, 0, if (hasAudio) 65 else 90)

        if (hasAudio) {
            val aArr = JSONArray(item.dashAudioSegsJson)
            val aSegs = mutableListOf<HlsSegment>()
            var lastAMap: String? = null
            for (i in 0 until aArr.length()) {
                val s = aArr.getJSONObject(i)
                val mapUrl = s.optJSONObject("map")?.optString("url")
                aSegs.add(HlsSegment(s.getString("url"), null, null, if (mapUrl != lastAMap) { lastAMap = mapUrl; mapUrl } else null))
            }
            val audioFile = File(workDir, "dash_a.mp4")
            downloadHlsSegmentsToFile(item.id, item.title, aSegs, item.referer, item.origin, audioFile, 65, 90)

            DownloadManagerRepo.update(item.id) {
                it.copy(status = DownloadStatus.MUXING, stage = "Merging DASH video + audio…", progress = 94)
            }
            val merged = File(workDir, "dash_merged.mp4")
            if (TsToMp4Muxer.muxAudioAndVideo(videoFile.absolutePath, audioFile.absolutePath, merged.absolutePath)) {
                return@withContext merged
            }
        }
        videoFile
    }

    private fun parseHlsSegments(playlist: String, baseUrl: String): List<HlsSegment> {
        val list = mutableListOf<HlsSegment>()
        var curKeyUri: String? = null
        var curKeyIv: String? = null
        var curMapUrl: String? = null
        var mapPending = false
        var inAdCue = false

        for (rawLine in playlist.lines()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            when {
                line.startsWith("#EXT-X-CUE-OUT") -> inAdCue = true
                line.startsWith("#EXT-X-CUE-IN") -> inAdCue = false
                line.startsWith("#EXT-X-KEY:") -> {
                    val method = Regex("METHOD=([^,\\s]+)").find(line)?.groupValues?.get(1).orEmpty()
                    if (method.equals("NONE", true)) {
                        curKeyUri = null
                        curKeyIv = null
                    } else if (method.equals("AES-128", true)) {
                        val uri = Regex("URI=\"([^\"]+)\"").find(line)?.groupValues?.get(1)
                        curKeyUri = uri?.let { resolveRelUrl(baseUrl, it) }
                        curKeyIv = Regex("IV=0x([0-9a-fA-F]+)").find(line)?.groupValues?.get(1)
                    }
                }
                line.startsWith("#EXT-X-MAP:") -> {
                    val uri = Regex("URI=\"([^\"]+)\"").find(line)?.groupValues?.get(1)
                    val resolved = uri?.let { resolveRelUrl(baseUrl, it) }
                    if (resolved != null && resolved != curMapUrl) {
                        curMapUrl = resolved
                        mapPending = true
                    }
                }
                !line.startsWith("#") -> {
                    if (true && inAdCue) continue
                    val segUrl = resolveRelUrl(baseUrl, line)
                    list.add(HlsSegment(segUrl, curKeyUri, curKeyIv, if (mapPending) { mapPending = false; curMapUrl } else null))
                }
            }
        }
        return list
    }

    private fun downloadHlsSegmentsToFile(
        jobId: String,
        title: String,
        segments: List<HlsSegment>,
        referer: String,
        origin: String,
        outFile: File,
        minPct: Int,
        maxPct: Int
    ) {
        val keyCache = HashMap<String, ByteArray>()
        var totalBytes = 0L
        FileOutputStream(outFile).use { out ->
            for (idx in segments.indices) {
                if (DownloadManagerRepo.isCancelled(jobId)) throw IllegalStateException("Cancelled")
                val seg = segments[idx]
                seg.mapUrl?.let { mapUrl ->
                    val initBytes = fetchBytes(mapUrl, referer, origin)
                    out.write(initBytes)
                    totalBytes += initBytes.size
                }
                var data = fetchBytes(seg.url, referer, origin)
                if (!seg.keyUri.isNullOrBlank()) {
                    val key = keyCache.getOrPut(seg.keyUri) { fetchBytes(seg.keyUri, referer, origin) }
                    data = decryptAes128(data, key, seg.keyIv, idx)
                }
                out.write(data)
                totalBytes += data.size

                val pct = minPct + (((idx + 1) * (maxPct - minPct)) / segments.size)
                DownloadManagerRepo.update(jobId) {
                    it.copy(
                        status = DownloadStatus.DOWNLOADING,
                        progress = pct,
                        bytesDownloaded = totalBytes,
                        stage = "Segment ${idx + 1}/${segments.size} ($pct%)"
                    )
                }
                if (idx % 4 == 0 || idx == segments.lastIndex) {
                    updateNotification(title, "Downloading $pct% (${idx + 1}/${segments.size})", pct, false)
                }
            }
        }
    }

    private fun decryptAes128(data: ByteArray, key: ByteArray, ivHex: String?, seqIndex: Int): ByteArray {
        val iv = ByteArray(16)
        if (!ivHex.isNullOrBlank()) {
            val padded = ivHex.padStart(32, '0').takeLast(32)
            for (i in 0 until 16) {
                iv[i] = padded.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
        } else {
            iv[12] = ((seqIndex ushr 24) and 0xFF).toByte()
            iv[13] = ((seqIndex ushr 16) and 0xFF).toByte()
            iv[14] = ((seqIndex ushr 8) and 0xFF).toByte()
            iv[15] = (seqIndex and 0xFF).toByte()
        }
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        return cipher.doFinal(data)
    }

    private fun fetchText(url: String, referer: String, origin: String): String {
        return String(fetchBytes(url, referer, origin), Charsets.UTF_8)
    }

    private fun fetchBytes(url: String, referer: String, origin: String): ByteArray {
        val res = SnaglyApp.executeWithBrowserRetry(
            url = url,
            method = "GET",
            referer = referer,
            origin = origin
        )
        res.response.use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.bytes() ?: ByteArray(0)
        }
    }

    private fun resolveRelUrl(base: String, rel: String): String {
        return try {
            URI(base).resolve(rel).toString()
        } catch (_: Throwable) {
            rel
        }
    }

    private fun saveFileToDownloads(src: File, baseTitle: String, ext: String): Uri? {
        val cleanExt = ext.replace(Regex("[^a-zA-Z0-9]"), "").lowercase().ifBlank { "mp4" }
        val fileName = "${baseTitle}_${System.currentTimeMillis() % 10000}.$cleanExt"
        val mime = when (cleanExt) {
            "webm" -> "video/webm"
            "mkv" -> "video/x-matroska"
            "mov" -> "video/quicktime"
            else -> "video/mp4"
        }

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Snagly")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            contentResolver.openOutputStream(uri)?.use { out ->
                src.inputStream().use { it.copyTo(out) }
            }
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            contentResolver.update(uri, values, null, null)
            uri
        } else {
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "Snagly"
            ).apply { mkdirs() }
            val dst = File(dir, fileName)
            src.copyTo(dst, overwrite = true)
            Uri.fromFile(dst)
        }
    }

    private fun buildNotification(title: String, status: String, progress: Int, indeterminate: Boolean): Notification {
        return NotificationCompat.Builder(this, SnaglyApp.DOWNLOAD_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_downloads)
            .setContentTitle(title)
            .setContentText(status)
            .setOnlyAlertOnce(true)
            .setProgress(100, progress, indeterminate)
            .build()
    }

    private fun updateNotification(title: String, status: String, progress: Int, indeterminate: Boolean) {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        nm.notify(NOTIF_ID, buildNotification(title, status, progress, indeterminate))
    }
}
