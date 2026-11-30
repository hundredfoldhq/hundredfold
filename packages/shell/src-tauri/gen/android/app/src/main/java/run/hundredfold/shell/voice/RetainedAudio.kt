package run.hundredfold.shell.voice

/**
 * The audio handed to the output and not yet played, kept so a stalled output can be restarted and the
 * unplayed part queued again. Positions are frames since the last flush, the same scale as
 * [PlaybackLedger] and the track's head.
 */
class RetainedAudio(private val maxFrames: Long) {
    class Piece(val segmentId: Int, val startFrame: Long, val pcm: ByteArray) {
        val frames: Long get() = (pcm.size / 2).toLong()
        val endFrame: Long get() = startFrame + frames
    }

    /** Where a replay starts and the pieces to queue, the first cut to begin exactly there. */
    class Replay(val startFrame: Long, val pieces: List<Piece>)

    private val pieces = ArrayDeque<Piece>()
    private var held = 0L

    /** Remembers `pcm` for `segmentId`, which begins at `startFrame` in the written audio. */
    fun add(segmentId: Int, startFrame: Long, pcm: ByteArray) {
        if (pcm.size < 2) return
        val piece = Piece(segmentId, startFrame, pcm)
        pieces.addLast(piece)
        held += piece.frames
        // A cap, not a window: far more than a reply, so only a runaway stall reaches it.
        while (held > maxFrames && pieces.size > 1) held -= pieces.removeFirst().frames
    }

    /** Forgets what the head has passed. */
    fun trim(head: Long) {
        while (true) {
            val first = pieces.firstOrNull() ?: return
            if (first.endFrame > head) return
            held -= first.frames
            pieces.removeFirst()
        }
    }

    /** What is left to play from `frame`, or null when nothing is retained past it. */
    fun replayFrom(frame: Long): Replay? {
        val cut = ArrayList<Piece>()
        var start = frame
        for (piece in pieces) {
            if (piece.endFrame <= frame) continue
            if (cut.isEmpty() && piece.startFrame > frame) start = piece.startFrame
            val skipFrames = (start - piece.startFrame).coerceAtLeast(0)
            cut.add(
                if (skipFrames == 0L) {
                    piece
                } else {
                    Piece(piece.segmentId, piece.startFrame + skipFrames, piece.pcm.copyOfRange((skipFrames * 2).toInt(), piece.pcm.size))
                },
            )
        }
        return if (cut.isEmpty()) null else Replay(start, cut)
    }

    fun clear() {
        pieces.clear()
        held = 0
    }
}
