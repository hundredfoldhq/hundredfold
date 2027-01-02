package run.hundredfold.shell

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ActionMode
import android.view.View
import android.webkit.WebView
import androidx.activity.BackEventCompat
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
  private var backCallback: OnBackPressedCallback? = null
  private var inBackGesture = false
  private var selectionMenu: ActionMode? = null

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
    // TauriActivity turns off the wrapper's own Back handling, so handle it here.
    backCallback = backCallback().also { onBackPressedDispatcher.addCallback(this, it) }
  }

  /**
   * Tauri's app plugin has a Back callback of its own, added after ours and enabled while the web view can
   * go back: it would take the gesture and step the history without the page ever being asked. The one added
   * last wins, so put ours back on top whenever that one is enabled. Not during a gesture, which is already
   * ours and which removing the callback would cancel.
   */
  override fun onWebViewHistoryChanged(webView: WebView) {
    super.onWebViewHistoryChanged(webView)
    takeBackFirst.run()
  }

  // Also run once a gesture has ended, for history that changed during it. Posted there, as a callback
  // must not be removed from inside one of its own calls.
  private val takeBackFirst =
    Runnable {
      val callback = backCallback ?: return@Runnable
      if (inBackGesture || webView?.canGoBack() != true) return@Runnable
      callback.remove()
      onBackPressedDispatcher.addCallback(this, callback)
    }

  // The toolbar over selected text. Back closes it first: with `enableOnBackInvokedCallback` the
  // system no longer does that by itself.
  override fun onActionModeStarted(mode: ActionMode) {
    super.onActionModeStarted(mode)
    selectionMenu = mode
  }

  override fun onActionModeFinished(mode: ActionMode) {
    super.onActionModeFinished(mode)
    if (selectionMenu === mode) selectionMenu = null
  }

  /**
   * The page is shown a Back gesture as it happens and is asked first (see BackRelay). What it does not
   * take steps back through its history, and at the root moves the task to the background instead of
   * finishing the activity (which aborts the process; see BackAction). This also keeps a running voice
   * session alive, since the process survives.
   *
   * The system reports the gesture's start, progress and cancel from Android 14 with the manifest's
   * `enableOnBackInvokedCallback`; before that only the Back itself arrives.
   */
  private fun backCallback(): OnBackPressedCallback {
    val relay = BackRelay(backHost)
    return object : OnBackPressedCallback(true) {
      override fun handleOnBackStarted(backEvent: BackEventCompat) {
        Log.i(BACK_TAG, "started ${describe(backEvent)}")
        inBackGesture = true
        // Nothing of the page's slides for a Back that will close the selection.
        if (selectionMenu == null) relay.started(backEdge(backEvent.swipeEdge))
      }

      override fun handleOnBackProgressed(backEvent: BackEventCompat) {
        if (Log.isLoggable(BACK_TAG, Log.DEBUG)) Log.d(BACK_TAG, "progressed ${describe(backEvent)}")
        relay.progressed(backEvent.progress, cssXOf(backEvent))
      }

      override fun handleOnBackCancelled() {
        Log.i(BACK_TAG, "cancelled")
        inBackGesture = false
        relay.cancelled()
        handler.post(takeBackFirst)
      }

      override fun handleOnBackPressed() {
        Log.i(BACK_TAG, "pressed")
        inBackGesture = false
        handler.post(takeBackFirst)
        val menu = selectionMenu
        if (menu == null) {
          relay.committed()
        } else {
          // A toolbar that opened during the gesture: what the page had begun to slide goes back.
          relay.cancelled()
          menu.finish()
        }
      }
    }
  }

  private fun describe(event: BackEventCompat) =
    "edge=${event.swipeEdge} x=${event.touchX} y=${event.touchY} progress=${event.progress}"

  private fun cssXOf(event: BackEventCompat): Float {
    val origin = IntArray(2)
    webView?.getLocationInWindow(origin)
    val density = resources.displayMetrics.density
    return cssX(event.touchX, event.touchY, origin[0], density, backEdge(event.swipeEdge))
  }

  private val backHost =
    object : BackHost {
      override fun evaluate(script: String, answer: (String?) -> Unit) {
        val page = webView
        if (page == null) answer(null) else page.evaluateJavascript(script) { answer(it) }
      }

      override fun nextFrame(task: Runnable) {
        window.decorView.postOnAnimation(task)
      }

      override fun later(millis: Long, task: Runnable) {
        handler.postDelayed(task, millis)
      }

      override fun forget(task: Runnable) {
        window.decorView.removeCallbacks(task)
        handler.removeCallbacks(task)
      }

      override fun fallBack() {
        val page = webView
        val action = backAction(page?.canGoBack() == true)
        log("fell back: $action")
        when (action) {
          BackAction.PAGE_BACK -> page?.goBack()
          BackAction.MOVE_TO_BACKGROUND -> moveTaskToBack(true)
        }
      }

      override fun log(line: String) {
        Log.i(BACK_TAG, line)
      }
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
    const val BACK_TAG = "HundredfoldBack"
  }
}
