package com.snagly.browser

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

object DownloadManagerRepo {

    private val _items = MutableStateFlow<List<DownloadItem>>(emptyList())
    val items: StateFlow<List<DownloadItem>> = _items.asStateFlow()

    private val cancelledIds = ConcurrentHashMap.newKeySet<String>()

    fun isCancelled(id: String): Boolean = cancelledIds.contains(id)

    fun enqueueResolved(context: Context, payload: JSONObject): String {
        val id = "dl_" + UUID.randomUUID().toString().take(8)
        val reqHeaders = payload.optJSONObject("reqHeaders")
        val docUrl = payload.optString("docUrl").ifBlank { payload.optString("pageUrl") }
        val streamUrl = payload.optString("finalUrl").ifBlank { payload.optString("url") }
        val savedHdrs = StreamRegistry.headersFor(streamUrl)

        val referer = reqHeaders?.optString("referer").orEmpty()
            .ifBlank { savedHdrs?.first.orEmpty() }
            .ifBlank { docUrl }
        val origin = reqHeaders?.optString("origin").orEmpty()
            .ifBlank { savedHdrs?.second.orEmpty() }

        val item = DownloadItem(
            id = id,
            title = sanitizeFileName(payload.optString("title").ifBlank { "Snagly_Video" }),
            pageUrl = payload.optString("pageUrl").ifBlank { docUrl },
            streamUrl = streamUrl,
            audioUrl = payload.optString("audioUrl"),
            kind = payload.optString("kind", "mp4"),
            ext = payload.optString("ext", "mp4").lowercase().ifBlank { "mp4" },
            label = payload.optString("label").ifBlank { "Video" },
            referer = referer,
            origin = origin,
            dashSegsJson = payload.optJSONArray("dashSegs")?.toString().orEmpty(),
            dashAudioSegsJson = payload.optJSONArray("dashAudioSegs")?.toString().orEmpty(),
            totalBytes = payload.optLong("size", 0L),
            isBulkResolve = false
        )
        addOrUpdate(item)
        startService(context, id)
        return id
    }

    fun enqueueBulkPage(
        context: Context,
        pageUrl: String,
        title: String,
        targetQuality: String,
        fallbackOrder: String
    ): String {
        val id = "bulk_" + UUID.randomUUID().toString().take(8)
        val cleanTitle = sanitizeFileName(title.ifBlank { "Video" })
        val item = DownloadItem(
            id = id,
            title = cleanTitle,
            pageUrl = pageUrl,
            streamUrl = "",
            kind = "hls",
            ext = "mp4",
            label = if (targetQuality == "best") "Best" else "${targetQuality}p",
            referer = pageUrl,
            targetQuality = targetQuality,
            fallbackOrder = fallbackOrder,
            isBulkResolve = true,
            stage = "Waiting…"
        )
        addOrUpdate(item)
        startService(context, id)
        return id
    }

    fun getItem(id: String): DownloadItem? = _items.value.firstOrNull { it.id == id }

    fun update(id: String, transform: (DownloadItem) -> DownloadItem) {
        synchronized(_items) {
            _items.value = _items.value.map { if (it.id == id) transform(it) else it }
        }
    }

    fun cancel(id: String) {
        cancelledIds.add(id)
        update(id) {
            it.copy(status = DownloadStatus.CANCELLED, stage = "Cancelled")
        }
    }

    fun clearFinished() {
        synchronized(_items) {
            _items.value = _items.value.filter {
                it.status == DownloadStatus.QUEUED ||
                    it.status == DownloadStatus.RESOLVING ||
                    it.status == DownloadStatus.DOWNLOADING ||
                    it.status == DownloadStatus.MUXING
            }
        }
    }

    private fun addOrUpdate(item: DownloadItem) {
        synchronized(_items) {
            _items.value = listOf(item) + _items.value
        }
    }

    private fun startService(context: Context, jobId: String) {
        val intent = Intent(context, VideoDownloadService::class.java).apply {
            action = VideoDownloadService.ACTION_ENQUEUE
            putExtra(VideoDownloadService.EXTRA_JOB_ID, jobId)
        }
        ContextCompat.startForegroundService(context, intent)
    }

    fun sanitizeFileName(raw: String): String {
        return raw.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]+"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .take(96)
            .ifBlank { "Snagly_Video" }
    }
}
