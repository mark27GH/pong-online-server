package com.mark27gh.pong

import android.app.AlertDialog
import android.os.Bundle
import android.view.Menu
import android.view.MenuItem
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.app.Activity

class MainActivity : Activity() {
    private lateinit var webView: WebView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        webView.webViewClient = WebViewClient()
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_NO_CACHE
        }
        loadGame()
    }

    private fun loadGame() {
        val prefs = getSharedPreferences("pong_settings", MODE_PRIVATE)
        val savedServer = prefs.getString("server", "") ?: ""
        val url = if (savedServer.isBlank()) {
            "file:///android_asset/index.html"
        } else {
            "file:///android_asset/index.html?server=" +
                java.net.URLEncoder.encode(savedServer.trim(), "UTF-8")
        }
        webView.loadUrl(url)
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, "رابط الخادم")
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        if (item.itemId == 1) {
            showServerDialog()
            return true
        }
        return super.onOptionsItemSelected(item)
    }

    private fun showServerDialog() {
        val prefs = getSharedPreferences("pong_settings", MODE_PRIVATE)
        val input = EditText(this)
        input.hint = "https://اسم-الخادم.onrender.com"
        input.setText(prefs.getString("server", "") ?: "")

        AlertDialog.Builder(this)
            .setTitle("ربط لعبة Pong بالخادم")
            .setMessage("أدخل رابط Render الذي يحتوي الخادم واللعبة.")
            .setView(input)
            .setNegativeButton("إلغاء", null)
            .setPositiveButton("حفظ") { _, _ ->
                prefs.edit().putString("server", input.text.toString().trim()).apply()
                loadGame()
            }
            .show()
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
