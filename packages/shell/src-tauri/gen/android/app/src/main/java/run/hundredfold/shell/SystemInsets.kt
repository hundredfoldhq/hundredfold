package run.hundredfold.shell

/** One distance per screen edge, in pixels. */
data class Edges(val left: Int, val top: Int, val right: Int, val bottom: Int) {
  companion object {
    val NONE = Edges(0, 0, 0, 0)
  }
}

/**
 * How far the web content must stay clear of the screen edges.
 *
 * The activity draws edge to edge, so the WebView would span the whole screen, including
 * the area under the status bar, the navigation bar (three buttons at the bottom or on a
 * side, or the gesture handle) and the on-screen keyboard. Anything pinned to the bottom of
 * the viewport would then sit under the navigation bar, out of reach of a tap. The page
 * cannot pad for this itself: Chromium reports display cutouts through
 * `env(safe-area-inset-*)`, never the system bars, and it reports nothing at all once the
 * WebView no longer fills the window.
 *
 * So the shell sizes the WebView to the usable area instead: the system bars and cutout on
 * every edge, and at the bottom the larger of those and the keyboard (the keyboard's inset
 * runs from the screen bottom and already includes the navigation bar).
 */
fun contentPadding(systemBars: Edges, ime: Edges): Edges =
  systemBars.copy(bottom = maxOf(systemBars.bottom, ime.bottom))
