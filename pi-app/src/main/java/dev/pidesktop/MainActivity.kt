package dev.pidesktop

import android.Manifest
import android.app.AlertDialog
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Base64
import android.util.JsonReader
import android.util.JsonWriter
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.io.StringWriter
import java.math.BigDecimal
import java.util.Locale

/**
 * 从 Java 迁来（2026-12）：行为不变。
 * 字段保持 @JvmField（WebBridge.java 直接按 host.xxx 访问），
 * 静态工具保持 @JvmStatic（WebBridge 按 MainActivity.quote(...) 调）。
 */
class MainActivity : ComponentActivity(), PiService.Listener {

    @JvmField var web: WebView? = null
    @JvmField var dock: NativeDock.Handle? = null
    @JvmField var composer: ComposerGlass.Handle? = null
    @JvmField var pageBgView: View? = null
    private var contentRoot: FrameLayout? = null
    @JvmField var predictiveBackOn = true
    @JvmField var lastBg = 0xFFF2F3F5.toInt()
    private var immersive = true
    @JvmField var themeLight = true
    @JvmField var service: PiService? = null
    private var bound = false
    @Volatile @JvmField var pageReady = false
    @Volatile private var pageLoaded = false
    private val diag = StringBuilder()
    @JvmField var pendingCols = 80
    @JvmField var pendingRows = 24
    @Volatile @JvmField var wantRpc = false
    @Volatile @JvmField var wantTty = false
    @Volatile @JvmField var wantShell = false
    @Volatile @JvmField var wantAuth: String? = null
    /** Extra parallel slots (1..3) requested while the service was not bound yet. */
    @Volatile @JvmField var pendingSlotMask = 0
    @Volatile @JvmField internal var mcpListJob: PiCli.Job? = null
    @Volatile @JvmField internal var mcpLoginJob: PiCli.Job? = null
    @Volatile @JvmField var mcpLoginName = ""
    /** Pi 运行时正在安装/回退；同一时刻只允许一个，否则两个线程会互相换目录。 */
    @Volatile @JvmField var piRuntimeBusy = false
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    @JvmField var recognizer: SpeechRecognizer? = null
    @JvmField var tts: android.speech.tts.TextToSpeech? = null
    @JvmField var ttsReady = false
    @JvmField var ttsPending: String? = null
    @JvmField var ttsChunks: Array<String>? = null
    @JvmField var ttsChunkIndex = 0
    @JvmField var ttsUtterBase: String? = null
    @JvmField var pendingShareText: String? = null
    @JvmField var pendingShareNew = false
    @JvmField internal var mediaServer: MediaServer? = null
    @JvmField var wakeLock: android.os.PowerManager.WakeLock? = null
    @Volatile @JvmField var voiceWanted = false
    private val outQueue = ArrayList<String>()
    private var outScheduled = false
    private val rpcLock = Any()
    private val rpcQueues = arrayOfNulls<java.util.ArrayDeque<String>>(PiService.MAX_SLOTS)
    private var rpcFlushScheduled = false
    @JvmField val rpcFlush = Runnable { flushRpcQueues() }
    @JvmField val uiHandler = Handler(Looper.getMainLooper())

    private val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            service = (binder as PiService.LocalBinder).service
            bound = true
            d("service connected")
            service?.setListener(this@MainActivity)
            val auth = wantAuth
            if (auth != null) {
                service?.startOAuth(auth)
                wantAuth = null
            } else if (wantRpc) {
                service?.startRpc()
            } else if (wantShell) {
                service?.startShell(pendingCols, pendingRows)
            } else if (wantTty) {
                service?.ensureStarted(pendingCols, pendingRows)
            }
            startPendingRpcSlots()
        }

        override fun onServiceDisconnected(name: ComponentName) {
            d("service disconnected")
            service = null
            bound = false
        }
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        try {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
            window.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
            if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false)
            else @Suppress("DEPRECATION") window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            @Suppress("DEPRECATION") window.statusBarColor = Color.TRANSPARENT
            @Suppress("DEPRECATION") window.navigationBarColor = Color.TRANSPARENT
        } catch (ignored: Throwable) { }
        d("onCreate")
        readShareIntent(intent)
        installCrashCatcher()
        try {
            val uiPrefs = getSharedPreferences("pi_ui", MODE_PRIVATE)
            // The HTML shell paints its saved theme before app.js runs; the
            // native surface behind it must start on the same side.
            val lastLight = uiPrefs.getBoolean("light", true)
            lastBg = uiPrefs.getInt("bg", if (lastLight) 0xFFF2F3F5.toInt() else 0xFF111214.toInt())
            // Bars and the native dock must start on the saved side too; waiting
            // for the first JS setThemeChrome lets a white dock flash first.
            themeLight = lastLight
        } catch (ignored: Throwable) { }
        window.setBackgroundDrawable(ColorDrawable(lastBg))

        val wv = WebView(this)
        web = wv
        try { wv.setFitsSystemWindows(false) } catch (ignored: Throwable) { }
        try { wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false) } catch (ignored: Throwable) { }
        val s = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.allowFileAccess = true
        // DocumentPicker returns content:// URIs; the renderer must be able to read
        // them or FileReader fails silently and attachments vanish.
        s.allowContentAccess = true
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.mediaPlaybackRequiresUserGesture = true
        s.cacheMode = WebSettings.LOAD_NO_CACHE
        s.textZoom = 100
        wv.setBackgroundColor(Color.TRANSPARENT)
        wv.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                d("console: " + cm.message() + " @ " + cm.sourceId() + ":" + cm.lineNumber())
                return true
            }

            override fun onJsAlert(view: WebView, url: String, message: String?, result: JsResult): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setPositiveButton("好") { _, _ -> result.confirm() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onJsConfirm(view: WebView, url: String, message: String?, result: JsResult): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setPositiveButton("确定") { _, _ -> result.confirm() }
                    .setNegativeButton("取消") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onJsPrompt(view: WebView, url: String, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
                val input = EditText(this@MainActivity)
                input.setText(defaultValue ?: "")
                input.setSelection(input.text.length)
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setView(input)
                    .setPositiveButton("确定") { _, _ -> result.confirm(input.text.toString()) }
                    .setNegativeButton("取消") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = cb
                return try {
                    val i = params.createIntent()
                    i.addCategory(Intent.CATEGORY_OPENABLE)
                    @Suppress("DEPRECATION") startActivityForResult(i, REQ_PICK_FILE)
                    true
                } catch (t: Throwable) {
                    filePathCallback = null
                    false
                }
            }
        }
        // 页面滚动时通知底栏：滚动期间不要抓帧（web.draw 是整页软件渲染）。
        wv.viewTreeObserver.addOnScrollChangedListener {
            try { NativeDock.noteScroll() } catch (_: Throwable) { }
        }
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest?): Boolean {
                val uri = request?.url
                val url = uri?.toString() ?: ""
                if (url.startsWith("file:///android_asset/") || url == "about:blank") {
                    return false
                }
                openExternalUrl(url)
                return true
            }

            @Suppress("DEPRECATION", "OverridingDeprecatedMember")
            override fun shouldOverrideUrlLoading(view: WebView, url: String?): Boolean {
                if (url == null) return true
                if (url.startsWith("file:///android_asset/") || url == "about:blank") {
                    return false
                }
                openExternalUrl(url)
                return true
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                d("WebView render process gone, restarting activity")
                try {
                    view.stopLoading()
                    view.destroy()
                } catch (ignored: Throwable) { }
                web = null
                try {
                    val i = Intent(this@MainActivity, MainActivity::class.java)
                    i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(i)
                    finish()
                } catch (t: Throwable) {
                    d("recover failed: $t")
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageLoaded = true
                flushDiag()
                d("page finished: $url")
                try {
                    val dd = resources.displayMetrics.density
                    view.evaluateJavascript(
                        "document.documentElement.classList.add('native-shell');" +
                        "document.body&&document.body.classList.add('native-shell');" +
                        "document.documentElement.style.setProperty('--safe-t','" + (lastSafeTop / dd) + "px');" +
                        "document.documentElement.style.setProperty('--safe-b','" + (lastSafeBottom / dd) + "px');" +
                        "document.documentElement.style.setProperty('--ime-b','" + (lastIme / dd) + "px');", null)
                } catch (ignored: Throwable) { }
                try { view.setBackgroundColor(Color.TRANSPARENT) } catch (ignored: Throwable) { }
                dock?.refreshLater(900)
                Handler(Looper.getMainLooper()).postDelayed({
                    if (!pageReady) {
                        d("page loaded but bridge.ready was not called")
                    }
                }, 5000)
            }
        }
        wv.addJavascriptInterface(WebBridge(this), "AndroidBridge")
        try { wv.setBackgroundColor(Color.TRANSPARENT) } catch (ignored: Throwable) { }
        val content = FrameLayout(this)
        content.addView(wv, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        val root = FrameLayout(this)
        root.setOnApplyWindowInsetsListener { _, insets ->
            var top = 0; var bottom = 0; var ime = 0
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars())
                    val cut = insets.getInsets(android.view.WindowInsets.Type.displayCutout())
                    val kb = insets.getInsets(android.view.WindowInsets.Type.ime())
                    top = maxOf(bars.top, cut.top)
                    bottom = bars.bottom
                    ime = kb.bottom
                } else {
                    @Suppress("DEPRECATION") top = insets.systemWindowInsetTop
                    @Suppress("DEPRECATION") bottom = insets.systemWindowInsetBottom
                }
            } catch (ignored: Throwable) { }
            lastSafeTop = top; lastSafeBottom = bottom
            lastIme = ime
            val dn = resources.displayMetrics.density
            js("document.documentElement.style.setProperty('--safe-t','" + (top / dn) + "px');" +
               "document.documentElement.style.setProperty('--safe-b','" + (bottom / dn) + "px');" +
               "document.documentElement.style.setProperty('--ime-b','" + (ime / dn) + "px');" +
               "window.piImeInset && window.piImeInset();")
            insets
        }
        val bg = View(this)
        pageBgView = bg
        bg.setBackgroundColor(lastBg)
        root.addView(bg, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        try { composer = ComposerGlass.attach(this, root, wv) }
        catch (t: Throwable) { d("composer glass attach failed: $t") }
        root.addView(content, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(root)
        applyImmersive()
        contentRoot = content
        Thread({ ensureModelReasoning() }, "pi-model-reasoning").start()
        installBackHandler()
        showLastCrash()
        try { dock = NativeDock.attach(this, root, wv) }
        catch (t: Throwable) { d("native dock attach failed: $t") }
        try { val st = dock?.styleState(); if (st != null) composer?.useStyle(st) }
        catch (t: Throwable) { d("composer style bind failed: $t") }
        // Media (video/audio/large images) streams from disk over loopback so the
        // WebView never has to hold a base64 copy of the file.
        try {
            val ms = MediaServer(File(filesDir, "home/workspace"))
            mediaServer = ms
            ms.start()
        } catch (t: Throwable) { d("media server start failed: $t") }
        // 启动时就预热本地运行时：欢迎页第 4 步装的 Termux 库写的是同一个
        // usr/，如果 `.ready` 还是旧 STAMP（升级场景）或缺失，第一次
        // startRpc 里的 ensureRuntime 会 deleteRec(usr) 把刚装的库全删掉
        // （用户实测「首页装一半，进去说什么都没安装」）。
        try {
            Thread({
                try {
                    RuntimeInstaller.ensure(applicationContext, object : RuntimeInstaller.Progress {
                        override fun boot(msg: String) {
                            if (msg.isNotEmpty()) js("window.piBoot && window.piBoot(" + quote(msg) + ")")
                        }
                    })
                } catch (t: Throwable) {
                    d("runtime pre-extract failed: $t")
                }
            }, "pi-runtime-prep").start()
        } catch (ignored: Throwable) { }
        wv.loadUrl("file:///android_asset/index.html")

        try {
            val cn = startService(Intent(this, PiService::class.java))
            d("startService -> $cn")
        } catch (t: Throwable) {
            d("startService failed: $t")
        }
        try {
            val ok = bindService(Intent(this, PiService::class.java), conn, Context.BIND_AUTO_CREATE)
            d("bindService -> $ok")
        } catch (t: Throwable) {
            d("bindService failed: $t")
        }

        if (Build.VERSION.SDK_INT >= 33) {
            try {
                requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), REQ_NOTIF)
            } catch (ignored: Throwable) {
            }
        }
        // 共享存储权限：授予后 Pi 的 shell 工具可以直接读写 /sdcard（含 /sdcard/cccodroid）。
        // 只自动询问一次，之后可在系统面板里手动重试。
        try {
            root.postDelayed({ maybeRequestStorage(false) }, 1200)
        } catch (ignored: Throwable) {
        }
    }

    fun maybeRequestStorage(force: Boolean) {
        try {
            if (checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) return
            val sp = getSharedPreferences("pi_perms", MODE_PRIVATE)
            if (!force && sp.getBoolean("storage_asked", false)) return
            sp.edit().putBoolean("storage_asked", true).apply()
            requestStoragePermissions()
        } catch (ignored: Throwable) {
        }
    }

    fun requestStoragePermissions() {
        runOnUiThread {
            try {
                requestPermissions(arrayOf(
                    Manifest.permission.READ_EXTERNAL_STORAGE,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE
                ), REQ_STORAGE)
            } catch (t: Throwable) {
                toast("申请存储权限失败：" + t.message)
            }
        }
    }

    fun destroyRecognizer() {
        val r = recognizer
        recognizer = null
        if (r != null) {
            try { r.destroy() } catch (ignored: Throwable) { }
        }
    }

    /** 语音输入语言跟随系统：设置页不再提供单独的语言选择。 */
    private fun voiceLanguageTag(): String = Locale.getDefault().toLanguageTag()

    fun startVoiceRecognition() {
        runOnUiThread {
            try {
                if (!SpeechRecognizer.isRecognitionAvailable(this@MainActivity)) {
                    toast("这台设备没有可用的语音识别服务")
                    return@runOnUiThread
                }
                destroyRecognizer()
                val rec = SpeechRecognizer.createSpeechRecognizer(this@MainActivity)
                recognizer = rec
                rec.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {}
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {}
                    override fun onError(error: Int) {
                        if (!voiceWanted || recognizer !== rec) return
                        voiceWanted = false
                        destroyRecognizer()
                        js("window.piVoiceError && window.piVoiceError(" + quote("语音识别失败（$error）") + ")")
                    }
                    override fun onResults(results: Bundle?) {
                        if (!voiceWanted || recognizer !== rec) return
                        voiceWanted = false
                        val text = firstResult(results)
                        destroyRecognizer()
                        js("window.piVoice && window.piVoice(" + quote(text) + ",true)")
                    }
                    override fun onPartialResults(partialResults: Bundle?) {
                        if (!voiceWanted || recognizer !== rec) return
                        val text = firstResult(partialResults)
                        if (text.isNotEmpty()) js("window.piVoice && window.piVoice(" + quote(text) + ",false)")
                    }
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })
                voiceWanted = true
                val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, voiceLanguageTag())
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, voiceLanguageTag())
                rec.startListening(i)
            } catch (t: Throwable) {
                voiceWanted = false
                destroyRecognizer()
                toast("语音识别不可用：" + t.message)
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        if (requestCode == REQ_NOTIF) {
            if (grantResults.isNotEmpty() && grantResults[0] != PackageManager.PERMISSION_GRANTED) {
                toast("通知已关闭：后台任务运行时不会显示通知")
            }
            return
        }
        if (requestCode == REQ_AUDIO) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) startVoiceRecognition()
            else toast("没有录音权限")
            return
        }
        if (requestCode == REQ_STORAGE) {
            val ok = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            toast(if (ok) "已授予共享存储权限：Pi 可以读写 /sdcard 了"
                  else "未授予共享存储权限：可在系统面板里重新申请")
            try {
                web?.evaluateJavascript("window.piRefreshSystem && window.piRefreshSystem()", null)
            } catch (ignored: Throwable) { }
            return
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_PICK_FILE) {
            val cb = filePathCallback
            filePathCallback = null
            cb?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            return
        }
        if (requestCode == REQ_PICK_ATTACH) {
            if (resultCode != RESULT_OK || data == null) return
            val uris = ArrayList<Uri>()
            try {
                val clip = data.clipData
                if (clip != null) {
                    for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
                } else if (data.data != null) {
                    uris.add(data.data!!)
                }
            } catch (ignored: Throwable) { }
            if (uris.isEmpty()) return
            // Stream every picked file straight to disk. Reading it into a byte[]
            // first capped attachments at 20 MB and made a 1 GB video impossible;
            // the chat now refers to the copied path and streams it over the
            // loopback media server.
            Thread({
                val sw = StringWriter()
                try {
                    val w = JsonWriter(sw)
                    w.beginArray()
                    val dir = File(filesDir, "home/workspace/.pi-attachments")
                    if (!dir.isDirectory) dir.mkdirs()
                    for (u in uris) {
                        var name = "attachment"
                        var mime: String? = null
                        try {
                            mime = contentResolver.getType(u)
                            val c = contentResolver.query(u,
                                arrayOf(android.provider.OpenableColumns.DISPLAY_NAME,
                                    android.provider.OpenableColumns.SIZE), null, null, null)
                            if (c != null) {
                                if (c.moveToFirst()) {
                                    val ni = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                                    val si = c.getColumnIndex(android.provider.OpenableColumns.SIZE)
                                    if (ni >= 0) name = c.getString(ni)
                                }
                                c.close()
                            }
                        } catch (ignored: Throwable) { }
                        var safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
                        if (safe.isEmpty() || safe.length > 80) safe = "file"
                        val out = File(dir, System.currentTimeMillis().toString() + "-" + safe)
                        var written = 0L
                        var input: java.io.InputStream? = null
                        var fo: FileOutputStream? = null
                        try {
                            input = contentResolver.openInputStream(u)
                            if (input == null) continue
                            fo = FileOutputStream(out)
                            val buf = ByteArray(128 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                fo.write(buf, 0, n)
                                written += n.toLong()
                            }
                            fo.flush()
                        } catch (t: Throwable) {
                            d("attach copy failed: $t")
                        } finally {
                            try { input?.close() } catch (ignored: Throwable) { }
                            try { fo?.close() } catch (ignored: Throwable) { }
                        }
                        if (written <= 0) { try { out.delete() } catch (ignored: Throwable) { }; continue }
                        if (mime == null) mime = MediaServer.mimeOf(name)
                        w.beginObject()
                        w.name("name").value(name)
                        w.name("mime").value(mime)
                        w.name("size").value(written)
                        w.name("path").value(out.absolutePath)
                        w.endObject()
                    }
                    w.endArray()
                    w.close()
                    val b64 = Base64.encodeToString(sw.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
                    runOnUiThread {
                        js("window.piPickedFiles && window.piPickedFiles('$b64')")
                    }
                } catch (t: Throwable) {
                    d("pickAttachment failed: $t")
                }
            }, "pi-pick-attach").start()
            return
        }
        if (requestCode == REQ_CAMERA) {
            if (resultCode == RESULT_OK && data != null) {
                val o = data.extras?.get("data")
                if (o is Bitmap) {
                    try {
                        val bos = ByteArrayOutputStream()
                        o.compress(Bitmap.CompressFormat.JPEG, 82, bos)
                        val b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP)
                        runOnUiThread {
                            js("window.piImage && window.piImage('$b64','image/jpeg','camera.jpg')")
                        }
                    } catch (ignored: Throwable) {
                    }
                }
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onDestroy() {
        try { recognizer?.destroy(); recognizer = null } catch (ignored: Throwable) {}
        try { tts?.stop(); tts?.shutdown(); tts = null } catch (ignored: Throwable) {}
        ttsReady = false
        ttsPending = null
        ttsChunks = null
        try { if (wakeLock?.isHeld == true) wakeLock?.release(); wakeLock = null } catch (ignored: Throwable) {}
        d("onDestroy")
        service?.setListener(null)
        // Never stop the service because the Activity is being recreated
        // (rotation, cold start, OEM reclaim): RPC sessions may still be booting.
        // PiService stops itself once every session and slot is idle.
        if (bound) {
            try {
                unbindService(conn)
            } catch (ignored: Throwable) {
            }
            bound = false
        }
        service = null
        try { dock?.stop() } catch (ignored: Throwable) {}
        try { web?.stopLoading(); web?.destroy(); web = null } catch (ignored: Throwable) {}
        super.onDestroy()
    }

    private var lastSafeTop = 0
    private var lastSafeBottom = 0
    private var lastIme = 0

    // Immersive full screen: the page owns the whole display; a swipe from an
    // edge brings the transient system bars back.
    fun applyImmersive() {
        // Immersive, not "hidden bars": the status/gesture bars stay visible,
        // transparent, and the page paints edge-to-edge behind them.
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                val c = window.insetsController
                if (c != null) {
                    c.show(android.view.WindowInsets.Type.statusBars() or
                        android.view.WindowInsets.Type.navigationBars())
                    val mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                    c.setSystemBarsAppearance(if (themeLight) mask else 0, mask)
                }
            } else {
                @Suppress("DEPRECATION")
                var flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                @Suppress("DEPRECATION")
                if (themeLight) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                @Suppress("DEPRECATION") window.decorView.systemUiVisibility = flags
            }
            if (Build.VERSION.SDK_INT >= 29) {
                window.isNavigationBarContrastEnforced = false
            }
        } catch (ignored: Throwable) { }
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        applyImmersive()
        if (pageReady) {
            js("window.piSystemThemeChanged && window.piSystemThemeChanged()")
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyImmersive()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        readShareIntent(intent)
        if (pageReady) {
            js("window.piTakeShare && window.piTakeShare()")
        }
    }

    private fun readShareIntent(intent: Intent?) {
        try {
            if (intent == null || Intent.ACTION_SEND != intent.action) return
            // Only text the user actually chose to share: any app on the device
            // can send ACTION_SEND, and appending its payload straight into the
            // composer let it inject instructions into a message about to be sent.
            val type = intent.type
            if (type != null && !type.startsWith("text/")) return
            val t = intent.getCharSequenceExtra(Intent.EXTRA_TEXT) ?: return
            var s = t.toString().trim()
            if (s.isEmpty()) return
            if (s.length > 20000) s = s.substring(0, 20000)
            pendingShareText = s
            // The user must see where it came from: it lands in a separate
            // draft with an explicit marker, not silently appended.
            pendingShareNew = true
        } catch (ignored: Throwable) { }
    }

    override fun onResume() {
        super.onResume()
        applyImmersive()
        PiService.appForeground = true
        try {
            val nm = getSystemService(NOTIFICATION_SERVICE) as android.app.NotificationManager
            for (i in 0 until PiService.MAX_SLOTS) nm.cancel(9000 + i)
        } catch (ignored: Throwable) { }
        try { web?.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false) } catch (ignored: Throwable) { }
        service?.wake()
        if (pageReady) {
            js("window.piFit()")
            js("window.piOnResume && window.piOnResume()")
        }
    }

    override fun onPause() {
        PiService.appForeground = false
        uiHandler.post(rpcFlush)
        // 后台也必须继续解析 RPC（思考 / 工具调用的流式事件不能停）。
        // 原来这里用 BOUND + waivedWhenNotVisible=true：WebView 不可见时渲染进程被
        // 豁免/降级 → JS 停摆 → 退出去「思考停住」，回去才把积压事件一次性补完。
        try { web?.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false) } catch (ignored: Throwable) { }
        super.onPause()
    }

    fun nativeTab(index: Int) {
        runOnUiThread {
            val wv = web ?: return@runOnUiThread
            try { wv.evaluateJavascript("window.piNativeTab && window.piNativeTab($index)", null) }
            catch (ignored: Throwable) { }
        }
    }

    fun nativeDockSelected(index: Int) {
        runOnUiThread {
            dock?.let { it.setIndex(index); it.refreshLater(450) }
        }
    }

    fun nativeDockVisible(visible: Boolean) {
        runOnUiThread { dock?.setVisible(visible) }
    }

    fun nativeDockVisibleNow(visible: Boolean) {
        runOnUiThread { dock?.setVisibleNow(visible) }
    }

    /**
     * Older custom-provider entries were written without `reasoning`, so Pi
     * clamped every thinking level to "off". Add the flag and a level map once;
     * the user can still switch thinking off per turn.
     *
     * Old custom providers were also saved without `input: ["text","image"]`,
     * so Pi replaced every attached photo with "(image omitted: model does not
     * support images)" before the model ever saw it. Mark those models as
     * image-capable too — a provider that is not multimodal simply ignores
     * the extra image blocks, while one that is multimodal now gets them.
     */
    @Suppress("UNCHECKED_CAST")
    private fun ensureModelReasoning() {
        try {
            val f = File(filesDir, "home/.pi/agent/models.json")
            if (!f.isFile || f.length() <= 2 || f.length() > 4L * 1024 * 1024) return
            val parsed: Any?
            val r = JsonReader(InputStreamReader(FileInputStream(f), "UTF-8"))
            try { parsed = readJson(r) } finally { r.close() }
            if (parsed !is Map<*, *>) return
            val root = parsed as Map<String, Any>
            val pobj = root["providers"]
            if (pobj !is Map<*, *>) return
            var changed = false
            for (pv in pobj.values) {
                if (pv !is Map<*, *>) continue
                val mobj = pv["models"]
                if (mobj !is List<*>) continue
                for (mv in mobj) {
                    if (mv !is Map<*, *>) continue
                    val m = mv as MutableMap<String, Any>
                    if (m["reasoning"] !is Boolean) {
                        m["reasoning"] = true
                        changed = true
                    }
                    // Models saved before the multimodal checkbox existed have
                    // no `input`, which makes Pi erase attached images. Mark
                    // them as image-capable; non-vision endpoints just ignore
                    // the blocks, and the UI text note explains both cases.
                    if (m["input"] !is List<*>) {
                        val input = ArrayList<String>()
                        input.add("text")
                        input.add("image")
                        m["input"] = input
                        changed = true
                    }
                    if (m["thinkingLevelMap"] !is Map<*, *>) {
                        val tm = LinkedHashMap<String, Any>()
                        tm["off"] = "none"
                        tm["minimal"] = "minimal"
                        tm["low"] = "low"
                        tm["medium"] = "medium"
                        tm["high"] = "high"
                        tm["xhigh"] = "xhigh"
                        tm["max"] = "max"
                        m["thinkingLevelMap"] = tm
                        changed = true
                    }
                }
            }
            if (!changed) return
            val tmp = File(f.parentFile, "models.json.tmp")
            val w = JsonWriter(OutputStreamWriter(FileOutputStream(tmp), "UTF-8"))
            w.setIndent("  ")
            try { writeJson(w, root) } finally { w.close() }
            if (!tmp.renameTo(f)) {
                FileInputStream(tmp).use { input ->
                    FileOutputStream(f).use { out ->
                        val buf = ByteArray(8192)
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            out.write(buf, 0, n)
                        }
                    }
                }
                tmp.delete()
            }
        } catch (t: Throwable) {
            d("model reasoning migration failed: $t")
        }
    }

    private fun installCrashCatcher() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, e ->
            try {
                val sw = StringWriter()
                e.printStackTrace(java.io.PrintWriter(sw))
                FileOutputStream(File(filesDir, "last-crash.txt")).use { out ->
                    out.write(sw.toString().toByteArray(Charsets.UTF_8))
                }
            } catch (ignored: Throwable) { }
            prev?.uncaughtException(thread, e)
        }
    }

    private fun showLastCrash() {
        try {
            val f = File(filesDir, "last-crash.txt")
            if (!f.isFile) return
            val data = ByteArray(minOf(f.length(), 60000L).toInt())
            val n = FileInputStream(f).use { it.read(data) }
            f.delete()
            val txt = String(data, 0, maxOf(0, n), Charsets.UTF_8)
            if (txt.trim().isEmpty()) return
            Handler(Looper.getMainLooper()).postDelayed({
                try {
                    val tv = android.widget.TextView(this@MainActivity)
                    tv.textSize = 10f
                    tv.setTextIsSelectable(true)
                    tv.setPadding(24, 24, 24, 24)
                    tv.text = txt
                    val sv = android.widget.ScrollView(this@MainActivity)
                    sv.addView(tv)
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle("上次崩溃日志")
                        .setView(sv)
                        .setPositiveButton("好", null)
                        .show()
                } catch (ignored: Throwable) { }
            }, 1600L)
        } catch (ignored: Throwable) { }
    }

    /** System back, wired through the AndroidX dispatcher so Android 13+ can
     *  deliver predictive-back progress and we can drive a real preview. */
    private fun installBackHandler() {
        val cb = object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackStarted(e: androidx.activity.BackEventCompat) {
            }

            override fun handleOnBackProgressed(e: androidx.activity.BackEventCompat) {
                val cr = contentRoot ?: return
                if (!predictiveBackOn) return
                val p = maxOf(0f, minOf(1f, e.progress))
                cr.translationX = p * cr.width * 0.16f
                cr.alpha = 1f - p * 0.22f
            }

            override fun handleOnBackPressed() {
                resetBackPreview()
                doBack()
            }

            override fun handleOnBackCancelled() {
                resetBackPreview()
            }
        }
        try {
            onBackPressedDispatcher.addCallback(this, cb)
        } catch (t: Throwable) {
            d("back dispatcher failed: $t")
        }
    }

    private fun resetBackPreview() {
        val cr = contentRoot ?: return
        cr.animate().translationX(0f).alpha(1f).setDuration(160L).start()
    }

    private fun doBack() {
        val wv = web
        if (wv == null) {
            moveTaskToBack(true)
            return
        }
        try {
            wv.evaluateJavascript("window.piBack ? window.piBack() : false") { value ->
                if ("true" != value) {
                    moveTaskToBack(true)
                }
            }
        } catch (t: Throwable) {
            moveTaskToBack(true)
        }
    }

    fun js(code: String) {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            try { web?.evaluateJavascript(code, null) } catch (ignored: Throwable) { }
        }
    }

    override fun onOutput(b64: String) {
        var schedule = false
        synchronized(outQueue) {
            outQueue.add(b64)
            if (!outScheduled) {
                outScheduled = true
                schedule = true
            }
        }
        if (schedule) uiHandler.postDelayed(flushOutput, 40)
    }

    private val flushOutput = Runnable {
        val arr: Array<String>
        synchronized(outQueue) {
            arr = outQueue.toTypedArray()
            outQueue.clear()
            outScheduled = false
        }
        if (arr.isEmpty()) return@Runnable
        val b = StringBuilder("window.piWriteMany([")
        for (i in arr.indices) {
            if (i > 0) b.append(',')
            b.append('"').append(arr[i]).append('"')
        }
        b.append("])")
        js(b.toString())
    }

    override fun onBoot(msg: String) {
        js("window.piBoot(" + quote(msg) + ")")
    }

    override fun onState(state: String, detail: String) {
        js("window.piState(" + quote(state) + "," + quote(detail) + ")")
    }

    override fun onRpcBoot(slot: Int, msg: String) {
        js("window.piSlotBoot && window.piSlotBoot($slot," + quote(msg) + ")")
    }

    override fun onRpcLine(slot0: Int, b64: String?) {
        if (b64 == null) return
        var slot = slot0
        if (slot < 0 || slot >= rpcQueues.size) slot = 0
        var schedule = false
        synchronized(rpcLock) {
            var q = rpcQueues[slot]
            if (q == null) { q = java.util.ArrayDeque(); rpcQueues[slot] = q }
            q.addLast(b64)
            if (!rpcFlushScheduled) { rpcFlushScheduled = true; schedule = true }
        }
        if (schedule && pageReady) uiHandler.postDelayed(rpcFlush, RPC_FLUSH_MS.toLong())
    }

    /** Main thread. Sends at most one batch per slot per frame. */
    private fun flushRpcQueues() {
        val wv = web
        if (isFinishing || isDestroyed || wv == null) { clearRpcQueues(); return }
        if (!pageReady) {
            synchronized(rpcLock) { rpcFlushScheduled = false }
            return
        }
        val out = arrayOfNulls<StringBuilder>(rpcQueues.size)
        var more = false
        synchronized(rpcLock) {
            rpcFlushScheduled = false
            for (s in rpcQueues.indices) {
                val q = rpcQueues[s]
                if (q == null || q.isEmpty()) continue
                val b = StringBuilder(96)
                b.append("window.piSlotRpcMany&&window.piSlotRpcMany(").append(s).append(",[")
                var n = 0; var chars = 0
                while (!q.isEmpty() && n < RPC_MAX_LINES && chars < RPC_MAX_CHARS) {
                    val x = q.pollFirst()
                    if (n++ > 0) b.append(',')
                    b.append('"').append(x).append('"')
                    chars += x.length
                }
                b.append("])")
                out[s] = b
                if (!q.isEmpty()) more = true
            }
            if (more) rpcFlushScheduled = true
        }
        for (b in out) {
            if (b == null) continue
            try { wv.evaluateJavascript(b.toString(), null) } catch (ignored: Throwable) { }
        }
        if (more) uiHandler.post(rpcFlush)
    }

    /** State events must not overtake buffered lines. */
    private fun jsAfterRpcFlush(code: String) {
        uiHandler.post {
            drainRpcNow()
            val wv = web ?: return@post
            if (isFinishing || isDestroyed) return@post
            try { wv.evaluateJavascript(code, null) } catch (ignored: Throwable) { }
        }
    }

    private fun drainRpcNow() {
        if (isFinishing || isDestroyed || web == null || !pageReady) return
        for (guard in 0 until 64) {
            var any = false
            synchronized(rpcLock) {
                for (s in rpcQueues.indices) {
                    val q = rpcQueues[s]
                    if (q != null && !q.isEmpty()) { any = true; break }
                }
            }
            if (!any) return
            flushRpcQueues()
        }
    }

    private fun clearRpcQueues() {
        synchronized(rpcLock) {
            for (s in rpcQueues.indices) {
                rpcQueues[s]?.clear()
            }
            rpcFlushScheduled = false
        }
    }

    override fun onRpcLog(slot: Int, line: String) {
        js("window.piSlotLog && window.piSlotLog($slot," + quote(line) + ")")
    }

    override fun onRpcState(slot: Int, state: String, detail: String) {
        jsAfterRpcFlush("window.piSlotState && window.piSlotState($slot," + quote(state) + "," + quote(detail) + ")")
    }

    override fun onAuthLine(text: String) {
        js("window.piAuthLine && window.piAuthLine(" + quote(text) + ")")
    }

    override fun onAuthState(state: String, detail: String) {
        js("window.piAuthState && window.piAuthState(" + quote(state) + "," + quote(detail) + ")")
    }

    fun flushDiag() {
        val backlog: String
        synchronized(diag) {
            backlog = diag.toString()
        }
        if (backlog.isEmpty()) return
        for (line in backlog.split("\n")) {
            if (line.isNotEmpty()) {
                js("window.piLog && window.piLog(" + quote(line) + ")")
            }
        }
    }

    fun sendScreenshot(bmp: Bitmap) {
        try {
            val bos = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 88, bos)
            bmp.recycle()
            val b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP)
            js("window.piImage && window.piImage('$b64','image/jpeg','screenshot.jpg')")
        } catch (t: Throwable) {
            toast("截屏处理失败")
        }
    }

    fun d(s: String) {
        Log.i("PiDesktop", s)
        val line = java.text.SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(java.util.Date()) + " " + s + "\n"
        LOG_EXEC.execute {
            try {
                val dir = File(filesDir, "logs")
                if (!dir.isDirectory) dir.mkdirs()
                val f = File(dir, "pi-ui.log")
                if (f.length() > 512L * 1024L) f.delete()
                FileOutputStream(f, true).use { out -> out.write(line.toByteArray(Charsets.UTF_8)) }
            } catch (ignored: Throwable) {
            }
        }
        synchronized(diag) {
            diag.append(s).append('\n')
            if (diag.length > 12000) {
                diag.delete(0, diag.length - 12000)
            }
        }
        // No per-line evaluateJavascript: the old window.piLog call had no
        // handler and forced a WebView round-trip for every diagnostic line.
    }

    private fun openExternalUrl(url: String?) {
        try {
            // Only hand real web/mail links to the system. A page or an
            // extension could otherwise fire intent://, market://, tel: …
            val low = url?.trim()?.lowercase(Locale.US) ?: ""
            if (!(low.startsWith("http://") || low.startsWith("https://") || low.startsWith("mailto:"))) return
            val i = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(i)
        } catch (ignored: Throwable) {
        }
    }

    fun toast(s: String) {
        runOnUiThread {
            Toast.makeText(this@MainActivity, s, Toast.LENGTH_SHORT).show()
        }
    }

    /** Starts extra parallel slots that JS asked for before the service finished binding. */
    fun startPendingRpcSlots() {
        val s = service ?: return
        val mask = pendingSlotMask
        pendingSlotMask = 0
        for (i in 1 until PiService.MAX_SLOTS) {
            if ((mask and (1 shl i)) != 0) s.startRpcSlot(i)
        }
    }

    companion object {
        private const val REQ_PICK_FILE = 1001
        @JvmField val REQ_CAMERA = 1002
        @JvmField val REQ_PICK_ATTACH = 1003
        @JvmField val REQ_AUDIO = 1003
        @JvmField val REQ_NOTIF = 1004
        private const val REQ_STORAGE = 1005
        private const val RPC_FLUSH_MS = 16
        private const val RPC_MAX_LINES = 256
        private const val RPC_MAX_CHARS = 512 * 1024
        private val LOG_EXEC: java.util.concurrent.ExecutorService =
            java.util.concurrent.ThreadPoolExecutor(
                1, 1, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
                java.util.concurrent.ArrayBlockingQueue(256),
                { r -> Thread(r, "pi-ui-log").apply { isDaemon = true } },
                java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy())

        @JvmStatic
        fun clampCols(c: Int): Int {
            if (c < 20) return 80
            if (c > 400) return 400
            return c
        }

        @JvmStatic
        fun clampRows(r: Int): Int {
            if (r < 5) return 24
            if (r > 200) return 200
            return r
        }

        private fun firstResult(b: Bundle?): String {
            if (b == null) return ""
            val xs = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            if (xs == null || xs.isEmpty()) return ""
            return xs[0] ?: ""
        }

        @JvmStatic
        fun readJson(r: JsonReader): Any? {
            when (r.peek()) {
                android.util.JsonToken.BEGIN_OBJECT -> {
                    val m = LinkedHashMap<String, Any?>()
                    r.beginObject()
                    while (r.hasNext()) {
                        val name = r.nextName()
                        m[name] = readJson(r)
                    }
                    r.endObject()
                    return m
                }
                android.util.JsonToken.BEGIN_ARRAY -> {
                    val list = ArrayList<Any?>()
                    r.beginArray()
                    while (r.hasNext()) list.add(readJson(r))
                    r.endArray()
                    return list
                }
                android.util.JsonToken.STRING -> return r.nextString()
                android.util.JsonToken.NUMBER -> return BigDecimal(r.nextString())
                android.util.JsonToken.BOOLEAN -> return r.nextBoolean()
                android.util.JsonToken.NULL -> {
                    r.nextNull()
                    return null
                }
                else -> throw IOException("unexpected json token")
            }
        }

        @JvmStatic
        fun writeJson(w: JsonWriter, v: Any?) {
            if (v == null) {
                w.nullValue()
            } else if (v is Map<*, *>) {
                w.beginObject()
                for (e in v.entries) {
                    w.name(e.key.toString())
                    writeJson(w, e.value)
                }
                w.endObject()
            } else if (v is List<*>) {
                w.beginArray()
                for (item in v) writeJson(w, item)
                w.endArray()
            } else if (v is Boolean) {
                w.value(v)
            } else if (v is BigDecimal) {
                w.value(v)
            } else if (v is Number) {
                w.value(v)
            } else {
                w.value(v.toString())
            }
        }

        @JvmStatic
        @Suppress("UNCHECKED_CAST")
        fun castMap(o: Any?): Map<String, Any> = o as Map<String, Any>

        @JvmStatic
        fun readText(f: File): String {
            FileInputStream(f).use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    out.write(buf, 0, n)
                }
                return String(out.toByteArray(), Charsets.UTF_8)
            }
        }

        @JvmStatic
        fun quote(s: String?): String {
            if (s == null) return "null"
            val b = StringBuilder("\"")
            for (i in s.indices) {
                val c = s[i]
                when (c) {
                    '"' -> b.append("\\\"")
                    '\\' -> b.append("\\\\")
                    '\n' -> b.append("\\n")
                    '\r' -> b.append("\\r")
                    '\t' -> b.append("\\t")
                    else -> {
                        if (c.code < 0x20) {
                            val h = Integer.toHexString(c.code)
                            b.append("\\u")
                            for (k in h.length until 4) b.append('0')
                            b.append(h)
                        } else {
                            b.append(c)
                        }
                    }
                }
            }
            return b.append('"').toString()
        }
    }
}
