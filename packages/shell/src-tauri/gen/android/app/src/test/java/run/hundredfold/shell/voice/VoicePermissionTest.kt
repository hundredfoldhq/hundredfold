package run.hundredfold.shell.voice

import android.Manifest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VoicePermissionTest {
    private val microphone = Manifest.permission.RECORD_AUDIO
    private val notifications = Manifest.permission.POST_NOTIFICATIONS

    @Test
    fun refusingOnlyNotificationsStillStartsVoice() {
        val results = mapOf(microphone to true, notifications to false)
        assertEquals(true, voicePermissionAnswer(microphoneGranted = true, results))
        // Asked again on a later start, when the microphone is already allowed.
        assertEquals(true, voicePermissionAnswer(microphoneGranted = true, mapOf(notifications to false)))
    }

    @Test
    fun aRefusedMicrophoneIsARefusal() {
        val both = mapOf(microphone to false, notifications to true)
        assertEquals(false, voicePermissionAnswer(microphoneGranted = false, both))
        assertEquals(false, voicePermissionAnswer(microphoneGranted = false, mapOf(microphone to false)))
    }

    @Test
    fun anInterruptedPromptIsNoAnswer() {
        assertNull(voicePermissionAnswer(microphoneGranted = false, emptyMap()))
    }

    @Test
    fun anInterruptedNotificationPromptDoesNotHoldVoiceBack() {
        assertEquals(true, voicePermissionAnswer(microphoneGranted = true, emptyMap()))
    }
}
