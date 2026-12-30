package run.hundredfold.shell.voice

import android.Manifest

/**
 * What the permission prompt's result means for a voice start: `true` to go ahead, `false` when
 * the microphone was refused, `null` when nothing answered (Android returns an empty result for an
 * interrupted request). Only the microphone decides: the foreground service runs without
 * notification access, Android just hides its notification.
 */
internal fun voicePermissionAnswer(microphoneGranted: Boolean, results: Map<String, Boolean>): Boolean? =
    when {
        microphoneGranted -> true
        Manifest.permission.RECORD_AUDIO !in results -> null
        else -> false
    }
