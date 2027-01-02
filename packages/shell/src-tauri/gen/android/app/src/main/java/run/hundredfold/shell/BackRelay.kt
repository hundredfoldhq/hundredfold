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

  /** The wall clock, which the page reads too (`Date.now()`). */
  fun now(): Long

  /** What Back does when the page does not take it. */
  fun fallBack()

  fun log(line: String)
}

/** How long after Back the page may still act on it. */
const val PAGE_COMMIT_DEADLINE_MS = 800L

/** How long the activity waits for the page's answer. Longer than the deadline, so both never act. */
const val PAGE_ANSWER_WAIT_MS = 1000L

private const val PAGE = "window.__HUNDREDFOLD_BACK__"

fun startScript(edge: BackEdge): String =
  "(function(){var b=$PAGE;return !!b&&b.start(\"${edge.page}\")===true})()"

/** [x] is in CSS pixels, and NaN with no finger: both read as JavaScript numbers. */
fun progressScript(fraction: Float, x: Float): String = "$PAGE&&$PAGE.progress($fraction,$x)"

fun cancelScript(): String = "$PAGE&&$PAGE.cancel()"

/**
 * Asks the page to take Back. The page may be busy when this is sent: past [deadline] the activity has
 * stopped waiting and acted itself, so the page only puts its screen back.
 */
fun commitScript(deadline: Long): String =
  "(function(){var b=$PAGE;if(!b)return false;" +
    "if(Date.now()>$deadline){b.cancel();return false}return b.commit()===true})()"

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
 * gesture has ended; while a Back is unanswered another one does nothing; and a Back the page has not
 * answered in [PAGE_ANSWER_WAIT_MS] falls back to what the activity does without a page. Main thread only.
 */
class BackRelay(private val host: BackHost) {
  private class Gesture(val edge: BackEdge) {
    var wanted = true
    var frame: Pair<Float, Float>? = null
    var framed = false
    var sent = 0
  }

  private var gesture: Gesture? = null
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
    // The page still has a Back to answer: this gesture is not shown, and its commit does nothing.
    if (waiting != null) return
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
    val ended = end() ?: return
    host.log("cancel edge=${ended.edge.page} progressSent=${ended.sent}")
    host.evaluate(cancelScript()) {}
  }

  fun committed() {
    val ended = end()
    if (waiting != null) {
      host.log("back ignored: the page has one to answer")
      return
    }
    val id = ++asked
    waiting = id
    val giveUp = Runnable { answered(id, null) }
    timeout = giveUp
    host.log("commit ask=$id progressSent=${ended?.sent ?: 0}")
    host.later(PAGE_ANSWER_WAIT_MS, giveUp)
    host.evaluate(commitScript(host.now() + PAGE_COMMIT_DEADLINE_MS)) { answered(id, it) }
  }

  private fun end(): Gesture? {
    val ended = gesture ?: return null
    gesture = null
    host.forget(frame)
    return ended
  }

  private fun answered(id: Int, answer: String?) {
    // Already given up on, or already answered.
    if (waiting != id) return
    waiting = null
    timeout?.let(host::forget)
    timeout = null
    host.log("commit ask=$id answer=${answer ?: "none in ${PAGE_ANSWER_WAIT_MS}ms"}")
    if (answer != "true") host.fallBack()
  }
}
