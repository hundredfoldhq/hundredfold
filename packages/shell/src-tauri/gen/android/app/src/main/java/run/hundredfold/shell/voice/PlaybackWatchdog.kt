package run.hundredfold.shell.voice

/**
 * Notices audio that is queued while the output's playback head does not move, which is how a reply
 * that never starts sounds from the outside: the ledger says speech is playing, nothing is heard, and no
 * segment is ever reported played until a barge-in flush resets the output.
 *
 * Pure bookkeeping: the caller passes the clock, the head and what is pending, and carries out the step
 * it gets back. Each stall escalates once per threshold: a nudge (pause and play, queued audio kept), a
 * restart (flush and replay the unplayed audio), and finally a give-up, after which it only waits for the
 * head to move again.
 */
class PlaybackWatchdog(
    private val nudgeAfterMs: Long = NUDGE_AFTER_MS,
    private val restartAfterMs: Long = RESTART_AFTER_MS,
    private val giveUpAfterMs: Long = GIVE_UP_AFTER_MS,
) {
    enum class Step { NONE, NUDGE, RESTART, GIVE_UP }

    /**
     * What one observation found. [recovered] is true on the observation where the head moved again after
     * a stall that had already been acted on, with the time it was stuck in [stalledMs]; [stalledMs] also
     * carries how long the head has been stuck when [step] is not NONE.
     */
    class Outcome(val step: Step, val recovered: Boolean, val stalledMs: Long)

    private var watching = false
    private var lastHead = 0L
    private var progressAt = 0L
    private var stepsTaken = 0

    /**
     * @param flowing audio is meant to be coming out: voice mode runs and is not paused
     * @param pendingFrames audio queued and not yet played
     */
    fun observe(now: Long, head: Long, pendingFrames: Long, flowing: Boolean): Outcome {
        if (!flowing || pendingFrames <= 0) {
            reset()
            return QUIET
        }
        if (!watching || head > lastHead) {
            val recovered = watching && stepsTaken > 0
            val stalled = if (recovered) now - progressAt else 0L
            watching = true
            lastHead = head
            progressAt = now
            stepsTaken = 0
            return if (recovered) Outcome(Step.NONE, true, stalled) else QUIET
        }
        val stalled = now - progressAt
        val step = when {
            stepsTaken == 0 && stalled >= nudgeAfterMs -> Step.NUDGE
            stepsTaken == 1 && stalled >= restartAfterMs -> Step.RESTART
            stepsTaken == 2 && stalled >= giveUpAfterMs -> Step.GIVE_UP
            else -> return QUIET
        }
        stepsTaken += 1
        return Outcome(step, false, stalled)
    }

    /**
     * The caller moved the head itself (a restart replays from the head and re-bases it), which is not
     * progress: the stall carries on from where it was.
     */
    fun rebased(head: Long) {
        lastHead = head
    }

    /** Playback was flushed or ended: nothing is being waited on. */
    fun reset() {
        watching = false
        stepsTaken = 0
    }

    companion object {
        /** Playback normally starts within a few tens of milliseconds of the first write. */
        const val NUDGE_AFTER_MS = 600L
        const val RESTART_AFTER_MS = 1_500L
        const val GIVE_UP_AFTER_MS = 3_000L
        private val QUIET = Outcome(Step.NONE, false, 0)
    }
}
