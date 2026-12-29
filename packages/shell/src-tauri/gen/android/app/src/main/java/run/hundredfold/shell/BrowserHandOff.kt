package run.hundredfold.shell

import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * Hands an address to a browser for the Rust side (src/android_browser.rs). This app handles links to its
 * gateway's host, so a plain VIEW intent for one would come straight back to it: the selector is what Android
 * resolves instead, and only a browser matches an `https` address with no host.
 */
class BrowserHandOff(private val context: Context) {
  /** Gives Rust this object to call. */
  external fun register()

  /** False when no browser took it. */
  fun open(url: String): Boolean =
    try {
      context.startActivity(browserIntent(url))
      true
    } catch (_: RuntimeException) {
      // Not logged: the message quotes the address.
      false
    }

  private fun browserIntent(url: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
      addCategory(Intent.CATEGORY_BROWSABLE)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      selector =
        Intent(Intent.ACTION_VIEW)
          .addCategory(Intent.CATEGORY_BROWSABLE)
          .setData(Uri.fromParts("https", "", null))
    }
}
