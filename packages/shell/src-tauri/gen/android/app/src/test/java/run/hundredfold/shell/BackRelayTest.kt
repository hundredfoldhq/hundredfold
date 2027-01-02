package run.hundredfold.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackRelayTest {
    /** A page that answers only when a test says so, with a clock and frames the test turns. */
    private class FakeHost : BackHost {
        val scripts = mutableListOf<String>()
        private val answers = mutableListOf<(String?) -> Unit>()
        private val frames = mutableListOf<Runnable>()
        private val timers = mutableListOf<Pair<Long, Runnable>>()
        private var time = 0L
        var fallBacks = 0

        override fun evaluate(script: String, answer: (String?) -> Unit) {
            scripts.add(script)
            answers.add(answer)
        }

        override fun nextFrame(task: Runnable) {
            frames.add(task)
        }

        override fun later(millis: Long, task: Runnable) {
            timers.add(Pair(time + millis, task))
        }

        override fun forget(task: Runnable) {
            frames.remove(task)
            timers.removeAll { it.second === task }
        }

        override fun fallBack() {
            fallBacks++
        }

        override fun log(line: String) {}

        fun answer(script: Int, value: String?) = answers[script](value)

        /** Answers the newest question. */
        fun answer(value: String?) = answers.last()(value)

        fun frame() {
            val due = frames.toList()
            frames.clear()
            due.forEach { it.run() }
        }

        fun pass(millis: Long) {
            time += millis
            val due = timers.filter { it.first <= time }
            timers.removeAll(due)
            due.forEach { it.second.run() }
        }

        /** What was asked of the page, by name, in order. */
        fun calls(): List<String> =
            scripts.map { script ->
                if (script == readyScript()) "ready"
                else listOf("start", "progress", "commit", "cancel").first { "b.$it(" in script || "__.$it(" in script }
            }

        /** A page that is there and then answers the commit with [taken]. */
        fun page(taken: String?) {
            answer("true")
            answer(taken)
        }
    }

    private val host = FakeHost()
    private val relay = BackRelay(host)

    @Test
    fun reportsStartProgressAndCancelInOrder() {
        relay.started(BackEdge.LEFT)
        relay.progressed(0.25f, 40f)
        host.frame()
        relay.cancelled()
        assertEquals(listOf("start", "progress", "cancel"), host.calls())
        assertTrue("start(\"left\")" in host.scripts[0])
        assertEquals(progressScript(0.25f, 40f), host.scripts[1])
        assertEquals(0, host.fallBacks)
    }

    @Test
    fun sendsOnlyTheLatestProgressOfAFrame() {
        relay.started(BackEdge.RIGHT)
        relay.progressed(0.1f, 400f)
        relay.progressed(0.2f, 390f)
        relay.progressed(0.3f, 380f)
        host.frame()
        host.frame()
        relay.progressed(0.4f, 370f)
        host.frame()
        assertEquals(listOf("start", "progress", "progress"), host.calls())
        assertEquals(progressScript(0.3f, 380f), host.scripts[1])
        assertEquals(progressScript(0.4f, 370f), host.scripts[2])
    }

    @Test
    fun sendsNoProgressAfterACommit() {
        relay.started(BackEdge.LEFT)
        relay.progressed(0.9f, 200f)
        relay.committed()
        host.frame()
        relay.progressed(1f, 210f)
        host.frame()
        assertEquals(listOf("start", "ready"), host.calls())
    }

    @Test
    fun sendsNoProgressAfterACancel() {
        relay.started(BackEdge.LEFT)
        relay.progressed(0.5f, 100f)
        relay.cancelled()
        host.frame()
        relay.progressed(0.6f, 120f)
        host.frame()
        assertEquals(listOf("start", "cancel"), host.calls())
    }

    @Test
    fun stopsSendingProgressWhenThePageHasNothingToSlide() {
        relay.started(BackEdge.LEFT)
        host.answer(0, "false")
        relay.progressed(0.5f, 100f)
        host.frame()
        relay.committed()
        assertEquals(listOf("start", "ready"), host.calls())
    }

    @Test
    fun sendsTheCommitOnlyToAPageThatSaysItIsThere() {
        relay.committed()
        assertEquals(listOf("ready"), host.calls())
        host.answer("true")
        assertEquals(listOf("ready", "commit"), host.calls())
        host.answer("true")
        host.pass(PAGE_ANSWER_WAIT_MS * 3)
        assertEquals(0, host.fallBacks)
    }

    @Test
    fun fallsBackOnceWithoutAPageObject() {
        relay.committed()
        host.answer("false")
        host.pass(PAGE_ANSWER_WAIT_MS * 3)
        assertEquals(1, host.fallBacks)
        assertEquals(listOf("ready"), host.calls())
    }

    @Test
    fun fallsBackOnceWhenThePageDoesNotTakeTheCommit() {
        for (answer in listOf("false", "null", null)) {
            val before = host.fallBacks
            relay.committed()
            host.page(answer)
            host.pass(PAGE_ANSWER_WAIT_MS)
            assertEquals(before + 1, host.fallBacks)
        }
    }

    @Test
    fun aPageThatIsSilentDoesNotHoldBackAndIsNeverSentTheCommit() {
        relay.committed()
        host.pass(PAGE_ANSWER_WAIT_MS - 1)
        assertEquals(0, host.fallBacks)
        host.pass(1)
        assertEquals(1, host.fallBacks)
        // A sliding screen is told to go back instead.
        assertEquals(listOf("ready", "cancel"), host.calls())
        // It answers after all: nothing more is sent or done.
        host.answer(0, "true")
        assertEquals(listOf("ready", "cancel"), host.calls())
        assertEquals(1, host.fallBacks)
    }

    @Test
    fun doesNothingItselfWhileTheCommitMayBeRunning() {
        relay.committed()
        host.answer("true")
        host.pass(PAGE_ANSWER_WAIT_MS * 5)
        assertEquals(0, host.fallBacks)
        // Even a "no" that comes this late is left: the press has been given up.
        host.answer(1, "false")
        assertEquals(0, host.fallBacks)
    }

    @Test
    fun aCommitThatIsNeverAnsweredFreesBackForTheNextPress() {
        relay.committed()
        host.answer("true")
        host.pass(PAGE_ANSWER_WAIT_MS)
        relay.committed()
        assertEquals(listOf("ready", "commit", "ready"), host.calls())
        // The first one's answer does not settle the second.
        host.answer(1, "false")
        assertEquals(0, host.fallBacks)
        host.pass(PAGE_ANSWER_WAIT_MS)
        assertEquals(1, host.fallBacks)
    }

    @Test
    fun aSecondBackBeforeTheAnswerDoesNothing() {
        relay.committed()
        relay.committed()
        host.answer("true")
        relay.committed()
        assertEquals(listOf("ready", "commit"), host.calls())
        host.answer("false")
        assertEquals(1, host.fallBacks)
    }

    @Test
    fun aGestureBegunBeforeTheAnswerDoesNothingEvenIfLetGoAfterIt() {
        relay.started(BackEdge.LEFT)
        relay.committed()
        relay.started(BackEdge.LEFT)
        host.page("true")
        relay.progressed(0.5f, 100f)
        host.frame()
        relay.committed()
        assertEquals(listOf("start", "ready", "commit"), host.calls())
        // The one after it is a Back like any other.
        relay.committed()
        assertEquals(listOf("start", "ready", "commit", "ready"), host.calls())
    }

    @Test
    fun aCancelledGestureThatWasIgnoredLeavesTheNextPressAlone() {
        relay.committed()
        relay.started(BackEdge.LEFT)
        relay.cancelled()
        host.page("true")
        relay.committed()
        assertEquals(listOf("ready", "commit", "ready"), host.calls())
    }

    @Test
    fun aLateStartAnswerDoesNotSilenceTheNextGesture() {
        relay.started(BackEdge.LEFT)
        relay.cancelled()
        relay.started(BackEdge.LEFT)
        host.answer(0, "false")
        relay.progressed(0.5f, 100f)
        host.frame()
        assertEquals(listOf("start", "cancel", "start", "progress"), host.calls())
    }

    @Test
    fun aStartOverAnUnfinishedGestureCancelsItFirst() {
        relay.started(BackEdge.LEFT)
        relay.started(BackEdge.RIGHT)
        assertEquals(listOf("start", "cancel", "start"), host.calls())
    }

    @Test
    fun keepsProgressWithinItsRange() {
        relay.started(BackEdge.LEFT)
        relay.progressed(1.4f, Float.NaN)
        host.frame()
        assertEquals("window.__HUNDREDFOLD_BACK__&&window.__HUNDREDFOLD_BACK__.progress(1.0,NaN)", host.scripts[1])
    }

    @Test
    fun readsTheEdgeAndTheFingerFromTheSystemsEvent() {
        assertEquals(BackEdge.LEFT, backEdge(0))
        assertEquals(BackEdge.RIGHT, backEdge(1))
        assertEquals(null, backEdge(2))
        assertEquals(100f, cssX(262.5f, 1200f, viewLeft = 0, density = 2.625f, edge = BackEdge.LEFT), 0f)
        assertEquals(50f, cssX(250f, 1200f, viewLeft = 100, density = 3f, edge = BackEdge.RIGHT), 0f)
        // A finger at the very edge is still a finger.
        assertEquals(0f, cssX(0f, 1200f, viewLeft = 0, density = 3f, edge = BackEdge.LEFT), 0f)
        assertTrue(cssX(10f, 10f, viewLeft = 0, density = 3f, edge = null).isNaN())
        assertTrue(cssX(Float.NaN, Float.NaN, viewLeft = 0, density = 3f, edge = BackEdge.LEFT).isNaN())
        // What Android 14 reports for a press of a Back key.
        assertTrue(cssX(0f, 0f, viewLeft = 0, density = 3f, edge = BackEdge.LEFT).isNaN())
    }
}
