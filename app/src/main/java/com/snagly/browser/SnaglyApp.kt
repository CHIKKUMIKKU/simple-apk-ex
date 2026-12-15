package com.snagly.browser

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.webkit.CookieManager
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class SnaglyApp : Application() {

    data class BrowserHttpResult(
        val response: Response,
        val usedReferer: String,
        val usedOrigin: String
    )

    companion object {
        const val DOWNLOAD_CHANNEL_ID = "snagly_downloads"
        private const val NO_HEADER_MODE = "__NONE__"

        @Volatile
        var userAgent: String =
            "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

        lateinit var instance: SnaglyApp
            private set

        private val hostHeaderMode = ConcurrentHashMap<String, Triple<String, String, Boolean>>()

        val okHttpClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .followRedirects(true)
                .followSslRedirects(true)
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
                .build()
        }

        fun cookieForUrl(url: String, fallbackReferer: String = ""): String {
            return try {
                val cm = CookieManager.getInstance()
                val direct = cm.getCookie(url).orEmpty()
                if (direct.isNotBlank()) direct
                else if (fallbackReferer.isNotBlank()) cm.getCookie(fallbackReferer).orEmpty()
                else ""
            } catch (_: Throwable) {
                ""
            }
        }

        fun hostOf(url: String): String {
            return try {
                URI(url).host.orEmpty().lowercase()
            } catch (_: Throwable) {
                ""
            }
        }

        fun originOf(url: String): String {
            return try {
                val u = URI(url)
                val sch = u.scheme.orEmpty()
                val h = u.host.orEmpty()
                if (sch.isNotBlank() && h.isNotBlank()) {
                    val p = if (u.port > 0 && u.port != 80 && u.port != 443) ":${u.port}" else ""
                    "$sch://$h$p"
                } else ""
            } catch (_: Throwable) {
                ""
            }
        }

        fun executeWithBrowserRetry(
            url: String,
            method: String = "GET",
            referer: String = "",
            origin: String = "",
            customHeaders: Map<String, String> = emptyMap(),
            rangeHeader: String = ""
        ): BrowserHttpResult {
            val saved = StreamRegistry.headersFor(url)
            val customRef = customHeaders.entries.firstOrNull { it.key.equals("referer", true) }?.value.orEmpty()
            val customOrg = customHeaders.entries.firstOrNull { it.key.equals("origin", true) }?.value.orEmpty()

            val effRef = customRef.ifBlank { referer }.ifBlank { saved?.first.orEmpty() }
            val effOrg = customOrg.ifBlank { origin }.ifBlank { saved?.second.orEmpty() }
                .ifBlank { originOf(effRef) }

            val mirroredOrigin = originOf(url)
            val mirroredRef = if (mirroredOrigin.isNotBlank()) "$mirroredOrigin/" else ""

            val candidates = ArrayList<Triple<String, String, Boolean>>(6)
            val host = hostOf(url)
            hostHeaderMode[host]?.let { cached ->
                val resolvedRef = if (cached.first == NO_HEADER_MODE) "" else cached.first.ifBlank { effRef }
                val resolvedOrg = if (cached.second == NO_HEADER_MODE) "" else cached.second
                candidates.add(Triple(resolvedRef, resolvedOrg, cached.third))
            }
            if (effRef.isNotBlank() || effOrg.isNotBlank()) {
                candidates.add(Triple(effRef, effOrg, true))
            }
            if (effRef.isNotBlank()) {
                candidates.add(Triple(effRef, "", true))
            }
            if (mirroredRef.isNotBlank() && mirroredRef != effRef) {
                candidates.add(Triple(mirroredRef, mirroredOrigin, true))
                candidates.add(Triple(mirroredRef, "", false))
            }
            candidates.add(Triple("", "", false))

            val attempts = candidates.distinct()
            var lastResp: Response? = null
            var lastRef = effRef
            var lastOrg = effOrg

            for (idx in attempts.indices) {
                val (tryRef, tryOrg, sendCookie) = attempts[idx]
                val builder = Request.Builder().url(url)
                if (method.equals("HEAD", ignoreCase = true)) builder.head() else builder.get()

                builder.header("User-Agent", userAgent)
                builder.header("Accept", "*/*")
                builder.header("Accept-Language", "en-US,en;q=0.9")

                for ((k, v) in customHeaders) {
                    if (v.isBlank()) continue
                    if (k.equals("referer", true) || k.equals("origin", true) || k.equals("cookie", true)) continue
                    builder.header(k, v)
                }

                if (tryRef.isNotBlank()) builder.header("Referer", tryRef)
                if (tryOrg.isNotBlank()) builder.header("Origin", tryOrg)
                if (sendCookie) {
                    val c = cookieForUrl(url, tryRef)
                    if (c.isNotBlank()) builder.header("Cookie", c)
                }
                if (rangeHeader.isNotBlank()) {
                    builder.header("Range", rangeHeader)
                }

                val resp = okHttpClient.newCall(builder.build()).execute()
                if (resp.isSuccessful) {
                    if (idx > 0 && host.isNotBlank()) {
                        val cacheRef = if (tryRef.isBlank()) NO_HEADER_MODE else tryRef
                        val cacheOrg = if (tryOrg.isBlank()) NO_HEADER_MODE else tryOrg
                        hostHeaderMode[host] = Triple(cacheRef, cacheOrg, sendCookie)
                    }
                    return BrowserHttpResult(resp, tryRef, tryOrg)
                }
                lastResp = resp
                lastRef = tryRef
                lastOrg = tryOrg
                if (resp.code != 401 && resp.code != 403) {
                    return BrowserHttpResult(resp, tryRef, tryOrg)
                }
                if (idx < attempts.lastIndex) {
                    try { resp.close() } catch (_: Throwable) {}
                }
            }
            return BrowserHttpResult(lastResp!!, lastRef, lastOrg)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        createNotificationChannel()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                DOWNLOAD_CHANNEL_ID,
                "Video Downloads",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Active and completed Snagly video downloads"
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }
    }
}
