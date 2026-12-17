package dev.pidesktop

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 应用内浏览器：盖在主页之上的独立 WebView + 一条原生工具栏。
 *
 * 边界：
 *  - 只加载 http / https；file:、javascript:、data:、content: 一律拒绝；
 *  - 不注册 AndroidBridge，页面拿不到本机能力；关闭 file/content 访问；
 *  - 禁止多窗口与自动下载；
 *  - 元素选取只在用户点「选取」后注入，点击被拦下后只回传 outerHTML 摘要。
 */
@SuppressLint("SetJavaScriptEnabled")
internal class BrowserPanel(
    private val activity: Activity,
    private val root: ViewGroup,
) {
    /** Java 友好回调，避免在 Java 侧构造 Kotlin 函数类型。 */
    interface Listener {
        fun onBrowserUrl(url: String)
        fun onBrowserPick(html: String)
    }

    var listener: Listener? = null

    private var web: WebView? = null
    private var wrap: FrameLayout? = null
    private var title: TextView? = null
    private var pickBtn: Button? = null
    private var picking = false

    private fun allowed(url: String?): Boolean {
        val u = url?.trim()?.lowercase() ?: return false
        return u.startsWith("http://") || u.startsWith("https://")
    }

    private fun dp(v: Int): Int =
        (v * activity.resources.displayMetrics.density).toInt()

    private fun build(): FrameLayout {
        wrap?.let { return it }
        val outer = FrameLayout(activity)
        outer.setBackgroundColor(Color.WHITE)

        val column = LinearLayout(activity)
        column.orientation = LinearLayout.VERTICAL

        val bar = LinearLayout(activity)
        bar.orientation = LinearLayout.HORIZONTAL
        bar.gravity = Gravity.CENTER_VERTICAL
        bar.setPadding(dp(8), dp(6), dp(8), dp(6))
        bar.setBackgroundColor(Color.parseColor("#F2F2F5"))

        val t = TextView(activity)
        t.maxLines = 1
        t.ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
        t.textSize = 12f
        t.setTextColor(Color.parseColor("#333338"))
        val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        lp.marginStart = dp(6)
        lp.marginEnd = dp(6)
        bar.addView(t, lp)
        title = t

        fun chip(label: String, onTap: () -> Unit): Button {
            val b = Button(activity)
            b.text = label
            b.textSize = 12f
            b.isAllCaps = false
            b.minWidth = dp(40)
            b.minHeight = 0
            b.setPadding(dp(10), dp(4), dp(10), dp(4))
            b.background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#DDDDE2"))
            }
            b.setOnClickListener { onTap() }
            val blp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            blp.marginEnd = dp(4)
            bar.addView(b, blp)
            return b
        }

        chip("‹") { goBack() }
        chip("⟳") { reload() }
        pickBtn = chip("选取") { setPicking(!picking) }
        chip("交给 Pi") { handToPi() }
        chip("关闭") { close() }

        column.addView(bar, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val w = WebView(activity)
        val s: WebSettings = w.settings
        s.javaScriptEnabled = true
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.domStorageEnabled = true
        s.setSupportMultipleWindows(false)
        s.setGeolocationEnabled(false)
        s.setNeedInitialFocus(false)
        w.setBackgroundColor(Color.WHITE)
        w.addJavascriptInterface(Bridge(), "PiBrowser")
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, req: WebResourceRequest?): Boolean {
                val u = req?.url?.toString() ?: return true
                return if (allowed(u)) { view?.loadUrl(u); true } else true
            }

            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                return if (url != null && allowed(url)) { view?.loadUrl(url); true } else true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                listener?.onBrowserUrl(url ?: "")
                if (picking) injectPicker()
            }
        }
        column.addView(w, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        outer.addView(column, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        web = w
        wrap = outer
        return outer
    }

    fun show(url: String) {
        if (!allowed(url)) return
        val outer = build()
        val view = web ?: return
        if (outer.parent == null) {
            root.addView(outer, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        outer.visibility = View.VISIBLE
        outer.bringToFront()
        view.loadUrl(url)
        title?.text = url
    }

    fun hide() {
        wrap?.visibility = View.GONE
        picking = false
        updatePickBtn()
        listener?.onBrowserUrl("")
    }

    fun close() {
        picking = false
        val w = web
        try { w?.stopLoading() } catch (_: Throwable) {}
        try { w?.loadUrl("about:blank") } catch (_: Throwable) {}
        try { w?.destroy() } catch (_: Throwable) {}
        wrap?.let { root.removeView(it) }
        wrap = null
        web = null
        title = null
        pickBtn = null
        listener?.onBrowserUrl("")
    }

    fun reload() { web?.reload() }
    fun canGoBack(): Boolean = web?.canGoBack() == true
    fun goBack() { if (web?.canGoBack() == true) web?.goBack() }

    fun handToPi() {
        val u = web?.url ?: return
        if (allowed(u)) listener?.onBrowserUrl(u)
    }

    fun setPicking(on: Boolean) {
        picking = on
        updatePickBtn()
        if (on) injectPicker() else web?.evaluateJavascript("window.__piPick && window.__piPick(false)", null)
    }

    private fun updatePickBtn() {
        pickBtn?.text = if (picking) "取消选取" else "选取"
    }

    private fun injectPicker() {
        val w = web ?: return
        // 高亮 + 点击回传 outerHTML 摘要；只读，preventDefault 只拦这一下点击。
        val js = """
            (function(){
              if (window.__piPick) { window.__piPick(true); return; }
              var last = null;
              function paint(el){ if(last&&last.style) last.style.outline=''; last=el; if(el&&el.style){el.style.outline='2px solid #3b82f6';} }
              function onClick(e){
                var el = e.target;
                if(!el) return;
                e.preventDefault(); e.stopPropagation();
                paint(el);
                var html = (el.outerHTML||'').slice(0, 8192);
                try { PiBrowser.picked(String(html)); } catch(err) {}
              }
              window.__piPick = function(on){
                if(on){ document.addEventListener('click', onClick, true); }
                else { document.removeEventListener('click', onClick, true); if(last&&last.style) last.style.outline=''; }
              };
              window.__piPick(true);
            })();
        """.trimIndent()
        w.evaluateJavascript(js, null)
    }

    private inner class Bridge {
        @JavascriptInterface
        fun picked(html: String) {
            listener?.onBrowserPick(html ?: "")
        }
    }
}