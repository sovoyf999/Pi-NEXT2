package dev.pidesktop

import android.content.Context
import org.json.JSONObject

/** User-tunable parameters of the official LiquidBottomTabs material. */
data class DockStyle(
    var brightness: Float = 0f,
    var contrast: Float = 1f,
    var saturation: Float = 1.5f,
    var blurDp: Float = 8f,
    var lensDp: Float = 24f,
    var tintColor: Int = 0xFF121212.toInt(),
    var tintAlpha: Float = 0.4f,
    var accentColor: Int = 0xFF0091FF.toInt(),
    var iconSize: Float = 24f,
    var labelSize: Float = 11f,
    var floating: Boolean = true,
    var glassEnabled: Boolean = true,
    var blurEnabled: Boolean = true,
    var autoColors: Boolean = true,
) {
    fun toJson(): String {
        val o = JSONObject()
        o.put("brightness", brightness)
        o.put("contrast", contrast)
        o.put("saturation", saturation)
        o.put("blur", blurDp)
        o.put("lens", lensDp)
        o.put("tintColor", tintColor)
        o.put("tintAlpha", tintAlpha)
        o.put("accentColor", accentColor)
        o.put("iconSize", iconSize)
        o.put("labelSize", labelSize)
        o.put("floating", floating)
        o.put("glassEnabled", glassEnabled)
        o.put("blurEnabled", blurEnabled)
        o.put("autoColors", autoColors)
        return o.toString()
    }

    fun apply(key: String, value: Any) {
        val f = (value as? Number)?.toFloat() ?: 0f
        val i = (value as? Number)?.toInt() ?: 0
        val b = when (value) {
            is Boolean -> value
            is Number -> value.toInt() != 0
            else -> false
        }
        when (key) {
            "brightness" -> brightness = f.coerceIn(-1f, 1f)
            "contrast" -> contrast = f.coerceIn(0f, 2f)
            "saturation" -> saturation = f.coerceIn(0f, 3f)
            "blur" -> blurDp = f.coerceIn(0f, 20f)
            "lens" -> lensDp = f.coerceIn(0f, 40f)
            "tintColor" -> { tintColor = i; autoColors = false }
            "tintAlpha" -> tintAlpha = f.coerceIn(0f, 1f)
            "accentColor" -> { accentColor = i; autoColors = false }
            "iconSize" -> iconSize = f.coerceIn(16f, 40f)
            "labelSize" -> labelSize = f.coerceIn(8f, 18f)
            "floating" -> floating = b
            "glassEnabled" -> glassEnabled = b
            "blurEnabled" -> blurEnabled = b
        }
    }

    companion object {
        fun default(ctx: Context): DockStyle {
            val night = (ctx.resources.configuration.uiMode and
                android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                android.content.res.Configuration.UI_MODE_NIGHT_YES
            return if (night) {
                DockStyle(tintColor = 0xFF121212.toInt(), accentColor = 0xFF0091FF.toInt())
            } else {
                DockStyle(tintColor = 0xFFFAFAFA.toInt(), accentColor = 0xFF0088FF.toInt())
            }
        }

        fun preset(ctx: Context, name: String): DockStyle {
            val s = default(ctx)
            when (name) {
                "clear" -> {
                    s.blurDp = 12f; s.lensDp = 28f
                    s.saturation = 1.4f; s.tintAlpha = 0.25f
                }
                "soft" -> {
                    s.blurDp = 8f; s.lensDp = 20f
                    s.saturation = 1.2f; s.tintAlpha = 0.5f
                }
            }
            return s
        }

        fun fromJson(raw: String?): DockStyle? {
            if (raw.isNullOrBlank()) return null
            try {
                val o = JSONObject(raw)
                val d = DockStyle()
                d.brightness = o.optDouble("brightness", d.brightness.toDouble()).toFloat()
                d.contrast = o.optDouble("contrast", d.contrast.toDouble()).toFloat()
                d.saturation = o.optDouble("saturation", d.saturation.toDouble()).toFloat()
                d.blurDp = o.optDouble("blur", d.blurDp.toDouble()).toFloat()
                d.lensDp = o.optDouble("lens", d.lensDp.toDouble()).toFloat()
                d.tintColor = o.optInt("tintColor", d.tintColor)
                d.tintAlpha = o.optDouble("tintAlpha", d.tintAlpha.toDouble()).toFloat()
                d.accentColor = o.optInt("accentColor", d.accentColor)
                d.iconSize = o.optDouble("iconSize", d.iconSize.toDouble()).toFloat()
                d.labelSize = o.optDouble("labelSize", d.labelSize.toDouble()).toFloat()
                d.floating = o.optBoolean("floating", d.floating)
                d.glassEnabled = o.optBoolean("glassEnabled", d.glassEnabled)
                d.blurEnabled = o.optBoolean("blurEnabled", d.blurEnabled)
                d.autoColors = o.optBoolean("autoColors", d.autoColors)
                return d
            } catch (_: Throwable) {
                return null
            }
        }
    }
}

object DockStore {
    private const val PREFS = "pi_dock"
    private const val KEY = "style"

    fun load(ctx: Context): DockStyle {
        val raw = try {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        } catch (_: Throwable) {
            null
        }
        return DockStyle.fromJson(raw) ?: DockStyle.default(ctx)
    }

    fun save(ctx: Context, style: DockStyle) {
        try {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY, style.toJson()).apply()
        } catch (_: Throwable) {
        }
    }
}
