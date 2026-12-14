package run.hundredfold.shell

/**
 * The page's colour scheme. The page paints its own backdrop (a vertical gradient with glows),
 * so the strips of window the WebView does not cover, behind the status bar and the navigation
 * bar, are painted with that gradient's end colours to read as part of the page.
 */
enum class PageTheme(
  /** Backdrop colour at the top edge of the page, as 0xAARRGGBB. */
  val top: Int,
  /** Backdrop colour at the bottom edge of the page, as 0xAARRGGBB. */
  val bottom: Int,
  /** Whether system bar icons must be dark to read on this backdrop. */
  val lightBars: Boolean,
) {
  DARK(top = 0xFF07111E.toInt(), bottom = 0xFF0A1728.toInt(), lightBars = false),
  LIGHT(top = 0xFFEAF5FE.toInt(), bottom = 0xFFD9E9F7.toInt(), lightBars = true),
}

/**
 * Reads the result of `document.documentElement.dataset.theme` as `evaluateJavascript` hands
 * it over: a JSON string literal, or `null` while the page has not set a theme. Anything that
 * is not recognisably the light theme is dark, which is also the app's default.
 */
fun pageTheme(evaluated: String?): PageTheme? {
  val value = evaluated?.trim()?.removeSurrounding("\"") ?: return null
  return when (value) {
    "", "null", "undefined" -> null
    "light" -> PageTheme.LIGHT
    else -> PageTheme.DARK
  }
}
