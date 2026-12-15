package com.snagly.browser

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.button.MaterialButton
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var urlInput: EditText
    private lateinit var btnBack: ImageButton
    private lateinit var btnForward: ImageButton
    private lateinit var btnRefresh: ImageButton
    private lateinit var btnBulk: MaterialButton
    private lateinit var btnDownloads: ImageButton
    private lateinit var badgeDownloads: TextView
    private lateinit var pageProgress: ProgressBar
    private lateinit var fullscreenContainer: FrameLayout

    private lateinit var chromeClient: SnaglyChromeClient
    private lateinit var webClient: SnaglyWebViewClient
    private lateinit var jsBridge: SnaglyJsBridge

    private var bulkActive = false
    private var downloadsDialog: BottomSheetDialog? = null
    private var downloadsAdapter: DownloadsAdapter? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        urlInput = findViewById(R.id.urlInput)
        btnBack = findViewById(R.id.btnBack)
        btnForward = findViewById(R.id.btnForward)
        btnRefresh = findViewById(R.id.btnRefresh)
        btnBulk = findViewById(R.id.btnBulk)
        btnDownloads = findViewById(R.id.btnDownloads)
        badgeDownloads = findViewById(R.id.badgeDownloads)
        pageProgress = findViewById(R.id.pageProgress)
        fullscreenContainer = findViewById(R.id.fullscreenContainer)

        requestRuntimePermissions()

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        jsBridge = SnaglyJsBridge(
            context = this,
            webViewProvider = { webView },
            onBulkStateCallback = { enabled ->
                bulkActive = enabled
                updateBulkButtonUi()
            }
        )

        chromeClient = SnaglyChromeClient(
            progressBar = pageProgress,
            fullscreenContainer = fullscreenContainer,
            onTitleOrUrl = { url -> syncUrlBar(url) }
        )

        webClient = SnaglyWebViewClient(
            context = this,
            onUrlChanged = { url -> syncUrlBar(url) },
            onBulkUiSync = { bulkActive }
        )

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = userAgentString.orEmpty().replace("; wv", "")
        }
        SnaglyApp.userAgent = webView.settings.userAgentString.orEmpty().ifBlank { SnaglyApp.userAgent }

        webView.addJavascriptInterface(jsBridge, "SnaglyBridge")
        webView.webChromeClient = chromeClient
        webView.webViewClient = webClient

        setupControls()
        observeDownloads()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (chromeClient.exitFullscreenIfNeeded()) return
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        val initialUrl = intent?.dataString?.takeIf { it.startsWith("http") }
            ?: "https://www.google.com"
        loadAddress(initialUrl)
    }

    private fun setupControls() {
        btnBack.setOnClickListener { if (webView.canGoBack()) webView.goBack() }
        btnForward.setOnClickListener { if (webView.canGoForward()) webView.goForward() }
        btnRefresh.setOnClickListener { webView.reload() }

        btnBulk.setOnClickListener {
            bulkActive = !bulkActive
            updateBulkButtonUi()
            val flag = if (bulkActive) "true" else "false"
            webView.evaluateJavascript(
                "if(window.__snaglySetBulkActive){window.__snaglySetBulkActive($flag);}",
                null
            )
        }

        btnDownloads.setOnClickListener { showDownloadsSheet() }

        urlInput.setOnEditorActionListener { _, actionId, event ->
            if (actionId == EditorInfo.IME_ACTION_GO ||
                (event != null && event.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)
            ) {
                loadAddress(urlInput.text.toString())
                hideKeyboard()
                urlInput.clearFocus()
                true
            } else {
                false
            }
        }
        updateBulkButtonUi()
    }

    private fun updateBulkButtonUi() {
        val tintRes = if (bulkActive) R.color.snagly_bulk_on else R.color.snagly_bulk_off
        btnBulk.backgroundTintList = ColorStateList.valueOf(ContextCompat.getColor(this, tintRes))
    }

    private fun syncUrlBar(url: String) {
        if (!urlInput.hasFocus() && url.startsWith("http")) {
            urlInput.setText(url)
        }
        btnBack.alpha = if (webView.canGoBack()) 1.0f else 0.4f
        btnForward.alpha = if (webView.canGoForward()) 1.0f else 0.4f
    }

    private fun loadAddress(raw: String) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return
        val target = when {
            trimmed.startsWith("http://") || trimmed.startsWith("https://") -> trimmed
            trimmed.contains(".") && !trimmed.contains(" ") -> "https://$trimmed"
            else -> "https://www.google.com/search?q=${android.net.Uri.encode(trimmed)}"
        }
        webView.loadUrl(target)
    }

    private fun hideKeyboard() {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(urlInput.windowToken, 0)
    }

    private fun observeDownloads() {
        lifecycleScope.launch {
            DownloadManagerRepo.items.collect { list ->
                val active = list.count {
                    it.status == DownloadStatus.QUEUED ||
                        it.status == DownloadStatus.RESOLVING ||
                        it.status == DownloadStatus.DOWNLOADING ||
                        it.status == DownloadStatus.MUXING
                }
                if (active > 0) {
                    badgeDownloads.visibility = View.VISIBLE
                    badgeDownloads.text = active.toString()
                } else {
                    badgeDownloads.visibility = View.GONE
                }
                downloadsAdapter?.submit(list)
                downloadsDialog?.findViewById<View>(R.id.emptyDownloads)?.visibility =
                    if (list.isEmpty()) View.VISIBLE else View.GONE
                downloadsDialog?.findViewById<View>(R.id.downloadsRecycler)?.visibility =
                    if (list.isEmpty()) View.GONE else View.VISIBLE
            }
        }
    }

    private fun showDownloadsSheet() {
        val dialog = BottomSheetDialog(this)
        val view = layoutInflater.inflate(R.layout.dialog_downloads, null)
        val recycler = view.findViewById<RecyclerView>(R.id.downloadsRecycler)
        val empty = view.findViewById<TextView>(R.id.emptyDownloads)
        val btnClear = view.findViewById<Button>(R.id.btnClearFinished)

        val adapter = DownloadsAdapter { id -> DownloadManagerRepo.cancel(id) }
        downloadsAdapter = adapter
        recycler.layoutManager = LinearLayoutManager(this)
        recycler.adapter = adapter

        val current = DownloadManagerRepo.items.value
        adapter.submit(current)
        empty.visibility = if (current.isEmpty()) View.VISIBLE else View.GONE
        recycler.visibility = if (current.isEmpty()) View.GONE else View.VISIBLE

        btnClear.setOnClickListener { DownloadManagerRepo.clearFinished() }

        dialog.setOnDismissListener {
            if (downloadsDialog === dialog) {
                downloadsDialog = null
                downloadsAdapter = null
            }
        }
        downloadsDialog = dialog
        dialog.setContentView(view)
        dialog.show()
    }

    private fun requestRuntimePermissions() {
        val perms = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                perms.add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED
            ) {
                perms.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
            }
        }
        if (perms.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, perms.toTypedArray(), 1001)
        }
    }
}
