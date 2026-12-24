package app.aethertap

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.edit

/** The look the word names, kept as it came; null when the word is not dark, light or device. */
internal fun lookOf(word: String?): String? = when (word) {
    "dark", "light", "device" -> word
    else -> null
}

/** Where the look is kept, and where it is put on. */
object Look {
    private const val FILE = "look"
    private const val KEY = "look"

    /** The look kept; `device` when none was ever chosen. */
    fun kept(context: Context): String =
        lookOf(context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(KEY, null))
            ?: "device"

    /** Keeps the word and puts the look on. Android 12 and up keep it themselves, the launch
     * screen included; Android 10 and 11 are told through AppCompatDelegate, which wants the main
     * thread. */
    fun wear(context: Context, look: String) {
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit { putString(KEY, look) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = context.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
            manager.setApplicationNightMode(
                when (look) {
                    "dark" -> UiModeManager.MODE_NIGHT_YES
                    "light" -> UiModeManager.MODE_NIGHT_NO
                    else -> UiModeManager.MODE_NIGHT_AUTO
                },
            )
        } else {
            AppCompatDelegate.setDefaultNightMode(
                when (look) {
                    "dark" -> AppCompatDelegate.MODE_NIGHT_YES
                    "light" -> AppCompatDelegate.MODE_NIGHT_NO
                    else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
                },
            )
        }
    }
}