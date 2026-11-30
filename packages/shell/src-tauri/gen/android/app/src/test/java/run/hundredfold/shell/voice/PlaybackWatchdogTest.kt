package run.hundredfold.shell.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackWatchdogTest {
    private val step = PlaybackWatchdog.Step.NONE

    private fun PlaybackWatchdog.at(now: Long, head: Long = 0, pending: Long = 144_000, flowing: Boolean = true) =
        observe(now, head, pending, flowing)

    @Test
    fun aHeadThatNeverMovesWhileAudioIsQueuedEscalatesNudgeThenRestartThenGivesUp() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600, restartAfterMs = 1_500, giveUpAfterMs = 3_000)
        assertEquals(step, dog.at(0).step)
        assertEquals(step, dog.at(599).step)
        val nudge = dog.at(600)
        assertEquals(PlaybackWatchdog.Step.NUDGE, nudge.step)
        assertEquals(600L, nudge.stalledMs)
        assertEquals(step, dog.at(1_499).step)
        assertEquals(PlaybackWatchdog.Step.RESTART, dog.at(1_500).step)
        assertEquals(step, dog.at(2_999).step)
        assertEquals(PlaybackWatchdog.Step.GIVE_UP, dog.at(3_000).step)
        for (now in 3_020L..10_000L step 20) assertEquals(step, dog.at(now).step)
    }

    @Test
    fun aHeadThatKeepsMovingNeverTriggersAnything() {
        val dog = PlaybackWatchdog()
        var head = 0L
        for (now in 0L..20_000L step 20) {
            head += 480
            val outcome = dog.at(now, head = head)
            assertEquals(step, outcome.step)
            assertFalse(outcome.recovered)
        }
    }

    @Test
    fun noAudioQueuedOrNotFlowingMeansNothingIsWaitedOn() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 100)
        for (now in 0L..2_000L step 20) assertEquals(step, dog.at(now, pending = 0).step)
        for (now in 2_000L..4_000L step 20) assertEquals(step, dog.at(now, flowing = false).step)
        // The clock starts again with the first observation that has audio pending.
        assertEquals(step, dog.at(4_020).step)
        assertEquals(step, dog.at(4_100).step)
        assertEquals(PlaybackWatchdog.Step.NUDGE, dog.at(4_120).step)
    }

    @Test
    fun pausingAStallResetsItSoTheWaitStartsAgainOnResume() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600)
        dog.at(0)
        assertEquals(PlaybackWatchdog.Step.NUDGE, dog.at(600).step)
        dog.at(620, flowing = false)
        assertEquals(step, dog.at(640).step)
        assertEquals(step, dog.at(1_200).step)
        assertEquals(PlaybackWatchdog.Step.NUDGE, dog.at(1_240).step)
    }

    @Test
    fun aPauseWithNoObservationsInItDoesNotCarryTheStallClockIntoTheResume() {
        // The capture loop makes no observations while paused: pause() and resume() reset the watchdog instead.
        val dog = PlaybackWatchdog()
        var head = 0L
        for (now in 0L..1_000L step 20) {
            head += 480
            dog.at(now, head = head)
        }
        dog.reset()
        // Resumed seconds later, the head not moved yet: the wait starts again from the first frame.
        for (now in 6_000L..6_580L step 20) assertEquals(step, dog.at(now, head = head).step)
        assertEquals(PlaybackWatchdog.Step.NUDGE, dog.at(6_600, head = head).step)
    }

    @Test
    fun theHeadMovingAgainAfterAnActedOnStallIsReportedRecoveredOnce() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600)
        dog.at(0)
        dog.at(600)
        val back = dog.at(700, head = 480)
        assertTrue(back.recovered)
        assertEquals(700L, back.stalledMs)
        assertEquals(step, back.step)
        assertFalse(dog.at(720, head = 960).recovered)
        // A later stall starts over from the nudge.
        assertEquals(PlaybackWatchdog.Step.NUDGE, dog.at(1_320, head = 960).step)
    }

    @Test
    fun aHeadThatMovesBeforeAnyStepWasTakenIsNotReportedAsRecovered() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600)
        dog.at(0)
        assertFalse(dog.at(400, head = 480).recovered)
    }

    @Test
    fun aRestartThatRebasesTheHeadIsNotProgressAndDoesNotRestartTheEscalation() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600, restartAfterMs = 1_500, giveUpAfterMs = 3_000)
        dog.at(0)
        dog.at(600)
        assertEquals(PlaybackWatchdog.Step.RESTART, dog.at(1_500).step)
        dog.rebased(0)
        // Still stuck after the restart: it goes on to give up, never into another restart loop.
        assertEquals(step, dog.at(1_520).step)
        assertEquals(step, dog.at(2_900).step)
        assertEquals(PlaybackWatchdog.Step.GIVE_UP, dog.at(3_000).step)
    }

    @Test
    fun aRestartThatGetsTheHeadMovingIsRecovery() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600, restartAfterMs = 1_500)
        dog.at(0)
        dog.at(600)
        dog.at(1_500)
        dog.rebased(0)
        val outcome = dog.at(1_700, head = 4_800)
        assertTrue(outcome.recovered)
        assertEquals(1_700L, outcome.stalledMs)
    }

    @Test
    fun resetForgetsTheStall() {
        val dog = PlaybackWatchdog(nudgeAfterMs = 600)
        dog.at(0)
        dog.reset()
        assertEquals(step, dog.at(700).step)
        assertEquals(PlaybackWatchdog.Step.NUDGE, dog.at(1_300).step)
    }
}
