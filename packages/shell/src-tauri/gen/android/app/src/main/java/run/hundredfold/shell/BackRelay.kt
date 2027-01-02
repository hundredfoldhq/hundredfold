package run.hundredfold.shell

/** The edge a Back gesture came from, as the page is told it. */
enum class BackEdge(val page: String) {
  LEFT("left"),
  RIGHT("right"),
}

/** What the relay needs of the activity, so its decisions can be tested without a web view. */
interface BackHost {
  /** Runs [script] in the page. [answer] gets its JSON result later, and perhaps never. */
  fun evaluate(script: String, answer: (String?) -> Unit)

  /** Runs [task] once, with the next frame. */
  fun nextFrame(task: Runnable)

  /** Runs [task] once, [millis] from now. */
  fun later(millis: Long, task: Runnable)

  /** Forgets a task that has not run yet. */
  fun forget(task: Runnable)

  /** What Back does when the page does not take it. */
  fun fallBack()

  fun log(line: String)
}

/** How long the activity waits for each of the page's two answers on Back. */
const val PAGE_ANSWER_WAIT_MS = 1000L

private const val PAGE = "window.__HUNDREDFOLD_BACK__"

fun startScript(edge: BackEdge): String =
  "(function(){var b=$PAGE;return !!b&&b.start(\"${edge.page}\")===true})()"

/** [x] is in CSS pixels, and NaN with no finger: both read as JavaScript numbers. */
fun progressScript(fraction: Float, x: Float): String = "$PAGE&&$PAGE.progress($fraction,$x)"

fun cancelScript(): String = "$PAGE&&$PAGE.cancel()"

/** Asks only whether the page is there to take a Back: it does nothing. */
fun readyScript(): String = "!!$PAGE"

fun commitScript(): String = "(function(){var b=$PAGE;return !!b&&b.commit()===true})()"

/** The gesture's edge. Null for a Back with none (`BackEvent.EDGE_NONE`, from Android 16). */
fun backEdge(swipeEdge: Int): BackEdge? =
  when (swipeEdge) {
    0 -> BackEdge.LEFT // BackEventCompat.EDGE_LEFT
    1 -> BackEdge.RIGHT // BackEventCompat.EDGE_RIGHT
    else -> null
  }

/**
 * The finger's place across the web view in CSS pixels, or NaN with no finger. Android 14 reports a press
 * of a Back key or button as a gesture from the left edge at (0, 0), where no swipe can begin.
 */
fun cssX(touchX: Float, touchY: Float, viewLeft: Int, density: Float, edge: BackEdge?): Float =
  if (edge == null || (touchX == 0f && touchY == 0f) || density <= 0f) Float.NaN else (touchX - viewLeft) / density

/**
 * Carries the system's Back gesture to the page (`window.__HUNDREDFOLD_BACK__`, see
 * packages/web/src/platform/android-back.ts) and decides what Back does.
 *
 * The page answers later, or not at all, so: progress goes out at most once a frame and never after the
 * gesture has ended; and while a Back is unanswered another one, and any gesture begun then, does nothing.
 *
 * One Back never acts twice. The page is first asked only whether it is there. If it does not say so in
 * [PAGE_ANSWER_WAIT_MS] (hung, busy, reloading) the activity does what it does without a page, and the
 * page is never sent the commit. Once it has been sent the commit, which may be running, the activity
 * acts only on its answer; one that does not come in that time just frees Back for the next press.
 * Main thread only.
 */
class BackRelay(private val host: BackHost) {
  private class Gesture(val edge: BackEdge) {
    var wanted = true
    var frame: Pair<Float, Float>? = null
    var framed = false
    var sent = 0
  }

  private var gesture: Gesture? = null
  private var ignored = false
  private var asked = 0
  private var waiting: Int? = null
  private var timeout: Runnable? = null

  private val frame =
    Runnable {
      val current = gesture ?: return@Runnable
      current.framed = false
      val (fraction, x) = current.frame ?: return@Runnable
      current.frame = null
      if (!current.wanted) return@Runnable
      current.sent++
      host.evaluate(progressScript(fraction, x)) {}
    }

  fun started(edge: BackEdge?) {
    cancelled()
    // The page still has a Back to answer: this gesture is not shown, and its commit does nothing, even
    // if the answer has come by the time the finger lifts.
    ignored = waiting != null
    if (ignored) return
    // The page is told an edge either way: a Back with none counts as the left one.
    val next = Gesture(edge ?: BackEdge.LEFT)
    gesture = next
    host.evaluate(startScript(next.edge)) { answer ->
      host.log("start edge=${next.edge.page} answer=$answer")
      if (answer != "true") next.wanted = false
    }
  }

  fun progressed(fraction: Float, x: Float) {
    val current = gesture ?: return
    if (!current.wanted) return
    current.frame = Pair(if (fraction.isNaN()) 0f else fraction.coerceIn(0f, 1f), x)
    if (current.framed) return
    current.framed = true
    host.nextFrame(frame)
  }

  fun cancelled() {
    ignored = false
    val ended = end() ?: return
    host.log("cancel edge=${ended.edge.page} progressSent=${ended.sent}")
    host.evaluate(cancelScript()) {}
  }

  fun committed() {
    val skipped = ignored
    ignored = false
    val ended = end()
    if (skipped || waiting != null) {
      host.log("back ignored: the page has one to answer")
      return
    }
    val id = ++asked
    waiting = id
    host.log("commit ask=$id progressSent=${ended?.sent ?: 0}")
    ask(id, readyScript(), ::silent) { ready -> if (ready == "true") commit(id) else done(fallBack = true) }
  }

  private fun commit(id: Int) {
    ask(id, commitScript(), ::unanswered) { answer ->
      host.log("commit ask=$id answer=$answer")
      done(fallBack = answer != "true")
    }
  }

  /** Runs [script] for Back number [id]: [answered] gets the answer, or [late] runs after the wait. */
  private fun ask(id: Int, script: String, late: (Int) -> Unit, answered: (String?) -> Unit) {
    val giveUp = Runnable { if (waiting == id) late(id) }
    timeout = giveUp
    host.later(PAGE_ANSWER_WAIT_MS, giveUp)
    host.evaluate(script) { answer ->
      // Too late: this Back has been dealt with.
      if (waiting != id || timeout !== giveUp) return@evaluate
      host.forget(giveUp)
      answered(answer)
    }
  }

  /** The page is hung, busy or gone, and has not been sent the commit. */
  private fun silent(id: Int) {
    host.log("commit ask=$id: no answer from the page in ${PAGE_ANSWER_WAIT_MS}ms")
    // A gesture it was sliding ends here instead, once it gets to it.
    host.evaluate(cancelScript()) {}
    done(fallBack = true)
  }

  /** The page has the commit and may be running it, so nothing else is done about this Back. */
  private fun unanswered(id: Int) {
    host.log("commit ask=$id: sent, and unanswered in ${PAGE_ANSWER_WAIT_MS}ms")
    done(fallBack = false)
  }

  private fun done(fallBack: Boolean) {
    waiting = null
    timeout = null
    if (fallBack) host.fallBack()
  }

  private fun end(): Gesture? {
    val ended = gesture ?: return null
    gesture = null
    host.forget(frame)
    return ended
  }
}
