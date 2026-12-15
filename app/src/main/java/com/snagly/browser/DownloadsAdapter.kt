package com.snagly.browser

import android.content.Intent
import android.net.Uri
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView

class DownloadsAdapter(
    private val onCancel: (String) -> Unit
) : RecyclerView.Adapter<DownloadsAdapter.VH>() {

    private var items: List<DownloadItem> = emptyList()

    fun submit(list: List<DownloadItem>) {
        items = list
        notifyDataSetChanged()
    }

    class VH(view: View) : RecyclerView.ViewHolder(view) {
        val title: TextView = view.findViewById(R.id.dlTitle)
        val badge: TextView = view.findViewById(R.id.dlBadge)
        val status: TextView = view.findViewById(R.id.dlStatus)
        val progress: ProgressBar = view.findViewById(R.id.dlProgress)
        val action: Button = view.findViewById(R.id.btnDlAction)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val v = LayoutInflater.from(parent.context).inflate(R.layout.item_download, parent, false)
        return VH(v)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        holder.title.text = item.title.ifBlank { "Video" }
        holder.badge.text = item.label.ifBlank { item.kind.uppercase() }
        holder.status.text = item.stage
        holder.progress.progress = item.progress.coerceIn(0, 100)
        holder.progress.visibility = if (item.status == DownloadStatus.DONE) View.GONE else View.VISIBLE

        when (item.status) {
            DownloadStatus.DONE -> {
                holder.action.visibility = if (item.contentUriString.isNotBlank()) View.VISIBLE else View.GONE
                holder.action.text = "Open"
                holder.action.setOnClickListener { v ->
                    try {
                        val intent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(Uri.parse(item.contentUriString), "video/*")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        v.context.startActivity(intent)
                    } catch (_: Throwable) {
                    }
                }
            }
            DownloadStatus.QUEUED, DownloadStatus.RESOLVING, DownloadStatus.DOWNLOADING, DownloadStatus.MUXING -> {
                holder.action.visibility = View.VISIBLE
                holder.action.text = "Cancel"
                holder.action.setOnClickListener { onCancel(item.id) }
            }
            else -> {
                holder.action.visibility = View.GONE
            }
        }
    }
}
