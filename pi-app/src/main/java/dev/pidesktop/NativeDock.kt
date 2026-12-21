package dev.pidesktop

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.referentialEqualityPolicy
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.GraphicsLayerScope
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kyant.backdrop.Backdrop
import com.kyant.backdrop.catalog.components.LiquidBottomTab
import com.kyant.backdrop.catalog.components.LiquidBottomTabs
import com.kyant.backdrop.catalog.components.LiquidDockStyle
import com.kyant.backdrop.catalog.components.LocalLiquidBottomTabPress
import com.kyant.backdrop.catalog.components.LocalLiquidBottomTabPressActive
import org.json.JSONObject

/**
 * Pi's bottom bar is the official LiquidBottomTabs component from
 * Kyant0/AndroidLiquidGlass (Apache-2.0) — the same library 反水内核 credits.
 * The component provides the glass bar, the press/drag liquid magnifier, the
 * highlight/shadow and the damped drag; we only supply the page backdrop and
 * four tabs. No hand-written glass material.
 */
object NativeDock {
    /** 当前挂载的底栏句柄（只用于接收滚动等轻量通知）。 */
    @Volatile private var active: Handle? = null

    /** WebView 滚动时调用：告诉底栏「页面还在动，先别抓帧」。 */
    @JvmStatic
    fun noteScroll() {
        try { active?.noteScroll() } catch (_: Throwable) { }
    }

    private val defaultTabNames = listOf("对话", "用量", "收藏", "设置")
    private const val BAR_HEIGHT_DP = 100f

    @JvmStatic
    fun attach(activity: ComponentActivity, root: FrameLayout, web: WebView): Handle {
        val handle = Handle(activity, web)
        active = handle
        val density = activity.resources.displayMetrics.density
        val compose = ComposeView(activity).apply {
            setBackgroundColor(android.graphics.Color.TRANSPARENT)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                (BAR_HEIGHT_DP * density).toInt(),
                Gravity.BOTTOM,
            )
            setContent { DockContent(handle) }
        }
        compose.setOnApplyWindowInsetsListener { v, insets ->
            // Bars are visible and transparent: keep the dock above the gesture
            // indicator instead of letting it sit under the system bar.
            val bottom = try {
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    insets.getInsets(android.view.WindowInsets.Type.systemBars()).bottom
                } else {
                    insets.systemWindowInsetBottom
                }
            } catch (t: Throwable) { 0 }
            v.setPadding(0, 0, 0, bottom)
            insets
        }
        root.addView(compose)
        handle.composeView = compose
        handle.refreshLater(1200)
        return handle
    }

    private class PageBackdrop(private val handle: Handle) : Backdrop {
        override val isCoordinatesDependent: Boolean = true

        override fun DrawScope.drawBackdrop(
            density: Density,
            coordinates: LayoutCoordinates?,
            layerBlock: (GraphicsLayerScope.() -> Unit)?,
        ) {
            val bmp = handle.pageBitmap.value ?: return
            val pos = coordinates?.positionInWindow() ?: return
            // The snapshot is anchored to the window; without this clip it spills past
            // the capsule and paints an opaque band around the floating bar.
            val capsule = Path().apply {
                addRoundRect(
                    RoundRect(
                        Rect(0f, 0f, size.width, size.height),
                        CornerRadius(size.height / 2f),
                    )
                )
            }
            clipPath(capsule) {
                translate(-pos.x, -pos.y) {
                    drawImage(
                        image = bmp.asImageBitmap(),
                        dstOffset = IntOffset(handle.bandX, handle.bandY),
                        dstSize = IntSize(handle.bandW, handle.bandH),
                    )
                }
            }
        }
    }

    class Handle internal constructor(
        private val activity: ComponentActivity,
        private val web: WebView,
    ) {
        internal lateinit var composeView: ComposeView
        internal val backdrop: Backdrop = PageBackdrop(this)
        internal val selected = mutableIntStateOf(0)
        // 底栏标签跟随界面语言：页面经 dockLabels() 下发，Compose 读这个 state 重绘。
        internal val labels = mutableStateOf(defaultTabNames)
        internal val pageBitmap = mutableStateOf<Bitmap?>(null)
        internal val style = mutableStateOf(DockStore.load(activity), referentialEqualityPolicy())
        // Read the saved appearance before the first composition. Relying on
        // the system night flag makes a dark app flash a white dock until the
        // WebView calls dockTheme() after load.
        internal var themeDark by mutableStateOf(
            run {
                val prefs = activity.getSharedPreferences("pi_ui", android.content.Context.MODE_PRIVATE)
                if (prefs.contains("light")) !prefs.getBoolean("light", false)
                else (activity.resources.configuration.uiMode and
                    android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                    android.content.res.Configuration.UI_MODE_NIGHT_YES
            }
        )
        internal var pageBg by mutableStateOf(
            run {
                val prefs = activity.getSharedPreferences("pi_ui", android.content.Context.MODE_PRIVATE)
                prefs.getInt("bg", if (themeDark) 0xFF0E0F11.toInt() else 0xFFF2F3F5.toInt())
            }
        )
        internal var bandX = 0
        internal var bandY = 0
        internal var bandW = 0
        internal var bandH = 0

        private val handler = Handler(Looper.getMainLooper())
        private var token = 0
        private var visible = true
        private var lastCaptureAt = 0L

        fun styleState(): State<DockStyle> = style

        fun setIndex(index: Int) {
            selected.intValue = index.coerceIn(0, 3)
        }

        /** "对话|用量|收藏|设置" 形式的整组标签；空串/缺项回退中文默认。 */
        fun setLabels(joined: String) {
            val parts = joined.split('|').map { it.trim() }.filter { it.isNotEmpty() }
            labels.value = if (parts.size == 4) parts else defaultTabNames
            refreshLater(60)
        }

        fun setVisibleNow(v: Boolean) {
            visible = v
            if (!this::composeView.isInitialized) return
            val cv = composeView
            cv.animate().cancel()
            cv.alpha = if (v) 1f else 0f
            cv.translationY = 0f
            cv.visibility = if (v) View.VISIBLE else View.GONE
            // 重新出现时快照可能还是隐藏前的旧画面（比如上一页是浅色），
            // 连抓两次，让玻璃底下的内容跟上当前页面。
            if (v) captureSoon(120)
        }

        fun setVisible(v: Boolean) {
            if (visible == v) return
            visible = v
            if (!this::composeView.isInitialized) return
            val cv = composeView
            val dy = 22f * cv.resources.displayMetrics.density
            cv.animate().cancel()
            if (v) {
                cv.visibility = View.VISIBLE
                cv.alpha = 0f
                cv.translationY = dy
                cv.animate()
                    .alpha(1f)
                    .translationY(0f)
                    .setDuration(260L)
                    .setInterpolator(android.view.animation.DecelerateInterpolator(2f))
                    .start()
                refreshLater(280)
            } else {
                cv.animate()
                    .alpha(0f)
                    .translationY(dy)
                    .setDuration(180L)
                    .setInterpolator(android.view.animation.AccelerateInterpolator(1.6f))
                    .withEndAction {
                        if (!visible) cv.visibility = View.GONE
                    }
                    .start()
            }
        }

        fun refresh() = refreshLater(100)

        /** 立刻抓一帧，绕过 240ms 的节流。切主题时快照必须马上换掉。 */
        internal fun refreshNow() {
            lastCaptureAt = 0
            capture()
        }

        /**
         * 延时补抓一帧。refreshLater() 共用同一个 token，连排多次只有最后一次生效，
         * 而切主题后 WebView 要重绘好几帧才稳定，所以这里各自独立排队。
         */
        private fun captureSoon(delay: Long) {
            handler.postDelayed({
                if (!visible) return@postDelayed
                try {
                    lastCaptureAt = 0
                    capture()
                } catch (_: Throwable) {
                }
            }, delay)
        }

        fun refreshLater(delay: Long) {
            val t = ++token
            handler.postDelayed({ if (t == token) capture() }, delay)
        }

        fun stop() { token++ }

        /**
         * 页面是否正在滚动。WebView 的 onScrollChanged 会更新这个时间戳；
         * 最近 250ms 内滚动过就认为「还在动」，这期间不抓帧。
         */
        internal fun noteScroll() { lastScrollAt = System.currentTimeMillis() }
        private fun webScrollActive(): Boolean =
            System.currentTimeMillis() - lastScrollAt < 250L

        @Volatile private var lastScrollAt = 0L

        internal fun onTab(index: Int) {
            (activity as? MainActivity)?.nativeTab(index)
        }

        internal fun capture() {
            if (!visible || !this::composeView.isInitialized) return
            val now = System.currentTimeMillis()
            // web.draw() 是**软件渲染整页**（不是 GPU 截图），页面越长越贵：
            // 几百条消息的会话一次要几十毫秒，直接把主线程堵住 —— 底栏滑动
            // 大卡小卡都来自这里。所以：
            //  1. 节流提到 500ms（玻璃是 0.22 采样率，内容变化本来就看不出）；
            //  2. 滚动/列表还在动的时候完全不抓（前端会先停手再叫我们）。
            if (now - lastCaptureAt < 500L) return
            if (webScrollActive()) return
            lastCaptureAt = now
            if (!composeView.isShown || composeView.width <= 0 || composeView.height <= 0) return
            if (web.width <= 0 || web.height <= 0 || !web.isShown) return
            try {
                val w = composeView.width.coerceIn(1, 4096)
                val h = composeView.height.coerceIn(1, 2048)
                // 0.22 的采样率对折射足够：再高只是多画几百万像素，玻璃看不出差别。
                val scale = 0.22f
                val bw = (w * scale).toInt().coerceIn(1, 4096)
                val bh = (h * scale).toInt().coerceIn(1, 2048)
                // Reuse the surface across captures; allocating a fresh
                // full-width bitmap on every scroll frame was the source of
                // the GC churn and heat behind the dock.
                val old = pageBitmap.value
                val bmp = if (old != null && !old.isRecycled && old.width == bw && old.height == bh) {
                    old
                } else {
                    Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888)
                }
                val canvas = android.graphics.Canvas(bmp)
                canvas.drawColor(pageBg)
                canvas.scale(scale, scale)
                val dockLoc = IntArray(2)
                composeView.getLocationInWindow(dockLoc)
                val webLoc = IntArray(2)
                web.getLocationInWindow(webLoc)
                // Lift the sampled band above the bar so the glass refracts the last
                // messages instead of the empty padding strip under them.
                val lift = (56f * activity.resources.displayMetrics.density).toInt()
                val srcY = (dockLoc[1] - webLoc[1] - lift).coerceAtLeast(0)
                canvas.translate(-(dockLoc[0] - webLoc[0]).toFloat(), -srcY.toFloat())
                canvas.clipRect(0, 0, w, h)
                web.draw(canvas)
                bandX = dockLoc[0]
                bandY = dockLoc[1]
                bandW = w
                bandH = h
                pageBitmap.value = bmp
            } catch (_: Throwable) {
            }
        }

        fun glassJson(): String = style.value.toJson()

        fun glassApply(json: String) {
            try {
                val o = JSONObject(json)
                // copy first: mutating the object held by the state would make the
                // later assignment structurally equal and Compose would skip the
                // recomposition (live preview silently doing nothing).
                val current = style.value.copy()
                val it = o.keys()
                while (it.hasNext()) {
                    val k = it.next()
                    current.apply(k, o.get(k))
                }
                style.value = current.copy()
            } catch (_: Throwable) {
            }
        }

        fun glassSave() = DockStore.save(activity, style.value)

        fun glassRevert() {
            style.value = DockStore.load(activity)
        }

        fun glassReset() {
            style.value = DockStyle.default(activity)
        }

        fun glassPreset(name: String) {
            style.value = DockStyle.preset(activity, name)
        }

        fun setGlassEnabled(on: Boolean) {
            val st = style.value.copy()
            st.glassEnabled = on
            style.value = st
        }

        fun setBlurEnabled(on: Boolean) {
            val st = style.value.copy()
            st.blurEnabled = on
            style.value = st
        }

        fun setThemeDark(dark: Boolean) {
            if (themeDark == dark && style.value.tintColor == tintFor(dark)) {
                // 同一主题重复下发：只补一帧快照，别把状态再写一遍。
                refreshLater(0)
                return
            }
            themeDark = dark
            val st = style.value.copy()
            // 玻璃容器色必须跟着主题走：浅色用白玻璃，深色用黑玻璃。
            // 强调色是用户明确选过的，不能被主题切换覆盖。
            st.tintColor = tintFor(dark)
            // 快照是异步抓的，主题刚切过去的一两百毫秒里它还是旧画面。玻璃如果
            // 太透，底栏就会显示成上一主题的亮度。这里把容器色提到接近不透明，
            // 保证「切深色底栏就是深的」，玻璃折射只留一点点。
            st.tintAlpha = 0.9f
            style.value = st
            // pageBg 只在还停留在「默认底色」时才跟随主题；用户自己设过就尊重。
            val lightDefaults = intArrayOf(0xFFF2F3F5.toInt(), 0xFFFAFAFA.toInt(), 0xFFFFFFFF.toInt())
            val darkDefaults = intArrayOf(0xFF0E0F11.toInt(), 0xFF111214.toInt(), 0xFF121212.toInt())
            val isDefault = lightDefaults.contains(pageBg) || darkDefaults.contains(pageBg)
            if (isDefault) pageBg = if (dark) 0xFF0E0F11.toInt() else 0xFFF2F3F5.toInt()
            // 玻璃底下垫的是 WebView 的快照。切主题后页面颜色全变了，但快照还是
            // 旧的，底栏看起来就像「没跟着切」。先立刻抓一帧，再在 WebView 重绘
            // 稳定后补两帧 —— 只抓一次的话，抓到的往往还是上一主题的画面。
            refreshNow()
            captureSoon(160)
            captureSoon(520)
        }

        private fun tintFor(dark: Boolean) =
            if (dark) 0xFF121212.toInt() else 0xFFFAFAFA.toInt()

        fun setAccentColor(color: Int) {
            val st = style.value.copy()
            st.accentColor = color
            st.autoColors = false
            style.value = st
            refreshLater(60)
        }

        fun setPageBg(color: Int) {
            pageBg = color
            refreshLater(80)
        }

        fun setFloatEnabled(on: Boolean) {
            val st = style.value.copy()
            st.floating = on
            style.value = st
        }

        /**
         * 界面风格切换。底栏始终是悬浮胶囊：LiquidBottomTabs 的选中镜片是按
         * 胶囊几何算的，改成全宽导航条后镜片会横跨半个屏幕，看着像坏掉了。
         * 两种风格只在玻璃浓淡上有差别。
         */
        fun setUiStyle(styleName: String) {
            val st = style.value.copy()
            st.floating = true
            style.value = st
            // 只换风格，绝不碰 tintAlpha：这里以前会把透明度写回 0.52，于是
            // 每次启动/切风格后，底栏颜色又变成「玻璃 + 旧快照」，看着像没跟主题。
            refreshLater(60)
        }
    }

    @Composable
    private fun DockContent(handle: Handle) {
        val dark = handle.themeDark
        val st = handle.style.value
        val accent = Color(st.accentColor)
        val content = if (dark) Color.White else Color.Black
        val selected = handle.selected.intValue
        val tabNames = handle.labels.value
        val saturation = if (st.glassEnabled) st.saturation else 1f
        val blur = if (st.blurEnabled) st.blurDp else 0f
        val lens = if (st.glassEnabled) st.lensDp else 0f
        val container = Color(st.tintColor).copy(alpha = if (st.glassEnabled) st.tintAlpha else 1f)
        val hPad = if (st.floating) 12.dp else 0.dp
        val bPad = if (st.floating) 16.dp else 0.dp

        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            key(st) {
            LiquidBottomTabs(
                selectedTabIndex = { handle.selected.intValue },
                onTabSelected = { index ->
                    handle.selected.intValue = index
                    handle.onTab(index)
                },
                backdrop = handle.backdrop,
                tabsCount = tabNames.size,
                style = LiquidDockStyle(
                    brightness = st.brightness,
                    contrast = st.contrast,
                    saturation = saturation,
                    blurDp = blur,
                    lensDp = lens,
                    containerColor = container,
                    accentColor = accent,
                    darkTheme = dark,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = hPad)
                    .padding(bottom = bPad),
            ) {
                for (index in tabNames.indices) {
                    LiquidBottomTab(onClick = { handle.selected.intValue = index }) {
                        // The component magnifies the selected tab through its own lens while
                        // the original icon is still drawn underneath at 1.2x — fade the
                        // original as the press progresses so the two do not overlap.
                        val press = LocalLiquidBottomTabPress.current
                        val active = LocalLiquidBottomTabPressActive.current
                        val fade = if (active && press > 0.02f && selected == index) 1f - press * 0.82f else 1f
                        TabIcon(
                            index,
                            if (selected == index) accent else content,
                            st.iconSize.dp,
                            Modifier.alpha(fade),
                        )
                        BasicText(
                            tabNames[index],
                            modifier = Modifier.alpha(fade),
                            style = TextStyle(
                                color = if (selected == index) accent else content,
                                fontSize = st.labelSize.sp,
                                fontWeight = FontWeight.Medium,
                            ),
                        )
                    }
                }
            }
            }
        }
    }

    @Composable
    private fun TabIcon(
        index: Int,
        color: Color,
        iconSize: androidx.compose.ui.unit.Dp,
        modifier: Modifier = Modifier,
    ) {
        Canvas(modifier.size(iconSize)) {
            val s = size.minDimension / 24f
            scale(s, s, pivot = Offset.Zero) {
                val path = Path()
                when (index) {
                    0 -> {
                        path.addRoundRect(
                            RoundRect(Rect(3f, 4f, 21f, 17f), CornerRadius(4f))
                        )
                        path.moveTo(8f, 17f)
                        path.lineTo(8f, 21.5f)
                        path.lineTo(13f, 17f)
                    }
                    1 -> {
                        path.moveTo(3f, 8f); path.lineTo(9f, 8f)
                        path.lineTo(11f, 6f); path.lineTo(15f, 6f)
                        path.lineTo(17f, 8f); path.lineTo(21f, 8f)
                        path.lineTo(21f, 19.5f); path.lineTo(3f, 19.5f)
                        path.close()
                    }
                    2 -> {
                        path.moveTo(6f, 3.5f); path.lineTo(18f, 3.5f)
                        path.lineTo(18f, 20.5f); path.lineTo(12f, 16.5f)
                        path.lineTo(6f, 20.5f); path.close()
                    }
                    else -> {
                        path.moveTo(3f, 7f); path.lineTo(21f, 7f)
                        path.moveTo(3f, 12f); path.lineTo(21f, 12f)
                        path.moveTo(3f, 17f); path.lineTo(21f, 17f)
                    }
                }
                drawPath(
                    path, color,
                    style = Stroke(
                        width = 2.2f,
                        cap = StrokeCap.Round,
                        join = StrokeJoin.Round,
                    ),
                )
                if (index == 3) {
                    drawCircle(color, 2.1f, Offset(9f, 7f))
                    drawCircle(color, 2.1f, Offset(15f, 12f))
                    drawCircle(color, 2.1f, Offset(7f, 17f))
                }
            }
        }
    }
}
