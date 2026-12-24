package app.aethertap

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.RoundedCorner
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import org.json.JSONObject

/** How often the state may go to the page at its most: ten times a second. */
private const val THROTTLE_MS = 100L

@TauriPlugin
class Bridge(activity: Activity) : Plugin(activity) {

  private val act = activity
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private var view: WebView? = null

  // The state on its way: the last one held, and the job that sends it when the moment comes.
  private var latest: JSONObject? = null
  private var flush: Job? = null
  private var lastSent = 0L

  /** Whether the page has reached the app once. A tap that opened the app from closed arrives
   * before the page's scripts run; its opening waits for the page, then goes once. */
  private var pageSeen = false

  // What goes on once the notification permission has been asked for, whatever the answer.
  private var afterPermission: (() -> Unit)? = null

  private val app: AethertapApp
    get() = act.applicationContext as AethertapApp

  private val keeper: Keeper
    get() = app.keeper

  override fun load(webView: WebView) {
    view = webView
    // The page keeps clear of Android's areas with the state's edges; when they change, the state
    // goes to the page again.
    (act as? MainActivity)?.edgesChanged = { offerState(keeper.state.value) }
    scope.launch {
      keeper.state.collect { offerState(it) }
    }
    // The plugin loads after the activity first resumed, so the watch for the server starts here too.
    keeper.onForeground(true)
    // Back asks the page what is open on top and lets it close that; the page answers with what it
    // closed, and a page without the answer leaves Back to the handler Tauri added before this one.
    act.runOnUiThread {
      val host = act as AppCompatActivity
      val dispatcher = host.onBackPressedDispatcher
      dispatcher.addCallback(
        host,
        object : OnBackPressedCallback(true) {
          override fun handleOnBackPressed() {
            webView.evaluateJavascript("!!(window.aethertapBack && window.aethertapBack())") { answer ->
              if (answer == "true") return@evaluateJavascript
              isEnabled = false
              dispatcher.onBackPressed()
              isEnabled = true
            }
          }
        },
      )
    }
  }

  override fun onResume(activity: AppCompatActivity) {
    keeper.onForeground(true)
  }

  override fun onPause(activity: AppCompatActivity) {
    keeper.onForeground(false)
  }

  override fun onDestroy(activity: AppCompatActivity) {
    scope.cancel()
  }

  /** Collects the keeper's state and sends every change, at most ten times a second, always the
   * last one. */
  private fun offerState(state: JSONObject) {
    latest = state
    val wait = THROTTLE_MS - (SystemClock.uptimeMillis() - lastSent)
    if (wait <= 0) {
      sendState()
    } else if (flush?.isActive != true) {
      flush = scope.launch {
        delay(wait)
        sendState()
      }
    }
  }

  private fun sendState() {
    lastSent = SystemClock.uptimeMillis()
    flush?.cancel()
    flush = null
    val state = latest ?: return
    trigger("state", delivery(state))
  }

  /** A state as it goes to the page: the screen's edges, the app's version, the refusal said once,
   * and the opening, once the page has reached the app. */
  private fun delivery(state: JSONObject): JSObject {
    val json = JSObject(state.toString())
    (act as? MainActivity)?.edges?.let { json.put("edges", it.asJs()) }
    // The installed package's versionName: the page tells an older app from this one by it.
    json.put("version", BuildConfig.VERSION_NAME)
    keeper.takeRefused()
    if (pageSeen) keeper.takeOpen()
    return json
  }

  /** The screen's edges as the page reads them. */
  private fun Edges.asJs(): JSObject {
    val hole = hole?.let { JSObject().apply { put("left", it.left); put("right", it.right) } }
    return JSObject().apply {
      put("top", top)
      put("bottom", bottom)
      put("keyboard", keyboard)
      put("hole", hole ?: JSONObject.NULL)
    }
  }

  private fun work(invoke: Invoke, block: suspend () -> JSObject?) {
    scope.launch {
      try {
        invoke.resolve(block())
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Exception) {
        invoke.reject(errorText(error))
      }
    }
  }

  /** A view or share action on the main thread; the page hears the words of what went wrong. */
  private fun show(invoke: Invoke, without: String, block: () -> Unit) {
    scope.launch(Dispatchers.Main) {
      try {
        block()
        invoke.resolve()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (missing: ActivityNotFoundException) {
        invoke.reject(without)
      } catch (error: Exception) {
        invoke.reject(errorText(error))
      }
    }
  }

  // The page's commands.

  /** The linking `read`, called by Rust for every answer the window shows; never by the page. */
  @Command
  fun read(invoke: Invoke) {
    val path = invoke.getArgs().getString("path")
    scope.launch {
      try {
        val read = keeper.read(path)
        invoke.resolve(
          JSObject().apply {
            put("status", read.status)
            put("type", read.type)
            put("file", read.file)
            put("csp", read.csp)
            // The file lies in the cache folder's read, so Rust deletes it after answering.
            put("once", true)
          },
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Exception) {
        invoke.reject(errorText(error))
      }
    }
  }

  @Command
  fun state(invoke: Invoke) {
    // The page has reached the app: an opening that waited for it may go.
    pageSeen = true
    work(invoke) { delivery(keeper.state.value) }
  }

  @Command
  fun connect(invoke: Invoke) {
    val address = invoke.getArgs().getString("address")
    work(invoke) { delivery(keeper.connect(address)) }
  }

  @Command
  fun disconnect(invoke: Invoke) {
    work(invoke) { delivery(keeper.disconnect()) }
  }

  @Command
  fun call(invoke: Invoke) {
    val args = invoke.getArgs()
    val method = args.getString("method")
    val path = args.getString("path")
    val body = args.getString("body", null)
    work(invoke) {
      val called = keeper.call(method, path, body)
      JSObject().apply {
        put("reached", called.reached)
        called.status?.let { put("status", it) }
        called.body?.let { put("body", it) }
      }
    }
  }

  @Command
  fun kept(invoke: Invoke) {
    val path = invoke.getArgs().getString("path")
    work(invoke) { JSObject().put("body", keeper.kept(path) ?: JSONObject.NULL) }
  }

  @Command
  fun wait(invoke: Invoke) {
    val args = invoke.getArgs()
    val edits = args.optJSONObject("edits")?.let { source ->
      buildMap {
        val names = source.keys()
        while (names.hasNext()) {
          val name = names.next()
          put(name, if (source.isNull(name)) null else source.optString(name))
        }
      }
    }
    work(invoke) {
      delivery(
        keeper.wait(
          args.getString("method"),
          args.getString("path"),
          args.getString("body", null),
          args.getString("about", null),
          args.getString("detail", null),
          args.getString("kind", null),
          args.optLong("at"),
          edits,
        ),
      )
    }
  }

  @Command
  fun send(invoke: Invoke) {
    work(invoke) { delivery(keeper.send()) }
  }

  /** Asks for the notification permission first on Android 13 and up, and goes on whatever the
   * answer is. The [answer], when given, is what the command answers with, after the block. */
  private fun gated(invoke: Invoke, answer: (() -> JSObject?)? = null, block: () -> Unit) {
    val finish = {
      block()
      if (answer == null) invoke.resolve() else invoke.resolve(answer())
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      ContextCompat.checkSelfPermission(act, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    ) {
      finish()
      return
    }
    afterPermission = finish
    val handle = this.handle
    if (handle == null) {
      afterPermission = null
      finish()
    } else {
      handle.requestPermissions(invoke, arrayOf(Manifest.permission.POST_NOTIFICATIONS), "onNotifications")
    }
  }

  @PermissionCallback
  fun onNotifications(invoke: Invoke) {
    val then = afterPermission
    afterPermission = null
    then?.invoke()
  }

  /** Whether Android lets the app tell: below Android 13 the permission is given at install. */
  private fun notified(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      ContextCompat.checkSelfPermission(act, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  @Command
  fun clearPictures(invoke: Invoke) {
    work(invoke) { delivery(keeper.clearPictures()) }
  }

  @Command
  fun haptic(invoke: Invoke) {
    val kind = invoke.getArgs().getString("kind", "tick")
    val constant = if (kind == "press") HapticFeedbackConstants.LONG_PRESS else HapticFeedbackConstants.CLOCK_TICK
    val web = view
    act.runOnUiThread { web?.performHapticFeedback(constant) }
    invoke.resolve()
  }

  /** The look the page asks for: `dark`, `light` or `device`. It is kept and put on, and nothing
   * happens when it is the look already in force. */
  @Command
  fun look(invoke: Invoke) {
    val chosen = lookOf(invoke.getArgs().getString("look"))
    if (chosen == null) {
      invoke.reject("The look must be dark, light or device")
      return
    }
    act.runOnUiThread {
      if (chosen != Look.kept(app)) Look.wear(app, chosen)
      invoke.resolve()
    }
  }

  /** The choice of being told of one kind: turning it on asks the notification permission first,
   * and a refusal leaves the kind off. The worker goes on while a kind is on, and stops when all
   * are off. */
  @Command
  fun notices(invoke: Invoke) {
    val kind = noticeKindOf(invoke.getArgs().getString("kind"))
    if (kind == null) {
      invoke.reject("The kind must be prints or games")
      return
    }
    val on = invoke.getArgs().getBoolean("on")
    val choose = {
      // Refused, the kind stays off.
      Notices.set(app, kind, on && notified())
      if (Notices.on(app).isNotEmpty()) {
        NoticesWork.ensure(app)
      } else {
        NoticesWork.cancel(app)
      }
      // The answer carries the choice just kept, not the one before it.
      keeper.noticesChanged()
    }
    if (!on) {
      choose()
      invoke.resolve(delivery(keeper.state.value))
      return
    }
    gated(invoke, { delivery(keeper.state.value) }) { choose() }
  }

  /** Android's notification settings for this app, where a blocked telling is turned back on. */
  @Command
  fun noticeSettings(invoke: Invoke) {
    show(invoke, "Android's notification settings could not be opened") {
      act.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, act.packageName),
      )
    }
  }

  @Command
  fun table(invoke: Invoke) {
    val on = invoke.getArgs().getBoolean("on")
    act.runOnUiThread {
      val bars = WindowCompat.getInsetsController(act.window, act.window.decorView)
      (act as? MainActivity)?.wholeScreen(on)
      if (on) {
        bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bars.hide(WindowInsetsCompat.Type.systemBars())
        act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        // Only the bottom comes back; the status bar stays hidden on every page.
        bars.show(WindowInsetsCompat.Type.navigationBars())
        act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
      invoke.resolve(JSObject().put("corners", screenCorners()))
    }
  }

  /** The screen's corner radii in the page's px, top left then clockwise; 0 where it is square or Android
   * does not say (before Android 12). */
  private fun screenCorners(): JSArray {
    val radii = JSArray()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      repeat(4) { radii.put(0.0) }
      return radii
    }
    val insets = act.window.decorView.rootWindowInsets
    val density = act.resources.displayMetrics.density
    for (position in listOf(
      RoundedCorner.POSITION_TOP_LEFT, RoundedCorner.POSITION_TOP_RIGHT,
      RoundedCorner.POSITION_BOTTOM_RIGHT, RoundedCorner.POSITION_BOTTOM_LEFT,
    )) {
      radii.put(((insets?.getRoundedCorner(position)?.radius ?: 0) / density).toDouble())
    }
    return radii
  }

  @Command
  fun savePicture(invoke: Invoke) {
    val args = invoke.getArgs()
    work(invoke) {
      Sharing.savePicture(act, args.getString("name"), args.getString("data"))
      null
    }
  }

  @Command
  fun sendPicture(invoke: Invoke) {
    val args = invoke.getArgs()
    val name = args.getString("name")
    val data = args.getString("data")
    val text = args.getString("text", null)
    scope.launch {
      val file = try {
        Sharing.picture(act, name, data)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Exception) {
        invoke.reject(errorText(error))
        return@launch
      }
      show(invoke, "No app on this device can share the deck picture") { Sharing.sharePicture(act, file, text) }
    }
  }

  @Command
  fun sendText(invoke: Invoke) {
    val text = invoke.getArgs().getString("text")
    show(invoke, "No app on this device can share the deck code") { Sharing.sendText(act, text) }
  }

  @Command
  fun open(invoke: Invoke) {
    val url = invoke.getArgs().getString("url")
    show(invoke, "No app on this device can open this link") { Sharing.open(act, url) }
  }
}
