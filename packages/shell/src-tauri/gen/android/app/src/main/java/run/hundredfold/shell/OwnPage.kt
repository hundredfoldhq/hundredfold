package run.hundredfold.shell

import android.webkit.WebView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.concurrent.Executors

/**
 * Keeps the shell's scripts and its IPC to the shell's own page (docs/internals/app-frames.md).
 *
 * The page holds custom apps, each in a frame with an origin of its own. The generated web view would give every
 * frame what the page has: it adds the shell's scripts, with the bridge and the IPC key, for any origin, and a
 * JavaScript interface is put in every frame whatever its origin. `src-tauri/.cargo/config.toml` has the generated
 * class call this instead, which names the one origin that may have them.
 */
object OwnPage {
  /** Where the shell's pages are served from. A sandboxed frame of one of them has another origin, which matches nothing. */
  const val ORIGIN = "http://tauri.localhost"

  private val origins = setOf(ORIGIN)

  /** The IPC calls, off the main thread and in order, as a JavaScript interface's are. */
  private val calls = Executors.newSingleThreadExecutor { Thread(it, "shell-ipc") }

  fun addScript(view: WebView, script: String) = WebViewCompat.addDocumentStartJavaScript(view, script, origins)

  /** Adds `window.<name>` to the shell's own page, and hears it from the top frame alone. */
  fun listen(view: WebView, name: String, listener: WebViewCompat.WebMessageListener) =
    WebViewCompat.addWebMessageListener(view, name, origins) { source, message, origin, isMainFrame, reply ->
      if (isMainFrame) listener.onPostMessage(source, message, origin, isMainFrame, reply)
    }

  /**
   * Gives the page `window.ipc` as a message listener. A web view too old for one has the JavaScript interface as
   * before, and there the bridge offers no app frames (`APP_FRAME_ENTRY` in lib.rs), so there is no frame to reach it.
   */
  fun bindIpc(view: WebView, name: String, ipc: Ipc): Boolean {
    val scoped =
      WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
    if (!scoped) return false
    listen(view, name) { _, message, _, _, _ ->
      if (message.type != WebMessageCompat.TYPE_STRING) return@listen
      val call = message.data
      calls.execute { ipc.postMessage(call) }
    }
    return true
  }
}
