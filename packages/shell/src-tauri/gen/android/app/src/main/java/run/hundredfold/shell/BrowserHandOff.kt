package run.hundredfold.shell

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri

/**
 * Hands an address outside the app for the Rust side (src/android_browser.rs). It goes to whatever the phone opens it
 * with, except one this app handles, a link to its gateway's host: a plain VIEW intent would bring that straight back,
 * so it is sent to a browser.
 */
class BrowserHandOff(private val context: Context) {
  /** Gives Rust this object to call. */
  external fun register()

  /** False when nothing took it. */
  fun open(url: String): Boolean =
    try {
      val view = viewIntent(url)
      if (comesBackHere(view)) view.selector = anyBrowser()
      context.startActivity(view)
      true
    } catch (_: RuntimeException) {
      // Not logged: the message quotes the address.
      false
    }

  private fun viewIntent(url: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(url))
      .addCategory(Intent.CATEGORY_BROWSABLE)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  /** Whether this app is among those Android would offer the address to: before Android 12 the person may be asked. */
  private fun comesBackHere(view: Intent): Boolean =
    context.packageManager
      .queryIntentActivities(view, PackageManager.MATCH_DEFAULT_ONLY)
      .any { it.activityInfo.packageName == context.packageName }

  /** What Android resolves in place of the address: only a browser matches an `https` address with no host. */
  private fun anyBrowser(): Intent =
    Intent(Intent.ACTION_VIEW)
      .addCategory(Intent.CATEGORY_BROWSABLE)
      .setData(Uri.fromParts("https", "", null))
}
