package run.hundredfold.shell

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import run.hundredfold.shell.voice.VoiceBridge
import run.hundredfold.shell.voice.VoiceNative

class MainActivity : TauriActivity() {
  private var voiceBridge: VoiceBridge? = null
  private var webView: WebView? = null
  private val handler = Handler(Looper.getMainLooper())
  private var shownTheme: PageTheme? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    // Transparent bars: the strips behind them are painted to match the page (see PageTheme),
    // so the system must not lay its own scrim over the navigation bar.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    // Before the plugin that reads links sees the intent: an old link must not be followed again.
    if (isReplayedLaunch(savedInstanceState != null, intent?.flags ?: 0)) intent?.data = null
    super.onCreate(savedInstanceState)
    // How Rust hands an address to a browser (see src/android_browser.rs).
    BrowserHandOff(applicationContext).register()
    showTheme(PageTheme.DARK)
    keepContentClearOfSystemBars()
    // Native voice mode: Rust drives audio through this bridge (see src/android.rs).
    voiceBridge = VoiceBridge(this).also { VoiceNative.nativeRegister(it) }
    // TauriActivity turns off the wrapper's own Back handling, so handle it here: step
    // back through the page's history, and at the root move the task to the background
    // instead of finishing the activity (which aborts the process; see BackAction).
    // This also keeps a running voice session alive, since the process survives.
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val page = webView
          when (backAction(page?.canGoBack() == true)) {
            BackAction.PAGE_BACK -> page?.goBack()
            BackAction.MOVE_TO_BACKGROUND -> moveTaskToBack(true)
          }
        }
      },
    )
  }

  override fun onNewIntent(intent: Intent) {
    // The plugin that reads links loads after the activity exists, and reads the activity's intent then. A link that
    // arrives before that, as one does that reopens the app after its process was killed, is lost unless it is it.
    setIntent(intent)
    super.onNewIntent(intent)
  }

  /**
   * The activity draws edge to edge, which would put the WebView under the status bar, the
   * navigation bar and the keyboard (see contentPadding). Pad the window's content view by
   * those so the WebView is only as large as the usable area: `innerHeight` shrinks to match
   * and bottom-pinned controls sit above the navigation bar. What is handled here is consumed,
   * so the WebView does not report it to the page a second time as a safe-area inset.
   */
  private fun keepContentClearOfSystemBars() {
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars =
        insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      val pad = contentPadding(bars.toEdges(), keyboard.toEdges())
      view.setPadding(pad.left, pad.top, pad.right, pad.bottom)
      WindowInsetsCompat.Builder(insets)
        .setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
        .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
        .setDisplayCutout(null)
        .build()
    }
    ViewCompat.requestApplyInsets(content)
  }

  private fun Insets.toEdges() = Edges(left, top, right, bottom)

  /** Paints the strips behind the system bars with the page's backdrop, and picks icon contrast. */
  private fun showTheme(theme: PageTheme) {
    if (theme == shownTheme) return
    shownTheme = theme
    window.setBackgroundDrawable(
      GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(theme.top, theme.bottom)),
    )
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = theme.lightBars
      isAppearanceLightNavigationBars = theme.lightBars
    }
  }

  // The page can switch between its dark and light themes at any time and has no way to tell
  // the shell, so look at it once a moment while the app is in front.
  private val themeWatch =
    object : Runnable {
      override fun run() {
        webView?.evaluateJavascript("document.documentElement.dataset.theme") { value ->
          pageTheme(value)?.let(::showTheme)
        }
        handler.postDelayed(this, THEME_WATCH_MS)
      }
    }

  override fun onResume() {
    super.onResume()
    handler.post(themeWatch)
  }

  override fun onPause() {
    handler.removeCallbacks(themeWatch)
    super.onPause()
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
  }

  private companion object {
    const val THEME_WATCH_MS = 1000L
  }
}
