package dev.pidesktop

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.util.Locale

/** In-app OAuth page: returning here keeps the main UI and login flow intact. */
class OAuthActivity : Activity() {
    private var web: WebView? = null
    private lateinit var codeInput: EditText
    private lateinit var status: TextView
    private var startUrl: String? = null
    private var sent = false

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        val url = intent?.getStringExtra("url")
        if (url.isNullOrEmpty()) {
            finish()
            return
        }
        startUrl = url

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(31, 30, 29))
        }
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(6), dp(8), dp(6), dp(8))
            setBackgroundColor(Color.rgb(38, 38, 36))
        }
        val back = Button(this).apply {
            text = "‹"
            textSize = 22f
            setBackgroundColor(Color.TRANSPARENT)
            setTextColor(Color.rgb(236, 233, 225))
            setOnClickListener { finish() }
        }
        bar.addView(back, LinearLayout.LayoutParams(dp(48), dp(44)))

        val title = TextView(this).apply {
            text = "登录"
            setTextColor(Color.rgb(236, 233, 225))
            textSize = 16f
            gravity = Gravity.CENTER
        }
        bar.addView(title, LinearLayout.LayoutParams(0, dp(44), 1f))

        val external = Button(this).apply {
            text = "浏览器"
            textSize = 11f
            setBackgroundColor(Color.TRANSPARENT)
            setTextColor(Color.rgb(170, 165, 155))
            setOnClickListener { openExternal(url) }
        }
        bar.addView(external, LinearLayout.LayoutParams(dp(72), dp(44)))
        root.addView(bar)

        status = TextView(this).apply {
            setTextColor(Color.rgb(170, 165, 155))
            textSize = 12f
            setPadding(dp(14), dp(8), dp(14), dp(4))
            text = "在下面完成登录。登录成功会自动回填；如果页面显示授权码，复制后点“提交授权码”。"
        }
        root.addView(status)

        val webView = WebView(this).apply {
            setBackgroundColor(Color.rgb(31, 30, 29))
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                loadWithOverviewMode = true
                useWideViewPort = true
                try { userAgentString = WebSettings.getDefaultUserAgent(this@OAuthActivity) } catch (_: Throwable) {}
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url ?: return false
                    return if (isCallback(uri.toString())) { submit(uri.toString()); true } else false
                }

                override fun shouldOverrideUrlLoading(view: WebView, url: String?): Boolean {
                    if (url == null) return false
                    return if (isCallback(url)) { submit(url); true } else false
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    if (url == null || !url.contains("platform.claude.com/oauth/code/callback")) return
                    try {
                        val uri = Uri.parse(url)
                        val code = uri.getQueryParameter("code")
                        if (!code.isNullOrEmpty()) {
                            val state = uri.getQueryParameter("state")
                            submit(if (state.isNullOrEmpty()) code else "$code#$state")
                            return
                        }
                    } catch (_: Throwable) {}
                    view.postDelayed({ extractAuthCode() }, 600)
                    view.postDelayed({ extractAuthCode() }, 2200)
                }
            }
        }
        web = webView
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
        root.addView(webView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val bottom = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(6), dp(10), dp(12))
            setBackgroundColor(Color.rgb(38, 38, 36))
        }
        codeInput = EditText(this).apply {
            hint = "授权码，或最终回调地址"
            setTextColor(Color.rgb(236, 233, 225))
            setHintTextColor(Color.rgb(127, 122, 112))
            textSize = 13f
            isSingleLine = false
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setBackgroundColor(Color.rgb(31, 30, 29))
            setPadding(dp(10), dp(8), dp(10), dp(8))
        }
        bottom.addView(codeInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(72)))

        val submitBtn = Button(this).apply {
            text = "提交授权码"
            textSize = 13f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(217, 119, 87))
            setOnClickListener {
                val text = codeInput.text.toString().trim()
                if (text.isEmpty()) {
                    Toast.makeText(this@OAuthActivity, "先粘贴授权码或回调地址", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                submit(text)
            }
        }
        bottom.addView(submitBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44)).apply { topMargin = dp(6) })
        root.addView(bottom)

        setContentView(root)
        val localHttp = url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost") || url.startsWith("http://[::1]")
        if (url.startsWith("https://") || localHttp) webView.loadUrl(url)
        else {
            Toast.makeText(this, "登录地址必须是 https（本机回环除外）", Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    private fun isCallback(url: String?): Boolean {
        if (url == null) return false
        return try {
            val uri = Uri.parse(url)
            if (uri.scheme?.equals("dev.pidesktop", ignoreCase = true) == true) return true
            val host = uri.host?.lowercase(Locale.ROOT) ?: return false
            // Only loopback hosts may hand the code back through the WebView.
            host == "127.0.0.1" || host == "localhost" || host == "::1"
        } catch (t: Throwable) {
            false
        }
    }

    private fun extractAuthCode() {
        val currentWeb = web ?: return
        val js = "(function(){"
            .plus("var t=(document.body&&document.body.innerText)||'';")
            .plus("var m=t.match(/[A-Za-z0-9_-]{16,}#[A-Za-z0-9_-]{16,}/);")
            .plus("if(!m){var c=document.querySelector('code');if(c&&c.textContent&&c.textContent.indexOf('#')>0)m=[c.textContent.trim()];}")
            .plus("if(!m){var ins=document.querySelectorAll('input');for(var i=0;i<ins.length;i++){if(ins[i].value&&ins[i].value.indexOf('#')>0){m=[ins[i].value.trim()];break;}}}")
            .plus("return m?m[0]:'';})()")
        currentWeb.evaluateJavascript(js, ValueCallback<String> { value ->
            if (value == null) return@ValueCallback
            var code = value
            if (code.startsWith("\"") && code.endsWith("\"") && code.length > 2) code = code.substring(1, code.length - 1)
            code = code.replace("\\u003d", "=").replace("\\n", "").trim()
            if (code.isNotEmpty() && code.contains("#")) {
                codeInput.setText(code)
                submit(code)
            }
        })
    }

    private fun submit(text: String) {
        if (sent) return
        sent = true
        status.text = "已提交，正在完成登录…"
        codeInput.setText(text)
        PiService.sendAuthInputStatic(text)
        Toast.makeText(this, "已提交授权信息", Toast.LENGTH_SHORT).show()
        web?.postDelayed({ finish() }, 1200)
    }

    private fun openExternal(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (t: Throwable) {
            Toast.makeText(this, "没有可用浏览器", Toast.LENGTH_SHORT).show()
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

    override fun onDestroy() {
        try {
            web?.let { w -> w.stopLoading(); w.loadUrl("about:blank"); w.destroy() }
            web = null
        } catch (_: Throwable) {}
        super.onDestroy()
    }
}
