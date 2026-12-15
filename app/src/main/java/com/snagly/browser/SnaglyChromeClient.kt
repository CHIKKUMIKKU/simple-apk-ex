package com.snagly.browser

import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.ProgressBar

class SnaglyChromeClient(
    private val progressBar: ProgressBar,
    private val fullscreenContainer: FrameLayout,
    private val onTitleOrUrl: (String) -> Unit
) : WebChromeClient() {

    private var customView: View? = null
    private var customViewCallback: CustomViewCallback? = null

    override fun onProgressChanged(view: WebView?, newProgress: Int) {
        super.onProgressChanged(view, newProgress)
        if (newProgress >= 100) {
            progressBar.visibility = View.GONE
        } else {
            progressBar.visibility = View.VISIBLE
            progressBar.progress = newProgress
        }
    }

    override fun onReceivedTitle(view: WebView?, title: String?) {
        super.onReceivedTitle(view, title)
        val u = view?.url.orEmpty()
        if (u.startsWith("http")) onTitleOrUrl(u)
    }

    override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
        if (customView != null) {
            callback?.onCustomViewHidden()
            return
        }
        customView = view
        customViewCallback = callback
        fullscreenContainer.addView(view)
        fullscreenContainer.visibility = View.VISIBLE
    }

    override fun onHideCustomView() {
        customView?.let { fullscreenContainer.removeView(it) }
        customView = null
        fullscreenContainer.visibility = View.GONE
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
    }

    fun exitFullscreenIfNeeded(): Boolean {
        return if (customView != null) {
            onHideCustomView()
            true
        } else {
            false
        }
    }
}
