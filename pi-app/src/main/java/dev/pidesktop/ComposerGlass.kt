package dev.pidesktop

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.kyant.backdrop.Backdrop
import com.kyant.backdrop.drawBackdrop
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.colorControls
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.highlight.Highlight
import com.kyant.backdrop.shadow.InnerShadow
import com.kyant.backdrop.shadow.Shadow

/**
 * The chat composer is real HTML, so its glass cannot be a Compose component.
 * Instead we punch it out of the WebView: the page paints no background and the
 * WebView itself is transparent, then this native layer — drawn with the same
 * Kyant0 backdrop material as the dock — sits *behind* the WebView, exactly under
 * #composer. The textarea and buttons stay live HTML above it, so the whole
 * composer keeps working while the glass is the real library shader.
 *
 * The backdrop is a snapshot band taken just above the composer (messages that
 * are scrolling by); it is refreshed on scroll end / layout change.
 */
object ComposerGlass {
    private const val SCALE = 0.7f

    @JvmStatic
    fun attach(activity: ComponentActivity, root: FrameLayout, web: WebView): Handle {
        val handle = Handle(activity, web)
        val compose = ComposeView(activity).apply {
            setBackgroundColor(android.graphics.Color.TRANSPARENT)
            isClickable = false
            isFocusable = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setContent { GlassLayer(handle) }
        }
        root.addView(compose)
        handle.composeView = compose
        return handle
    }

    private class BandBackdrop(private val handle: Handle) : Backdrop {
        override val isCoordinatesDependent: Boolean = true

        override fun DrawScope.drawBackdrop(
            density: Density,
            coordinates: androidx.compose.ui.layout.LayoutCoordinates?,
            layerBlock: (androidx.compose.ui.graphics.GraphicsLayerScope.() -> Unit)?,
        ) {
            val bmp = handle.bitmap.value ?: return
            val pos = coordinates?.positionInWindow() ?: return
            val w = handle.rect.value.width()
            val h = handle.rect.value.height()
            if (w <= 0f || h <= 0f) return
            val r = handle.radius.value
            val round = androidx.compose.ui.geometry.RoundRect(
                0f, 0f, size.width, size.height,
                androidx.compose.ui.geometry.CornerRadius(r),
            )
            clipPath(androidx.compose.ui.graphics.Path().apply { addRoundRect(round) }) {
                translate(-pos.x, -pos.y) {
                    drawImage(
                        image = bmp.asImageBitmap(),
                        dstOffset = IntOffset(handle.bandX, handle.bandY),
                        dstSize = IntSize(w.toInt(), h.toInt()),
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
        internal val backdrop: Backdrop = BandBackdrop(this)
        internal val rect = mutableStateOf(android.graphics.RectF())
        internal val radius = mutableStateOf(18f)
        internal val visible = mutableStateOf(false)
        internal val darkTheme = mutableStateOf(
            run {
                val prefs = activity.getSharedPreferences("pi_ui", android.content.Context.MODE_PRIVATE)
                if (prefs.contains("light")) !prefs.getBoolean("light", false)
                else (activity.resources.configuration.uiMode and
                    android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                    android.content.res.Configuration.UI_MODE_NIGHT_YES
            }
        )
        internal val bitmap = mutableStateOf<Bitmap?>(null)
        internal val styleRef = mutableStateOf<State<DockStyle>?>(null)
        internal var bandX = 0
        internal var bandY = 0
        internal var pageBg = run {
            val prefs = activity.getSharedPreferences("pi_ui", android.content.Context.MODE_PRIVATE)
            val light = if (prefs.contains("light")) prefs.getBoolean("light", false)
                else (activity.resources.configuration.uiMode and
                    android.content.res.Configuration.UI_MODE_NIGHT_MASK) !=
                    android.content.res.Configuration.UI_MODE_NIGHT_YES
            prefs.getInt("bg", if (light) 0xFFF2F3F5.toInt() else 0xFF0E0F11.toInt())
        }

        private val handler = Handler(Looper.getMainLooper())
        private var token = 0
        private var lastCaptureAt = 0L
        private var cssDensity = activity.resources.displayMetrics.density

        fun setThemeDark(dark: Boolean) {
            darkTheme.value = dark
        }

        fun useStyle(source: State<DockStyle>) {
            styleRef.value = source
            refreshLater(60)
        }

        fun setPageBg(color: Int) {
            pageBg = color
            refreshLater(80)
        }

        /** Values arrive in CSS pixels from getBoundingClientRect(). */
        fun setRect(l: Float, t: Float, w: Float, h: Float, r: Float, vis: Boolean) {
            val d = cssDensity
            val changed = rect.value.left != l * d || rect.value.top != t * d ||
                rect.value.width() != w * d || rect.value.height() != h * d
            rect.value = android.graphics.RectF(l * d, t * d, (l + w) * d, (t + h) * d)
            radius.value = r * d
            visible.value = vis && w > 1f && h > 1f
            if (changed) refreshLater(90)
        }

        fun refresh() = refreshLater(60)

        fun refreshLater(delay: Long) {
            val t = ++token
            handler.postDelayed({ if (t == token) capture() }, delay)
        }

        fun stop() { token++ }

        internal fun capture() {
            val r = rect.value
            if (!visible.value || r.width() <= 2f || r.height() <= 2f) return
            val now = System.currentTimeMillis()
            if (now - lastCaptureAt < 120L) return
            lastCaptureAt = now
            if (web.width <= 0 || web.height <= 0 || !web.isShown) return
            val w = r.width().coerceIn(1f, 4096f)
            val h = r.height().coerceIn(1f, 2048f)
            val bw = (w * SCALE).toInt().coerceIn(1, 4096)
            val bh = (h * SCALE).toInt().coerceIn(1, 2048)
            val bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888)
            val canvas = android.graphics.Canvas(bmp)
            canvas.drawColor(pageBg)
            canvas.scale(SCALE, SCALE)
            val webLoc = IntArray(2)
            web.getLocationInWindow(webLoc)
            val srcX = r.left - webLoc[0]
            // Sample a taller band above the composer so the material has real
            // message content to bend; the composer's own text is never included.
            val srcY = (r.top - webLoc[1] - h * 2.2f).coerceAtLeast(webLoc[1].toFloat())
            canvas.save()
            canvas.clipRect(0f, 0f, w, h)
            canvas.translate(-srcX, -srcY)
            try {
                web.draw(canvas)
            } catch (_: Throwable) {
                canvas.restore()
                return
            }
            canvas.restore()
            bandX = r.left.toInt()
            bandY = r.top.toInt()
            bitmap.value = bmp
        }
    }

    @Composable
    private fun GlassLayer(handle: Handle) {
        if (!handle.visible.value) return
        val st = handle.styleRef.value?.value ?: return
        val r = handle.rect.value
        if (r.width() <= 2f || r.height() <= 2f) return
        val density = LocalDensity.current
        val wDp = with(density) { r.width().toDp() }
        val hDp = with(density) { r.height().toDp() }
        val radiusDp = with(density) { handle.radius.value.toDp() }
        val glass = st.glassEnabled
        val container = Color(st.tintColor).copy(alpha = if (glass) st.tintAlpha else 1f)
        val blurOn = glass && st.blurEnabled

        Box(Modifier.fillMaxSize()) {
            key(st) {
            Box(
                Modifier
                    .offset { IntOffset(r.left.toInt(), r.top.toInt()) }
                    .size(wDp, hDp)
                    .drawBackdrop(
                        backdrop = handle.backdrop,
                        shape = { RoundedCornerShape(radiusDp) },
                        effects = {
                            colorControls(
                                if (glass) st.brightness else 0f,
                                if (glass) st.contrast else 1f,
                                if (glass) st.saturation else 1f,
                            )
                            if (blurOn) blur(st.blurDp.dp.toPx())
                            if (glass) lens(st.lensDp.dp.toPx() * 0.5f, st.lensDp.dp.toPx() * 0.5f)
                        },
                        highlight = {
                            val rim = if (handle.darkTheme.value) 0.3f else 1f
                            if (glass) Highlight.Default.copy(alpha = rim)
                            else Highlight.Default.copy(alpha = 0f)
                        },
                        shadow = {
                            Shadow(alpha = if (glass) 0.45f else 0f)
                        },
                        innerShadow = {
                            InnerShadow(radius = 7f.dp, alpha = if (glass) 0.5f else 0f)
                        },
                        onDrawSurface = { drawRect(container) },
                    ),
            )
            }
        }
    }
}