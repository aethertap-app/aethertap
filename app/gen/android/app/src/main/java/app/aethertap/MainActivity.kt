package app.aethertap

import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlin.math.ceil
import kotlin.math.roundToInt

/** How much room Android's own areas take at the screen's edges, in the page's px. */
data class Edges(
  val top: Int,
  val bottom: Int,
  val keyboard: Boolean,
  val hole: Hole?,
) {
  /** The camera cutout's left and right at the top of the screen. Only the pages of a server on 0.0.2 or older
   * read it, and they fail without it. */
  data class Hole(val left: Int, val right: Int)
}

/** Device pixels as the page's px, rounded up, so the page never sits a pixel inside an area. */
internal fun cssPixels(px: Int, density: Float): Int = ceil(px / density).toInt()

class MainActivity : TauriActivity() {
  private var whole = false
  private var page: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    page = webView
  }

  // The screen's edges as the last insets said them, and null until the first insets arrive.
  @Volatile
  var edges: Edges? = null
    private set

  /** Runs when the screen's edges change, so the state goes to the page again with them. */
  @Volatile
  var edgesChanged: (() -> Unit)? = null

  /** Whether the page has the whole screen, as the game table does. */
  fun wholeScreen(on: Boolean) {
    whole = on
    findViewById<View>(android.R.id.content).requestApplyInsets()
  }

  /** Hides the status bar so the page reaches the top edge; a swipe shows it for a moment and it
   * hides again by itself. Android can bring it back after a dialog, the share sheet or the camera,
   * so this runs again whenever the window gets its focus back. */
  private fun hideStatusBar() {
    val bars = WindowCompat.getInsetsController(window, window.decorView)
    bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    bars.hide(WindowInsetsCompat.Type.statusBars())
  }

  /** Dark icons on the light look, light on the dark one, and the window in the page's own colour,
   * so both follow the look whenever the configuration changes it. */
  private fun followLook() {
    val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
      Configuration.UI_MODE_NIGHT_YES
    val bars = WindowCompat.getInsetsController(window, window.decorView)
    bars.isAppearanceLightStatusBars = !night
    bars.isAppearanceLightNavigationBars = !night
    window.setBackgroundDrawable(ColorDrawable(getColor(R.color.ground)))
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // The bars' icons and the window's colour follow the look, at start and on every change.
    followLook()
    // The page reaches the bottom edge and keeps clear of Android's areas with the state's edges;
    // only the sides stay padded, and the keyboard lifts the page while it is open, at the table
    // too, so what is typed on a tile at the bottom is not hidden under it.
    ViewCompat.setOnApplyWindowInsetsListener(findViewById<View>(android.R.id.content)) { view, insets ->
      val keyboard = insets.isVisible(WindowInsetsCompat.Type.ime())
      val sides = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      val bottom = if (keyboard) insets.getInsets(WindowInsetsCompat.Type.ime()).bottom else 0
      if (whole) view.setPadding(0, 0, 0, bottom) else view.setPadding(sides.left, 0, sides.right, bottom)
      reportEdges(insets, keyboard)
      WindowInsetsCompat.CONSUMED
    }
    // The page's own colour shows where the navigation bar is, not Android's grey veil.
    window.isNavigationBarContrastEnforced = false
    hideStatusBar()
    // A tap that opened the app from closed: its path goes to the page through the state. Recents
    // and a made-again activity bring the same intent back, so only a fresh intent's path goes on.
    if (savedInstanceState == null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
      takeOpen(intent)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // A tap while the app runs, behind or open: singleTask brings it here.
    takeOpen(intent)
  }

  /** The tap's path goes on only when the page may open it: the activity is exported, so any value
   * in an intent may arrive. */
  private fun takeOpen(intent: Intent) {
    val path = openPathOf(intent.getStringExtra(OPEN_EXTRA)) ?: return
    (applicationContext as AethertapApp).keeper.opened(path)
  }

  /** Holds the screen's edges for the page, and tells the bridge when they changed. */
  private fun reportEdges(insets: WindowInsetsCompat, keyboard: Boolean) {
    val density = resources.displayMetrics.density
    val measured = Edges(
      top = cssPixels(insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.statusBars()).top, density),
      bottom = if (keyboard) 0
      else cssPixels(insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom, density),
      keyboard = keyboard,
      // The camera cutout at the top of the screen is the bounding rect touching the top edge;
      // turned sideways the notch sits at a side, and then there is no hole to tell.
      hole = insets.displayCutout?.boundingRects?.firstOrNull { it.top == 0 }?.let { rect ->
        Edges.Hole(cssPixels(rect.left, density), cssPixels(rect.right, density))
      },
    )
    if (measured == edges) return
    edges = measured
    edgesChanged?.invoke()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) hideStatusBar()
  }

  // The activity handles these itself, so a change of look or of the font size arrives here and not
  // as a restart; the page takes the font size by itself only when it is made.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    followLook()
    page?.settings?.textZoom = (newConfig.fontScale * 100).roundToInt()
  }
}
