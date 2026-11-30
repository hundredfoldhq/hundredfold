package run.hundredfold.shell.voice

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RetainedAudioTest {
    /** `frames` frames whose samples count up from `from`, so a cut can be told by its first byte. */
    private fun pcm(frames: Int, from: Int = 0) = ByteArray(frames * 2) { (from + it / 2).toByte() }

    @Test
    fun aReplayFromTheStartReturnsEverythingUnplayedInOrder() {
        val audio = RetainedAudio(1_000_000)
        audio.add(1, 0, pcm(100))
        audio.add(1, 100, pcm(50))
        audio.add(2, 150, pcm(20))
        val replay = audio.replayFrom(0)!!
        assertEquals(0L, replay.startFrame)
        assertEquals(listOf(1, 1, 2), replay.pieces.map { it.segmentId })
        assertEquals(listOf(0L, 100L, 150L), replay.pieces.map { it.startFrame })
    }

    @Test
    fun aReplayFromTheMiddleOfAPieceStartsExactlyThere() {
        val audio = RetainedAudio(1_000_000)
        audio.add(1, 0, pcm(100))
        audio.add(2, 100, pcm(50))
        val replay = audio.replayFrom(40)!!
        assertEquals(40L, replay.startFrame)
        assertEquals(60L, replay.pieces[0].frames)
        assertArrayEquals(pcm(60, from = 40), replay.pieces[0].pcm)
        assertEquals(100L, replay.pieces[1].startFrame)
    }

    @Test
    fun whatTheHeadHasPassedIsForgottenAndNothingIsLeftWhenAllPlayed() {
        val audio = RetainedAudio(1_000_000)
        audio.add(1, 0, pcm(100))
        audio.add(2, 100, pcm(100))
        audio.trim(100)
        assertEquals(listOf(2), audio.replayFrom(100)!!.pieces.map { it.segmentId })
        audio.trim(200)
        assertNull(audio.replayFrom(200))
    }

    @Test
    fun theCapDropsTheOldestAudioAndAReplayStartsAtWhatIsLeft() {
        val audio = RetainedAudio(150)
        audio.add(1, 0, pcm(100))
        audio.add(2, 100, pcm(100))
        val replay = audio.replayFrom(0)!!
        assertEquals(100L, replay.startFrame)
        assertEquals(listOf(2), replay.pieces.map { it.segmentId })
    }

    @Test
    fun clearEmptiesIt() {
        val audio = RetainedAudio(1_000)
        audio.add(1, 0, pcm(10))
        audio.clear()
        assertNull(audio.replayFrom(0))
    }

    @Test
    fun anEmptyOrOneByteChunkIsIgnored() {
        val audio = RetainedAudio(1_000)
        audio.add(1, 0, ByteArray(0))
        audio.add(1, 0, ByteArray(1))
        assertNull(audio.replayFrom(0))
    }
}
