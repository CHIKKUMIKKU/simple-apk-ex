package com.snagly.browser

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.ConcurrentHashMap

data class ObservedStream(
    val url: String,
    val kind: String,
    val ext: String,
    val size: Long = 0L,
    val referer: String = "",
    val origin: String = "",
    val docUrl: String = "",
    val hintLabel: String = "",
    val dur: Double = 0.0,
    val fromDom: Boolean = false,
    val timestamp: Long = System.currentTimeMillis()
)

object StreamRegistry {
    private val byPage = ConcurrentHashMap<String, MutableList<ObservedStream>>()
    private val headerMap = ConcurrentHashMap<String, Pair<String, String>>()
    private val pathMap = ConcurrentHashMap<String, Pair<String, String>>()
    private val hostMap = ConcurrentHashMap<String, Pair<String, String>>()
    private val rootHostMap = ConcurrentHashMap<String, Pair<String, String>>()

    fun normalizePageKey(pageUrl: String): String {
        return pageUrl.substringBefore('#').trim()
    }

    private fun rootHostOf(host: String): String {
        val parts = host.lowercase().trim('.').split('.').filter { it.isNotBlank() }
        return if (parts.size >= 2) parts.takeLast(2).joinToString(".") else host.lowercase()
    }

    private fun pathKeyOf(url: String): String {
        return try {
            val u = URI(url)
            val sch = u.scheme.orEmpty().lowercase()
            val h = u.host.orEmpty().lowercase()
            val p = u.path.orEmpty()
            if (sch.isNotBlank() && h.isNotBlank()) "$sch://$h$p" else ""
        } catch (_: Throwable) {
            ""
        }
    }

    fun clearPage(pageUrl: String) {
        if (pageUrl.isBlank()) return
        byPage.remove(normalizePageKey(pageUrl))
    }

    fun recordHeaders(streamUrl: String, referer: String, origin: String, onlyIfAbsent: Boolean = false) {
        if (streamUrl.isBlank()) return
        if (referer.isBlank() && origin.isBlank()) return
        val existing = headerMap[streamUrl]
        if (onlyIfAbsent && existing != null && existing.first.isNotBlank()) return

        val mergedOrigin = origin.ifBlank { existing?.second.orEmpty() }
        val mergedRef = referer.ifBlank { existing?.first.orEmpty() }
        val pair = mergedRef to mergedOrigin
        headerMap[streamUrl] = pair

        val pKey = pathKeyOf(streamUrl)
        if (pKey.isNotBlank() && (!onlyIfAbsent || !pathMap.containsKey(pKey))) {
            pathMap[pKey] = pair
        }
        val host = SnaglyApp.hostOf(streamUrl)
        if (host.isNotBlank()) {
            if (!onlyIfAbsent || !hostMap.containsKey(host)) {
                hostMap[host] = pair
            }
            val root = rootHostOf(host)
            if (root.isNotBlank() && (!onlyIfAbsent || !rootHostMap.containsKey(root))) {
                rootHostMap[root] = pair
            }
        }
    }

    fun headersFor(streamUrl: String): Pair<String, String>? {
        headerMap[streamUrl]?.let { return it }
        val pKey = pathKeyOf(streamUrl)
        if (pKey.isNotBlank()) pathMap[pKey]?.let { return it }
        val host = SnaglyApp.hostOf(streamUrl)
        if (host.isNotBlank()) {
            hostMap[host]?.let { return it }
            val root = rootHostOf(host)
            if (root.isNotBlank()) rootHostMap[root]?.let { return it }
        }
        return null
    }

    fun addStream(pageUrl: String, stream: ObservedStream) {
        val key = normalizePageKey(pageUrl)
        if (key.isBlank() || stream.url.isBlank()) return
        if (stream.referer.isNotBlank() || stream.origin.isNotBlank()) {
            recordHeaders(stream.url, stream.referer, stream.origin, onlyIfAbsent = stream.fromDom)
        }
        val list = byPage.getOrPut(key) { mutableListOf() }
        synchronized(list) {
            val idx = list.indexOfFirst { it.url == stream.url }
            if (idx >= 0) {
                val old = list[idx]
                list[idx] = old.copy(
                    size = maxOf(old.size, stream.size),
                    referer = if (stream.fromDom && old.referer.isNotBlank()) old.referer else stream.referer.ifBlank { old.referer },
                    origin = if (stream.fromDom && old.origin.isNotBlank()) old.origin else stream.origin.ifBlank { old.origin },
                    docUrl = stream.docUrl.ifBlank { old.docUrl },
                    hintLabel = stream.hintLabel.ifBlank { old.hintLabel },
                    dur = if (stream.dur > 0) stream.dur else old.dur,
                    fromDom = old.fromDom || stream.fromDom
                )
            } else {
                list.add(stream)
                if (list.size > 60) list.removeAt(0)
            }
        }
    }

    fun getStreamsJson(pageUrl: String): String {
        val key = normalizePageKey(pageUrl)
        val arr = JSONArray()
        val list = byPage[key] ?: return arr.toString()
        val snapshot = synchronized(list) { list.toList() }
        for (item in snapshot) {
            val obj = JSONObject().apply {
                put("url", item.url)
                put("kind", item.kind)
                put("ext", item.ext)
                put("size", item.size)
                put("docUrl", item.docUrl)
                put("hintLabel", item.hintLabel)
                put("dur", item.dur)
                put("fromDom", item.fromDom)
                put("t", item.timestamp)
                val reqHeaders = JSONObject()
                if (item.referer.isNotBlank()) reqHeaders.put("referer", item.referer)
                if (item.origin.isNotBlank()) reqHeaders.put("origin", item.origin)
                put("reqHeaders", reqHeaders)
            }
            arr.put(obj)
        }
        return arr.toString()
    }

    fun classifyUrl(rawUrl: String, mimeType: String? = null): Pair<String, String>? {
        val cleanMime = mimeType.orEmpty().lowercase().substringBefore(';').trim()
        val path = try {
            URI(rawUrl).path.orEmpty().lowercase()
        } catch (_: Throwable) {
            rawUrl.substringBefore('?').substringBefore('#').lowercase()
        }
        if (path.endsWith(".ts") || path.endsWith(".m4s") || path.endsWith(".cmfv") || path.endsWith(".cmfa")) {
            return null
        }
        if (path.endsWith(".m3u8") || cleanMime.contains("mpegurl") || cleanMime.contains("m3u8")) {
            return "hls" to "mp4"
        }
        if (path.endsWith(".mpd") || cleanMime.contains("dash+xml")) {
            return "dash" to "mp4"
        }
        val extMatch = Regex("\\.(mp4|m4v|webm|mov|mkv)$", RegexOption.IGNORE_CASE).find(path)
        if (extMatch != null || cleanMime.startsWith("video/")) {
            val ext = extMatch?.groupValues?.get(1)?.lowercase()
                ?: when {
                    cleanMime.contains("webm") -> "webm"
                    cleanMime.contains("quicktime") -> "mov"
                    cleanMime.contains("matroska") -> "mkv"
                    else -> "mp4"
                }
            return "file" to ext
        }
        return null
    }
}
