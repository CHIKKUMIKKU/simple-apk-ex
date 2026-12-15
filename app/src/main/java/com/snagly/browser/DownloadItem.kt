package com.snagly.browser

enum class DownloadStatus {
    QUEUED,
    RESOLVING,
    DOWNLOADING,
    MUXING,
    DONE,
    ERROR,
    CANCELLED
}

data class DownloadItem(
    val id: String,
    val title: String,
    val pageUrl: String,
    val streamUrl: String,
    val audioUrl: String = "",
    val kind: String = "mp4",
    val ext: String = "mp4",
    val label: String = "Video",
    val referer: String = "",
    val origin: String = "",
    val dashSegsJson: String = "",
    val dashAudioSegsJson: String = "",
    val targetQuality: String = "1080",
    val fallbackOrder: String = "lower-first",
    val isBulkResolve: Boolean = false,
    val status: DownloadStatus = DownloadStatus.QUEUED,
    val stage: String = "Queued",
    val progress: Int = 0,
    val bytesDownloaded: Long = 0L,
    val totalBytes: Long = 0L,
    val contentUriString: String = "",
    val error: String = ""
)
