package app.aethertap

import android.app.Application
import android.os.Build

/** The app, with one [Keeper] for everything: the session, the kept answers and the waiting changes. */
class AethertapApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Android 12 and up keep the look themselves and apply it before the first window; below
        // it AppCompatDelegate has to be told here, before any window is drawn, so none flashes.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            Look.wear(this, Look.kept(this))
        }
        // A kind on: the check goes on every fifteen minutes from here, kept and not restarted.
        if (Notices.on(this).isNotEmpty()) {
            NoticesWork.ensure(this)
        }
    }

    val vault: Vault by lazy { Vault(this) }

    val keeper: Keeper by lazy {
        Keeper(
            api = Api(vault),
            store = SqlStore(this),
            cache = cacheDir,
            files = filesDir,
            bundled = { name -> runCatching { assets.open(name) }.getOrNull() },
            later = { SendLater.ask(this) },
            notices = { Notices.state(this) },
            device = "${Build.MANUFACTURER.replaceFirstChar(Char::uppercase)} ${Build.MODEL}",
        )
    }
}