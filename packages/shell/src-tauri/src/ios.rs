//! iOS half of native voice: C-ABI glue to the Swift audio code in
//! `gen/apple/Sources/hundredfold-shell/voice/`.
//!
//! Swift implements the `hf_voice_*` functions with `@_cdecl` and calls the
//! `hf_voice_on_*` functions below with captured audio and events. Both live in
//! the same app binary, so there is no bridge object to register.
//!
//! This file is written to contracts/native-voice.md and has only been checked
//! against the contract: it needs a Mac with Xcode and an Apple team to build
//! and run.

use hundredfold_voice_core::{
    diag::{self, Level},
    protocol::{Mode, Onset},
    session::Input,
};
use std::ffi::{c_char, CStr};

use crate::{
    commands::NativeError,
    voice::{platform_capture, platform_event, AudioPlatform, PlatformCommand},
};

extern "C" {
    /// Asks for microphone access and blocks until answered. Returns true when
    /// granted.
    fn hf_voice_request_permissions() -> bool;
    /// Configures `AVAudioSession`, starts capture and playback. Returns false
    /// when the session could not be activated.
    fn hf_voice_start(hands_free: bool) -> bool;
    fn hf_voice_configure_onset(threshold: f32, min_speech_ms: u32);
    fn hf_voice_play(segment_id: u32, pcm: *const u8, length: usize);
    fn hf_voice_segment_end(segment_id: u32);
    fn hf_voice_flush();
    fn hf_voice_pause();
    fn hf_voice_resume();
    /// Loops this PCM16LE mono 24 kHz buffer as a sound cue on its own player node; a null pointer or
    /// zero length stops the cue.
    fn hf_voice_set_cue(pcm: *const u8, length: usize);
    /// Puts the system's input mute (`AVAudioApplication`, iOS 17+) in step with the listener's pause.
    fn hf_voice_set_user_paused(paused: bool);
    fn hf_voice_stop();
    /// Writes one diagnostic line (UTF-8, `length` bytes, no NUL) to the unified log. `level` is 0 debug,
    /// 1 info, 2 warning. Swift copies the bytes before returning.
    fn hf_voice_log(level: u8, line: *const u8, length: usize);
}

fn log_to_swift(level: Level, line: &str) {
    let level = match level {
        Level::Debug => 0,
        Level::Info => 1,
        Level::Warn => 2,
    };
    // SAFETY: `line` is valid for `line.len()` bytes for the duration of the call.
    unsafe { hf_voice_log(level, line.as_ptr(), line.len()) }
}

/// Sends the voice diagnostic lines to the unified log through Swift. The stderr redirect the shell
/// otherwise relies on only logs in debug builds, so release builds would show nothing.
pub fn install_log_sink() {
    diag::set_sink(log_to_swift);
}

pub struct IosPlatform;

impl AudioPlatform for IosPlatform {
    fn request_permissions(&self) -> Result<(), NativeError> {
        // SAFETY: plain call into the Swift implementation; no pointers.
        if unsafe { hf_voice_request_permissions() } {
            Ok(())
        } else {
            Err(NativeError::permission_denied())
        }
    }

    fn start(&self, mode: Mode) -> Result<(), NativeError> {
        // SAFETY: plain call into the Swift implementation; no pointers.
        if unsafe { hf_voice_start(mode == Mode::HandsFree) } {
            Ok(())
        } else {
            Err(NativeError::transport())
        }
    }

    fn command(&self, command: PlatformCommand) {
        // SAFETY: the pointer passed to `hf_voice_play` and `hf_voice_set_cue` is valid for
        // `length` bytes for the duration of the call; Swift copies it before returning.
        unsafe {
            match command {
                PlatformCommand::ConfigureOnset(Onset {
                    threshold,
                    min_speech_ms,
                }) => hf_voice_configure_onset(threshold, min_speech_ms),
                PlatformCommand::Play { segment_id, pcm } => {
                    hf_voice_play(segment_id, pcm.as_ptr(), pcm.len())
                }
                PlatformCommand::SegmentEnd(segment) => hf_voice_segment_end(segment),
                PlatformCommand::Flush => hf_voice_flush(),
                PlatformCommand::Pause => hf_voice_pause(),
                PlatformCommand::Resume => hf_voice_resume(),
                PlatformCommand::Cue(Some(pcm)) => hf_voice_set_cue(pcm.as_ptr(), pcm.len()),
                PlatformCommand::Cue(None) => hf_voice_set_cue(std::ptr::null(), 0),
                PlatformCommand::UserPaused(paused) => hf_voice_set_user_paused(paused),
            }
        }
    }

    fn stop(&self) {
        // SAFETY: plain call into the Swift implementation; no pointers.
        unsafe { hf_voice_stop() }
    }
}

// ── Swift → Rust ─────────────────────────────────────────────────────────────

/// PCM16LE mono at 16 kHz, any length; the session re-slices it into 20 ms frames.
///
/// # Safety
/// `bytes` must point to `length` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn hf_voice_on_capture(bytes: *const u8, length: usize) {
    if bytes.is_null() || length == 0 || length > 64 * 1024 {
        return;
    }
    platform_capture(std::slice::from_raw_parts(bytes, length));
}

/// The onset detector fired over playback and playback has stopped. A negative
/// `segment_id` means no segment was playing.
#[no_mangle]
pub extern "C" fn hf_voice_on_onset(segment_id: i64, played_ms: i64) {
    platform_event(Input::Onset {
        segment_id: u32::try_from(segment_id).ok(),
        played_ms: u64::try_from(played_ms).unwrap_or(0),
    });
}

#[no_mangle]
pub extern "C" fn hf_voice_on_played(segment_id: u32) {
    platform_event(Input::SegmentPlayed(segment_id));
}

/// Stop from the lock screen or Control Center. `reason` is a NUL-terminated
/// UTF-8 string, or null.
///
/// # Safety
/// `reason` must be null or a valid NUL-terminated string.
#[no_mangle]
pub unsafe extern "C" fn hf_voice_on_stop(reason: *const c_char) {
    let reason = if reason.is_null() {
        "lock_screen".to_owned()
    } else {
        CStr::from_ptr(reason).to_string_lossy().into_owned()
    };
    platform_event(Input::Stop { reason });
}

/// Playback was queued but the player's head stopped moving (`kind` stalled, restarted, failed or
/// recovered). `segment_id` is negative when no segment was playing. `kind` and `detail` are
/// NUL-terminated UTF-8 strings; the session validates and truncates both.
///
/// # Safety
/// `kind` and `detail` must each be null or a valid NUL-terminated string.
#[no_mangle]
pub unsafe extern "C" fn hf_voice_on_playback_issue(
    kind: *const c_char,
    segment_id: i64,
    stalled_ms: i64,
    pending_ms: i64,
    detail: *const c_char,
) {
    let text = |value: *const c_char| {
        if value.is_null() {
            String::new()
        } else {
            CStr::from_ptr(value).to_string_lossy().into_owned()
        }
    };
    platform_event(Input::PlaybackIssue {
        kind: text(kind),
        segment_id: u32::try_from(segment_id).ok(),
        stalled_ms: u64::try_from(stalled_ms).unwrap_or(0),
        pending_ms: u64::try_from(pending_ms).unwrap_or(0),
        detail: text(detail),
    });
}

/// `AVAudioSession` interruption began (`began` true) or ended.
#[no_mangle]
pub extern "C" fn hf_voice_on_interruption(began: bool, suspended_ms: u64) {
    platform_event(if began {
        Input::InterruptionBegan
    } else {
        Input::InterruptionEnded { suspended_ms }
    });
}

/// The listener paused voice mode from outside the app's own control: an AirPods stem press (the
/// system's call-mute gesture, `AVAudioApplication` input muted) or the lock screen.
#[no_mangle]
pub extern "C" fn hf_voice_on_user_pause() {
    platform_event(Input::UserPause);
}

/// The device's network was lost (`available` false), or came up or changed (true): `NWPathMonitor`.
#[no_mangle]
pub extern "C" fn hf_voice_on_network_changed(available: bool) {
    platform_event(Input::NetworkChanged { available });
}

/// The listener resumed voice mode the same way (input unmuted, or the lock screen's play).
#[no_mangle]
pub extern "C" fn hf_voice_on_user_resume() {
    platform_event(Input::UserResume);
}
