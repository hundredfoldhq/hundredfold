//! The native voice session as a pure state machine.
//!
//! The Tauri layer feeds [`Input`]s in (gateway frames, captured audio, events
//! from the platform audio code) and carries out the returned [`Action`]s. Nothing
//! here touches a socket, a clock or an audio API, so every rule below is
//! covered by a unit test.
//!
//! The gateway owns voice activity detection and the turn logic; the client
//! captures, sends, plays, and stops playing on its own onset or on
//! `stop_playback` (contracts/native-voice.md).

use std::collections::{HashMap, HashSet};

use crate::{
    audio::{parse_down_frame, FrameChunker},
    cues::{
        alert_volume, wanted, Cue, CueInputs, CueRequest, CueSettings, Turn, START_CUE_LATENCY_MS,
        START_CUE_MS, START_CUE_TAIL_MS,
    },
    diag_debug, diag_info, diag_warn,
    protocol::{
        clean_issue_detail, decision_reply_word, playback_issue_kind, valid_decision_id, ClientFrame,
        GatewayFrame, Mode, Onset, OUTPUT_SAMPLE_RATE, PROTOCOL_VERSION,
    },
};

/// After an interruption, audio and segment announcements that were already in
/// flight when it happened keep arriving for about one round trip. Anything
/// newer than the interrupted reply that shows up inside this window is part of
/// it and is dropped too. The gateway keeps a copy, `CLIENT_GUARD_MS` in
/// `packages/hundredfold/src/voice/barge-in.ts`: change both together.
pub const INTERRUPT_GUARD_MS: u64 = 400;

/// How long the gateway has, after the socket opens, to answer `hello` with `ready`.
pub const READY_TIMEOUT_MS: u64 = 10_000;
/// How long a listener's pause may last before voice mode ends: the same ten minutes the web client holds one.
pub const USER_PAUSE_HOLD_MS: u64 = 10 * 60_000;

/// Gateway keepalives that may go missing before a connection that was ready is taken for dead. A
/// connection can die without either end noticing (the phone changed network, the app was frozen):
/// the socket stays "open" and nothing arrives on it, so the session would wait for ever.
pub const SILENT_KEEPALIVES: u64 = 3;
/// How long after its connection is lost the session keeps trying to get it back before it ends.
/// Well inside the gateway's resume window, which keeps the conversation waiting for the client.
pub const RECONNECT_GIVE_UP_MS: u64 = 120_000;
/// How long after a `ping` (sent when the device's network changed) with nothing at all arriving the
/// connection is taken for lost. Mirrors `VOICE_PING_TIMEOUT_MS` in gateway-events.
pub const PING_TIMEOUT_MS: u64 = 3_000;
/// A "network available" hint skips the reconnect wait at most this often, so a network that flaps (several
/// callbacks in a second) does not restart the attempt under way every time.
const NETWORK_HINT_SPACING_MS: u64 = 1_000;
/// The wait before each attempt to reconnect, by attempt; the last one repeats.
const RECONNECT_BACKOFF_MS: [u64; 6] = [250, 1_000, 2_000, 4_000, 8_000, 10_000];

fn reconnect_backoff_ms(attempt: u32) -> u64 {
    let index = usize::try_from(attempt.saturating_sub(1)).unwrap_or(usize::MAX);
    RECONNECT_BACKOFF_MS[index.min(RECONNECT_BACKOFF_MS.len() - 1)]
}

/// A close the gateway did not mean as the end of voice mode: no close frame at all (the connection
/// was lost), going away (a gateway restart), or a server-side failure. Every deliberate ending
/// (a bye, a take-over by another device, access lost, in use, the attachment limit) has its own
/// code and is not retried: reconnecting would undo it.
fn worth_reconnecting(code: Option<u16>) -> bool {
    matches!(code, None | Some(1001 | 1006 | 1011 | 1012 | 1013 | 1014))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    AwaitingSocket,
    AwaitingReady,
    Running,
    Stopped,
}

/// What the web UI is told about the native session itself, next to the
/// gateway's own frames.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeState {
    Connecting,
    Running,
    Paused,
    Stopped,
}

impl NativeState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Stopped => "stopped",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StateEvent {
    pub state: NativeState,
    pub reason: Option<String>,
    /// The WebSocket close code, only with the `socket_closed` reason, so the web
    /// can say why (in use by someone else, attachment limit, access lost, ...).
    pub code: Option<u16>,
    /// Only with `connecting` / `reconnecting`: the user was being heard when the connection was lost
    /// (voice activity, a live partial transcript, push-to-talk held), so what they were saying was
    /// never sent and the web UI says so.
    pub unsent: bool,
}

impl StateEvent {
    /// `{"type":"native_state","state":...,"reason"?:...}` as specified in
    /// contracts/native-voice.md. Gateways never emit this type, so it cannot be
    /// confused with a forwarded gateway frame.
    pub fn to_json(&self) -> String {
        let mut value = serde_json::json!({
            "type": "native_state",
            "state": self.state.as_str(),
        });
        if let Some(reason) = &self.reason {
            value["reason"] = serde_json::Value::String(reason.clone());
        }
        if let Some(code) = self.code {
            value["code"] = serde_json::Value::from(code);
        }
        if self.unsent {
            value["unsent"] = serde_json::Value::Bool(true);
        }
        value.to_string()
    }
}

/// The `reason` values of a `native_state` frame (contracts/native-voice.md).
pub mod reason {
    /// Voice mode was turned off from the app.
    pub const USER: &str = "user";
    /// Stop from the lock screen or the notification.
    pub const NOTIFICATION: &str = "notification";
    /// A system interruption (a call, Siri, another app) paused voice mode.
    pub const INTERRUPTION: &str = "interruption";
    /// The listener paused voice mode (an AirPods stem press, the lock screen, the in-app control)
    /// and has not resumed it. Same value as [`USER`]: on a `paused` state it says the listener paused,
    /// on a `stopped` one that they ended it (a pause that ran out ends it as they would).
    pub const USER_PAUSE: &str = "user";
    /// The session could not start or had to end: no connection, an audio format
    /// the client does not speak.
    pub const ERROR: &str = "error";
    /// The gateway closed the socket, or the connection was lost.
    pub const SOCKET_CLOSED: &str = "socket_closed";
    /// With `connecting`: the connection was lost and the session is getting it back.
    pub const RECONNECTING: &str = "reconnecting";

    /// Maps what the platform says caused a stop onto the contract's values.
    pub fn of_stop(requested: &str) -> &'static str {
        match requested {
            "user" => USER,
            "notification" | "lock_screen" => NOTIFICATION,
            // Another app took the audio for good, or the system ended an interruption
            // without letting the session resume: not a failure.
            "focus_lost" | "interruption" => INTERRUPTION,
            // The task was swiped away from recents: the user ended it.
            "task_removed" => USER,
            _ => ERROR,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    /// The socket connected.
    SocketOpened,
    /// The socket closed, or never connected.
    SocketClosed {
        code: Option<u16>,
        reason: String,
    },
    GatewayText(String),
    GatewayBinary(Vec<u8>),
    /// Captured PCM16LE mono at 16 kHz, any length.
    Capture(Vec<u8>),
    /// The platform's onset detector fired and playback is already stopped.
    Onset {
        segment_id: Option<u32>,
        played_ms: u64,
    },
    /// A segment finished playing in full.
    SegmentPlayed(u32),
    /// The platform's output stopped taking queued audio (or went on again); `kind` is `stalled`,
    /// `restarted`, `failed` or `recovered`.
    PlaybackIssue {
        kind: String,
        segment_id: Option<u32>,
        stalled_ms: u64,
        pending_ms: u64,
        detail: String,
    },
    Ptt {
        down: bool,
    },
    /// A tap on the decision confirmation's Yes, No or Cancel (`reply` is `yes`, `no` or `cancel`).
    DecisionReply {
        decision_id: String,
        reply: String,
    },
    /// The user (or the system) asked to end voice mode.
    Stop {
        reason: String,
    },
    /// The gateway did not send `ready` in time after the socket opened.
    ReadyTimeout,
    /// Nothing has come from the gateway for [`Session::silence_limit_ms`]: the connection is dead
    /// even though the socket has not said so.
    GatewaySilent {
        silent_ms: u64,
    },
    /// A phone call, Siri or another app took the audio.
    InterruptionBegan,
    InterruptionEnded {
        suspended_ms: u64,
    },
    /// The listener paused voice mode: from the headset, the lock screen or the in-app control.
    UserPause,
    UserResume,
    /// A user pause has lasted [`USER_PAUSE_HOLD_MS`]. Ignored unless it still has.
    UserPauseTimeout,
    /// The device's network changed: `available: false` is the default network lost, `true` is a new or
    /// changed one coming up. A lost network while running is a lost connection at once; an available one
    /// while reconnecting skips the wait, and while running checks the connection with a `ping`.
    NetworkChanged {
        available: bool,
    },
    /// Nothing at all came from the gateway for [`PING_TIMEOUT_MS`] after a `ping`. Ignored unless one is
    /// still outstanding.
    PingTimeout,
    /// The time [`Session::give_up_at_ms`] gave has come. Ignored unless the connection is still being got
    /// back and has been gone for [`RECONNECT_GIVE_UP_MS`].
    GiveUpDue,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    SendText(String),
    SendBinary(Vec<u8>),
    /// A gateway JSON frame, unchanged, for the web UI.
    Forward(String),
    State(StateEvent),
    ConfigureOnset(Onset),
    Play {
        segment_id: u32,
        pcm: Vec<u8>,
    },
    /// The gateway's last audio frame for the segment has been handed over.
    SegmentEnd(u32),
    FlushPlayback,
    /// Play this cue on its own channel, looping, until the next `SetCue`; `None` stops it. The
    /// session only asks when the cue changes. Never routed through the speech player.
    SetCue(Option<CueRequest>),
    PausePlayback,
    ResumePlayback,
    CloseSocket,
    /// Let the current gateway socket go without ending voice mode: a close the gateway takes for a lost
    /// connection (it keeps the conversation for the client to resume), not a goodbye.
    DropSocket,
    /// Open a new gateway socket for this session after `after_ms`, as a client coming back. The one before
    /// it is let go (a `DropSocket` comes first) and nothing more from it may reach the session.
    Reconnect {
        after_ms: u64,
    },
    StopPlatform,
    /// Stop the platform after `after_ms`, not before: the session has ended with a sound still playing (the
    /// gave-up alert), which the platform's stop would cut. The run is over from the session's side; the
    /// host holds the platform for that long before it releases it.
    StopPlatformAfter {
        after_ms: u64,
    },
}

/// Running counts for the diagnostic log; they never influence a decision.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Totals {
    pub down_frames: u64,
    pub down_bytes: u64,
    /// Binary frames that did not parse.
    pub down_invalid: u64,
    /// Audio frames thrown away by the interruption rules.
    pub down_dropped: u64,
    /// Times `seq` skipped ahead, and how many frames that skipped in all.
    pub seq_gaps: u64,
    pub seq_missing: u64,
    pub up_frames: u64,
    /// Capture bytes discarded because the session was not sending (not ready, paused, push-to-talk up).
    pub up_discarded_bytes: u64,
    pub barge_ins: u64,
    pub stop_playbacks: u64,
}

/// What arrived for one segment, for the per-segment summary lines.
#[derive(Default)]
struct SegStats {
    announced_ms: Option<u64>,
    first_frame_ms: Option<u64>,
    last_frame_ms: u64,
    max_gap_ms: u64,
    frames: u32,
    bytes: u64,
    dropped: u32,
}

impl SegStats {
    fn audio_ms(&self) -> u64 {
        self.bytes / 2 * 1000 / u64::from(OUTPUT_SAMPLE_RATE)
    }
}

/// The last barge-in this client sent and whether the gateway has answered it with `stop_playback`.
#[derive(Clone, Copy)]
struct BargeIn {
    at_ms: u64,
    answered: bool,
}

/// `-1` stands for "not known" in a log line.
fn opt(value: Option<u64>) -> i64 {
    value.map_or(-1, |value| i64::try_from(value).unwrap_or(i64::MAX))
}

pub struct Session {
    mode: Mode,
    phase: Phase,
    /// A call, Siri or another app has the audio. Independent of `user_paused`: the end of one
    /// never ends the other.
    interrupted: bool,
    /// The listener paused voice mode.
    user_paused: bool,
    /// When playback was paused (the first of the two pauses to begin), for the `resume` the gateway is told.
    paused_at_ms: u64,
    /// When the user pause began, so a stale timeout is not taken for this pause's.
    user_paused_at_ms: u64,
    ptt_down: bool,
    highest_segment: Option<u32>,
    drop_through: Option<u32>,
    guard_until_ms: u64,
    chunker: FrameChunker,
    cues: CueState,
    /// Until this time the microphone is not sent up: the start cue is sounding and may leak into it.
    uplink_muted_until_ms: u64,
    run_id: u64,
    segments: HashMap<u32, SegStats>,
    last_seq: Option<u16>,
    barge_in: Option<BargeIn>,
    totals: Totals,
    /// `ready.keepaliveMs` of the current connection.
    keepalive_ms: Option<u64>,
    /// Set from a lost connection until a new one is ready (or the session gives up).
    reconnect: Option<Reconnect>,
    /// `ready.ping` of the current connection: the gateway answers a `ping`.
    ping_ok: bool,
    /// A `ping` is out and nothing has arrived since.
    ping_pending: bool,
    next_ping_id: u32,
}

/// Getting a lost connection back.
#[derive(Clone, Copy, Debug)]
struct Reconnect {
    /// The attempt under way (or about to be), from 1.
    attempt: u32,
    /// When the connection was lost.
    lost_ms: u64,
    /// When a "network available" hint last skipped the wait.
    last_hint_ms: Option<u64>,
}

/// What the cue decision depends on besides the phase, kept from the gateway's frames.
struct CueState {
    settings: CueSettings,
    turn: Turn,
    tool_backgrounded: bool,
    vad_speaking: bool,
    partial: bool,
    /// Segments announced and not yet played out: speech is audible or about to be.
    speech: HashSet<u32>,
    /// What the platform was last told to play.
    playing: Option<Cue>,
    /// The start cue (three beeps) is sounding, until `start_ends_ms`. Once per session, at its first `ready`.
    starting: bool,
    start_ends_ms: u64,
    /// A connection alert (lost, reconnected, gave up) is sounding, until it ends.
    alert: Option<Alert>,
    /// The reconnected alert, waiting for the lost alert still sounding to finish: a connection that comes
    /// back within the lost alert's 390 ms must not cut it off mid-note.
    queued: Option<Cue>,
}

/// A one-shot connection alert and when it is over (its length plus the platform's start latency).
#[derive(Clone, Copy, Debug)]
struct Alert {
    cue: Cue,
    ends_ms: u64,
}

impl CueState {
    fn new() -> Self {
        Self {
            settings: CueSettings::default(),
            turn: Turn::Idle,
            tool_backgrounded: false,
            vad_speaking: false,
            partial: false,
            speech: HashSet::new(),
            playing: None,
            starting: false,
            start_ends_ms: 0,
            alert: None,
            queued: None,
        }
    }
}

impl Session {
    pub fn new(mode: Mode) -> Self {
        Self {
            mode,
            phase: Phase::AwaitingSocket,
            interrupted: false,
            user_paused: false,
            paused_at_ms: 0,
            user_paused_at_ms: 0,
            ptt_down: false,
            highest_segment: None,
            drop_through: None,
            guard_until_ms: 0,
            chunker: FrameChunker::default(),
            cues: CueState::new(),
            uplink_muted_until_ms: 0,
            run_id: 0,
            segments: HashMap::new(),
            last_seq: None,
            barge_in: None,
            totals: Totals::default(),
            keepalive_ms: None,
            reconnect: None,
            ping_ok: false,
            ping_pending: false,
            next_ping_id: 1,
        }
    }

    /// Labels this session's diagnostic lines (`run=`) so they can be told apart from an earlier one's.
    pub fn set_run_id(&mut self, run_id: u64) {
        self.run_id = run_id;
    }

    pub fn totals(&self) -> Totals {
        self.totals
    }

    /// Tests only: the start cue has played out and the platform has been told to stop it.
    #[cfg(test)]
    fn start_cue_over(&mut self) {
        self.cues.starting = false;
        self.cues.playing = None;
        self.uplink_muted_until_ms = 0;
    }

    pub fn is_stopped(&self) -> bool {
        self.phase == Phase::Stopped
    }

    /// How long the gateway may stay silent before the connection is taken for dead, while one is
    /// running and the gateway said how often it sends a keepalive.
    pub fn silence_limit_ms(&self) -> Option<u64> {
        if self.phase != Phase::Running {
            return None;
        }
        self.keepalive_ms
            .map(|keepalive| keepalive.saturating_mul(SILENT_KEEPALIVES))
    }

    /// A `ping` is out and nothing has come from the gateway since: the host starts [`PING_TIMEOUT_MS`] and
    /// feeds [`Input::PingTimeout`] when it runs out (a message of any kind makes this false again).
    pub fn ping_pending(&self) -> bool {
        self.ping_pending
    }

    /// The connection was lost and the session is getting it back.
    pub fn is_reconnecting(&self) -> bool {
        self.reconnect.is_some()
    }

    /// While reconnecting, when (on the session's clock) the session gives up: [`RECONNECT_GIVE_UP_MS`] after
    /// the connection was lost, whatever attempt is under way then. The host feeds [`Input::GiveUpDue`] at
    /// that time.
    pub fn give_up_at_ms(&self) -> Option<u64> {
        self.reconnect
            .map(|reconnect| reconnect.lost_ms.saturating_add(RECONNECT_GIVE_UP_MS))
    }

    pub fn state(&self) -> NativeState {
        match self.phase {
            Phase::AwaitingSocket | Phase::AwaitingReady => NativeState::Connecting,
            Phase::Running if self.paused() => NativeState::Paused,
            Phase::Running => NativeState::Running,
            Phase::Stopped => NativeState::Stopped,
        }
    }

    /// The first event of a session, before the socket exists.
    pub fn begin(&self) -> Vec<Action> {
        vec![state(NativeState::Connecting, None)]
    }

    /// Voice mode is up, or its connection is being got back: a call or the listener's pause still counts.
    fn live(&self) -> bool {
        self.phase == Phase::Running || (self.reconnect.is_some() && self.phase != Phase::Stopped)
    }

    /// While the connection is being got back nothing is sent and the control keeps saying "reconnecting":
    /// what a pause would send or say waits for the new connection's `ready`.
    fn offline(&self, mut actions: Vec<Action>) -> Vec<Action> {
        if self.reconnect.is_some() {
            actions.retain(|action| !matches!(action, Action::SendText(_) | Action::State(_)));
        }
        actions
    }

    /// Playback is held and nothing is sent: a call or the listener's own pause, or both.
    fn paused(&self) -> bool {
        self.interrupted || self.user_paused
    }

    /// Whether the listener's pause is on, for the platform to keep the system's input mute in step.
    /// It stays on while the connection is being got back: the pause belongs to the listener, not to the socket.
    pub fn user_paused(&self) -> bool {
        self.live() && self.user_paused
    }

    /// What a `paused` state says caused it: a call outranks the listener's pause, because a tap
    /// cannot end a call.
    fn pause_reason(&self) -> &'static str {
        if self.interrupted {
            reason::INTERRUPTION
        } else {
            reason::USER_PAUSE
        }
    }

    fn sending(&self) -> bool {
        self.phase == Phase::Running
            && !self.paused()
            && (self.mode == Mode::HandsFree || self.ptt_down)
    }

    fn interrupt(&mut self, now_ms: u64) {
        self.drop_through = self.highest_segment.or(self.drop_through);
        self.guard_until_ms = now_ms.saturating_add(INTERRUPT_GUARD_MS);
    }

    /// Whether audio for `segment_id` must be thrown away, extending the
    /// dropped range while the post-interruption guard window is open.
    fn dropped(&mut self, segment_id: u32, now_ms: u64, what: &'static str) -> bool {
        let reason = match self.drop_through {
            Some(through) if segment_id <= through => "interrupted_segment",
            Some(_) if now_ms < self.guard_until_ms => {
                self.drop_through = Some(segment_id);
                "guard_window"
            }
            _ => return false,
        };
        let stats = self.segments.entry(segment_id).or_default();
        stats.dropped += 1;
        if stats.dropped == 1 {
            diag_info!(
                "event=segment_dropped run={} segment={segment_id} what={what} reason={reason} t_ms={now_ms} guard_left_ms={} drop_through={}",
                self.run_id,
                self.guard_until_ms.saturating_sub(now_ms),
                opt(self.drop_through.map(u64::from)),
            );
        }
        true
    }

    /// Logs the summary of one segment that will not be heard (or has been heard) in full, and forgets it.
    fn finish_segment(
        &mut self,
        segment_id: u32,
        outcome: &str,
        played_ms: Option<u64>,
        now_ms: u64,
    ) {
        let Some(stats) = self.segments.remove(&segment_id) else {
            diag_info!(
                "event=segment_outcome run={} segment={segment_id} outcome={outcome} frames=0 bytes=0 played_ms={} t_ms={now_ms} known=false",
                self.run_id,
                opt(played_ms),
            );
            return;
        };
        if stats.frames == 0 && stats.dropped > 0 {
            return;
        }
        let since = stats.announced_ms.or(stats.first_frame_ms);
        diag_info!(
            "event=segment_outcome run={} segment={segment_id} outcome={outcome} frames={} bytes={} audio_ms={} played_ms={} since_announce_ms={} t_ms={now_ms} known=true",
            self.run_id,
            stats.frames,
            stats.bytes,
            stats.audio_ms(),
            opt(played_ms),
            opt(since.map(|at| now_ms.saturating_sub(at))),
        );
    }

    /// Every segment still tracked was cut off: `cut` for the one that was playing, `discarded` for the rest.
    fn finish_all(
        &mut self,
        current: Option<u32>,
        cut: &str,
        discarded: &str,
        played_ms: Option<u64>,
        now_ms: u64,
    ) {
        let mut ids: Vec<u32> = self.segments.keys().copied().collect();
        ids.sort_unstable();
        for id in ids {
            if Some(id) == current {
                self.finish_segment(id, cut, played_ms, now_ms);
            } else {
                self.finish_segment(id, discarded, None, now_ms);
            }
        }
    }

    /// Notes a down-frame's sequence number; the gateway counts every frame it sends, so a jump means frames were lost
    /// (or deliberately discarded by the gateway after it stopped playback).
    fn note_seq(&mut self, seq: u16, now_ms: u64) {
        if let Some(last) = self.last_seq {
            let expected = last.wrapping_add(1);
            if seq != expected {
                let missing = seq.wrapping_sub(expected);
                // A number behind the expected one is a repeat or a reordering, not a skip.
                let reordered = missing > u16::MAX / 2;
                self.totals.seq_gaps += 1;
                if !reordered {
                    self.totals.seq_missing += u64::from(missing);
                }
                diag_info!(
                    "event=down_seq_gap run={} seq={seq} expected={expected} missing={missing} reordered={reordered} t_ms={now_ms}",
                    self.run_id
                );
            }
        }
        self.last_seq = Some(seq);
    }

    /// Bounds the per-segment bookkeeping if segments are announced and never finish.
    fn trim_segments(&mut self, now_ms: u64) {
        if self.segments.len() > 64 {
            if let Some(oldest) = self.segments.keys().min().copied() {
                diag_warn!(
                    "event=segment_stats_overflow run={} evicted_segment={oldest} t_ms={now_ms}",
                    self.run_id
                );
                self.segments.remove(&oldest);
            }
        }
    }

    fn log_end(&self, before: Phase, how: &str, reason: &str, now_ms: u64) {
        let totals = self.totals;
        diag_info!(
            "event=session_end run={} how={how} reason={reason} phase_before={before:?} t_ms={now_ms} down_frames={} down_bytes={} down_invalid={} down_dropped={} seq_gaps={} seq_missing={} up_frames={} up_discarded_bytes={} barge_ins={} stop_playbacks={}",
            self.run_id,
            totals.down_frames,
            totals.down_bytes,
            totals.down_invalid,
            totals.down_dropped,
            totals.seq_gaps,
            totals.seq_missing,
            totals.up_frames,
            totals.up_discarded_bytes,
            totals.barge_ins,
            totals.stop_playbacks,
        );
    }

    fn stop(&mut self, reason: &'static str, now_ms: u64) -> Vec<Action> {
        let was = self.phase;
        self.phase = Phase::Stopped;
        self.reconnect = None;
        self.ping_pending = false;
        // A stop the user, the system or a failure asked for makes no sound: whatever alert was playing is cut.
        self.cues.alert = None;
        self.cues.queued = None;
        self.log_end(was, "stop", reason, now_ms);
        let mut actions = Vec::new();
        if matches!(was, Phase::AwaitingReady | Phase::Running) {
            actions.push(Action::SendText(ClientFrame::Bye.to_json()));
        }
        actions.push(Action::CloseSocket);
        actions.push(Action::StopPlatform);
        actions.push(state(NativeState::Stopped, Some(reason.to_owned())));
        actions
    }

    /// The running connection is gone (closed without meaning to end, or silent): keep the platform
    /// going, drop what the old connection was playing, and open a new one. The gateway keeps the
    /// conversation for a client that comes back, and replays replies it missed once told `resume`.
    fn begin_reconnect(&mut self, cause: &str, code: Option<u16>, now_ms: u64) -> Vec<Action> {
        // What the user was saying when the connection went is never sent: the gateway discards an utterance
        // whose end it has not heard, and this client sends nothing until the new `ready`.
        let unsent = self.cues.vad_speaking
            || self.cues.partial
            || (self.mode == Mode::PushToTalk && self.ptt_down);
        diag_warn!(
            "event=connection_lost run={} cause={cause} code={} open_segments={} unsent={unsent} t_ms={now_ms}",
            self.run_id,
            code.map_or(-1, i32::from),
            self.segments.len()
        );
        self.finish_all(None, "connection_lost", "connection_lost", None, now_ms);
        self.phase = Phase::AwaitingSocket;
        self.reconnect = Some(Reconnect {
            attempt: 1,
            lost_ms: now_ms,
            last_hint_ms: None,
        });
        self.keepalive_ms = None;
        self.ping_ok = false;
        self.ping_pending = false;
        // A push-to-talk button still held stays held: the new connection is told on its `ready`.
        self.chunker.clear();
        self.barge_in = None;
        self.last_seq = None;
        // A new connection's audio is all wanted: what was cut belonged to the old one, which can no
        // longer reach the session.
        self.highest_segment = None;
        self.drop_through = None;
        self.guard_until_ms = 0;
        self.cues.speech.clear();
        self.cues.vad_speaking = false;
        self.cues.partial = false;
        // Once, here: a retry never sounds it again. (A reconnected alert still waiting is stale now.)
        self.cues.queued = None;
        self.start_alert(Cue::Lost, now_ms);
        vec![
            Action::DropSocket,
            Action::FlushPlayback,
            Action::State(StateEvent {
                state: NativeState::Connecting,
                reason: Some(reason::RECONNECTING.to_owned()),
                code: None,
                unsent,
            }),
            Action::Reconnect {
                after_ms: reconnect_backoff_ms(1),
            },
        ]
    }

    /// An attempt to reconnect failed: try again after the next wait, or give up once the connection
    /// has been gone for [`RECONNECT_GIVE_UP_MS`].
    fn retry_reconnect(&mut self, cause: &str, code: Option<u16>, now_ms: u64) -> Vec<Action> {
        let Some(reconnect) = self.reconnect.as_mut() else {
            return Vec::new();
        };
        let lost_for_ms = now_ms.saturating_sub(reconnect.lost_ms);
        diag_warn!(
            "event=reconnect_attempt_failed run={} attempt={} cause={cause} code={} lost_for_ms={lost_for_ms} t_ms={now_ms}",
            self.run_id,
            reconnect.attempt,
            code.map_or(-1, i32::from)
        );
        if lost_for_ms >= RECONNECT_GIVE_UP_MS {
            return self.give_up(now_ms);
        }
        reconnect.attempt += 1;
        let after_ms = reconnect_backoff_ms(reconnect.attempt);
        self.phase = Phase::AwaitingSocket;
        vec![Action::DropSocket, Action::Reconnect { after_ms }]
    }

    /// The connection has been gone for [`RECONNECT_GIVE_UP_MS`]: end the run, dropping any attempt under
    /// way, with the gave-up alert.
    fn give_up(&mut self, now_ms: u64) -> Vec<Action> {
        let Some(reconnect) = self.reconnect.take() else {
            return Vec::new();
        };
        let attempts = reconnect.attempt;
        let lost_for_ms = now_ms.saturating_sub(reconnect.lost_ms);
        let before = self.phase;
        self.phase = Phase::Stopped;
        diag_warn!(
            "event=reconnect_gave_up run={} attempts={attempts} lost_for_ms={lost_for_ms} t_ms={now_ms}",
            self.run_id
        );
        self.log_end(before, "reconnect", "gave_up", now_ms);
        // The one failure the listener must hear about: play the alert, and let the platform go once it
        // is over (the host holds the stop for that long). While a call or the listener's pause holds the
        // audio, nothing sounds and the platform stops at once.
        let stop = if self.start_alert(Cue::GaveUp, now_ms) {
            Action::StopPlatformAfter {
                after_ms: Cue::GaveUp.alert_ms().unwrap_or(0) + START_CUE_LATENCY_MS,
            }
        } else {
            Action::StopPlatform
        };
        vec![
            Action::CloseSocket,
            stop,
            state(NativeState::Stopped, Some(reason::SOCKET_CLOSED.to_owned())),
        ]
    }

    /// Starts a one-shot connection alert, unless a call or the listener's pause holds the audio. Returns
    /// whether it will sound. It does not depend on the cue settings.
    ///
    /// A `Reconnected` alert that comes while the `Lost` one still sounds waits for it to finish. The
    /// microphone stays held back while `Reconnected` sounds and for the start cue's tail after it, as for
    /// the start cue.
    fn start_alert(&mut self, cue: Cue, now_ms: u64) -> bool {
        let Some(length_ms) = cue.alert_ms() else {
            return false;
        };
        if self.paused() {
            return false;
        }
        // A newer alert always replaces one still waiting: a `lost` that never sounded is stale once the
        // connection is back, and a `reconnected` that never sounded is stale once it is lost again.
        self.cues.queued = None;
        let sounding = self
            .cues
            .alert
            .filter(|alert| alert.cue != cue && now_ms < alert.ends_ms);
        let from_ms = sounding.map_or(now_ms, |alert| alert.ends_ms);
        let ends_ms = from_ms.saturating_add(length_ms + START_CUE_LATENCY_MS);
        if cue == Cue::Reconnected {
            self.uplink_muted_until_ms = ends_ms.saturating_add(START_CUE_TAIL_MS);
        }
        if sounding.is_some() {
            self.cues.queued = Some(cue);
        } else {
            self.cues.alert = Some(Alert { cue, ends_ms });
        }
        true
    }

    pub fn handle(&mut self, input: Input, now_ms: u64) -> Vec<Action> {
        if self.phase == Phase::Stopped {
            return Vec::new();
        }
        if matches!(input, Input::GatewayText(_) | Input::GatewayBinary(_)) {
            // Anything at all from the gateway is proof of life, a `pong` or not.
            self.ping_pending = false;
        }
        if self.cues.alert.is_some_and(|alert| now_ms >= alert.ends_ms) {
            // The platform loops what it is handed: the alert is over, so stop the loop before it comes round.
            self.cues.alert = None;
            // A reconnected alert that waited for it sounds now.
            if let Some(cue) = self.cues.queued.take() {
                self.start_alert(cue, now_ms);
            }
        }
        if let Input::SegmentPlayed(id) = &input {
            self.cues.speech.remove(id);
        }
        if matches!(input, Input::Onset { .. }) {
            self.cues.speech.clear();
        }
        if self.cues.starting && now_ms >= self.cues.start_ends_ms {
            // The platform loops what it is handed: the beeps are done, so stop the loop before it comes round.
            self.cues.starting = false;
        }
        let mut actions = self.handle_input(input, now_ms);
        match self.cue_change() {
            // Silence first: before anything else the same input asks of the platform.
            Some(None) => actions.insert(0, Action::SetCue(None)),
            Some(request) => actions.push(Action::SetCue(request)),
            None => {}
        }
        actions
    }

    /// The cue to start, switch or stop, when it differs from what the platform was last told.
    fn cue_change(&mut self) -> Option<Option<CueRequest>> {
        let wanted = wanted(&CueInputs {
            settings: self.cues.settings,
            running: self.phase == Phase::Running && !self.paused(),
            turn: self.cues.turn,
            hearing: self.cues.vad_speaking
                || self.cues.partial
                || (self.mode == Mode::PushToTalk && self.ptt_down),
            speech_audible: !self.cues.speech.is_empty(),
            tool_backgrounded: self.cues.tool_backgrounded,
            starting: self.cues.starting,
            // Only while the audio is not held, and after the end only the gave-up alert (the platform
            // stop that follows it is the host's to time).
            alert: self
                .cues
                .alert
                .filter(|alert| {
                    !self.paused() && (self.phase != Phase::Stopped || alert.cue == Cue::GaveUp)
                })
                .map(|alert| alert.cue),
        });
        if wanted != Some(Cue::Start) {
            // Over, or silenced (off, paused, heard): the beeps are never picked up again partway.
            self.cues.starting = false;
        }
        if wanted == self.cues.playing {
            return None;
        }
        diag_debug!(
            "event=cue_change run={} cue={:?} previous={:?}",
            self.run_id,
            wanted,
            self.cues.playing
        );
        self.cues.playing = wanted;
        let settings_volume = self.cues.settings.volume;
        Some(wanted.map(|cue| CueRequest {
            cue,
            // An alert is never quieter than 0.3, whatever the cue settings say.
            volume: if cue.is_alert() {
                alert_volume(settings_volume)
            } else {
                settings_volume
            },
        }))
    }

    fn handle_input(&mut self, input: Input, now_ms: u64) -> Vec<Action> {
        match input {
            Input::SocketOpened => {
                if self.phase != Phase::AwaitingSocket {
                    return Vec::new();
                }
                self.phase = Phase::AwaitingReady;
                diag_info!(
                    "event=hello_sent run={} protocol={PROTOCOL_VERSION} mode={:?} t_ms={now_ms}",
                    self.run_id,
                    self.mode
                );
                vec![Action::SendText(
                    ClientFrame::Hello {
                        protocol: PROTOCOL_VERSION,
                        mode: self.mode,
                        client: "native",
                    }
                    .to_json(),
                )]
            }
            Input::SocketClosed { code, reason } => {
                let was_reconnecting = self.reconnect.is_some();
                if was_reconnecting {
                    if worth_reconnecting(code) {
                        return self.retry_reconnect("socket_closed", code, now_ms);
                    }
                    // A deliberate ending instead (in use by someone else, access lost, no pairing any
                    // more, ...): that is the end, reported with its code as any closed connection is.
                    self.reconnect = None;
                } else if self.phase == Phase::Running && worth_reconnecting(code) {
                    return self.begin_reconnect("socket_closed", code, now_ms);
                }
                // A session that was getting its connection back had one: its end is a closed connection,
                // not a start that failed, whichever attempt it fell on.
                let connected = was_reconnecting || self.phase != Phase::AwaitingSocket;
                let before = self.phase;
                self.phase = Phase::Stopped;
                diag_warn!(
                    "event=socket_closed run={} connected={connected} code={} reason={:?} t_ms={now_ms}",
                    self.run_id,
                    code.map_or(-1, i32::from),
                    reason.chars().take(64).collect::<String>(),
                );
                self.log_end(before, "socket_closed", "socket_closed", now_ms);
                vec![
                    Action::StopPlatform,
                    Action::State(StateEvent {
                        state: NativeState::Stopped,
                        reason: Some(
                            if connected {
                                reason::SOCKET_CLOSED
                            } else {
                                reason::ERROR
                            }
                            .to_owned(),
                        ),
                        // Only a socket that was open reports why it closed.
                        code: if connected { code } else { None },
                        unsent: false,
                    }),
                ]
            }
            Input::GatewayText(text) => self.gateway_text(text, now_ms),
            Input::GatewayBinary(bytes) => {
                if self.phase != Phase::Running {
                    return Vec::new();
                }
                let frame = match parse_down_frame(&bytes) {
                    Ok(frame) => frame,
                    Err(error) => {
                        self.totals.down_invalid += 1;
                        if self.totals.down_invalid.is_power_of_two() {
                            diag_warn!(
                                "event=down_frame_invalid run={} error={error:?} bytes={} count={} t_ms={now_ms}",
                                self.run_id,
                                bytes.len(),
                                self.totals.down_invalid
                            );
                        }
                        return Vec::new();
                    }
                };
                self.note_seq(frame.seq, now_ms);
                if self.dropped(frame.segment_id, now_ms, "audio") {
                    self.totals.down_dropped += 1;
                    diag_debug!(
                        "event=down_frame_dropped run={} seq={} segment={} bytes={} t_ms={now_ms}",
                        self.run_id,
                        frame.seq,
                        frame.segment_id,
                        frame.pcm.len()
                    );
                    return Vec::new();
                }
                self.highest_segment = Some(
                    self.highest_segment
                        .map_or(frame.segment_id, |h| h.max(frame.segment_id)),
                );
                if frame.pcm.is_empty() {
                    diag_debug!(
                        "event=down_frame_empty run={} seq={} segment={} t_ms={now_ms}",
                        self.run_id,
                        frame.seq,
                        frame.segment_id
                    );
                    return Vec::new();
                }
                self.totals.down_frames += 1;
                self.totals.down_bytes += frame.pcm.len() as u64;
                let stats = self.segments.entry(frame.segment_id).or_default();
                let gap_ms = if stats.frames == 0 {
                    0
                } else {
                    now_ms.saturating_sub(stats.last_frame_ms)
                };
                if stats.first_frame_ms.is_none() {
                    stats.first_frame_ms = Some(now_ms);
                    diag_info!(
                        "event=segment_first_frame run={} segment={} seq={} bytes={} since_announce_ms={} t_ms={now_ms}",
                        self.run_id,
                        frame.segment_id,
                        frame.seq,
                        frame.pcm.len(),
                        opt(stats.announced_ms.map(|at| now_ms.saturating_sub(at))),
                    );
                }
                stats.frames += 1;
                stats.bytes += frame.pcm.len() as u64;
                stats.max_gap_ms = stats.max_gap_ms.max(gap_ms);
                stats.last_frame_ms = now_ms;
                diag_debug!(
                    "event=down_frame run={} seq={} segment={} bytes={} frames={} gap_ms={gap_ms} t_ms={now_ms}",
                    self.run_id,
                    frame.seq,
                    frame.segment_id,
                    frame.pcm.len(),
                    stats.frames
                );
                self.trim_segments(now_ms);
                vec![Action::Play {
                    segment_id: frame.segment_id,
                    pcm: frame.pcm,
                }]
            }
            Input::Capture(bytes) => {
                if !self.sending() || now_ms < self.uplink_muted_until_ms {
                    self.totals.up_discarded_bytes += bytes.len() as u64;
                    self.chunker.clear();
                    return Vec::new();
                }
                let frames: Vec<Action> = self
                    .chunker
                    .push(&bytes)
                    .into_iter()
                    .map(Action::SendBinary)
                    .collect();
                self.totals.up_frames += frames.len() as u64;
                frames
            }
            Input::Onset {
                segment_id,
                played_ms,
            } => {
                // While paused the held sentence stays held: nothing is listened for, so an onset the
                // platform still reports (a mute that did not silence the input) cannot cut it.
                if self.phase != Phase::Running || self.paused() {
                    diag_debug!(
                        "event=barge_in_ignored run={} phase={:?} paused={} t_ms={now_ms}",
                        self.run_id,
                        self.phase,
                        self.paused()
                    );
                    return Vec::new();
                }
                self.interrupt(now_ms);
                self.totals.barge_ins += 1;
                self.barge_in = Some(BargeIn {
                    at_ms: now_ms,
                    answered: false,
                });
                diag_info!(
                    "event=barge_in_sent run={} segment={} played_ms={played_ms} drop_through={} guard_ms={INTERRUPT_GUARD_MS} open_segments={} t_ms={now_ms}",
                    self.run_id,
                    opt(segment_id.map(u64::from)),
                    opt(self.drop_through.map(u64::from)),
                    self.segments.len()
                );
                self.finish_all(
                    segment_id,
                    "cut_onset",
                    "discarded_by_onset",
                    Some(played_ms),
                    now_ms,
                );
                vec![Action::SendText(
                    ClientFrame::BargeIn {
                        segment_id,
                        played_ms,
                    }
                    .to_json(),
                )]
            }
            Input::SegmentPlayed(segment_id) => {
                if self.phase != Phase::Running
                    || self
                        .drop_through
                        .is_some_and(|through| segment_id <= through)
                {
                    diag_info!(
                        "event=played_suppressed run={} segment={segment_id} drop_through={} t_ms={now_ms}",
                        self.run_id,
                        opt(self.drop_through.map(u64::from))
                    );
                    self.segments.remove(&segment_id);
                    return Vec::new();
                }
                self.finish_segment(segment_id, "played", None, now_ms);
                diag_debug!(
                    "event=played_sent run={} segment={segment_id} t_ms={now_ms}",
                    self.run_id
                );
                vec![Action::SendText(
                    ClientFrame::Played { segment_id }.to_json(),
                )]
            }
            Input::PlaybackIssue {
                kind,
                segment_id,
                stalled_ms,
                pending_ms,
                detail,
            } => {
                let Some(kind) = playback_issue_kind(&kind) else {
                    return Vec::new();
                };
                if self.phase != Phase::Running {
                    return Vec::new();
                }
                let detail = clean_issue_detail(&detail);
                diag_warn!(
                    "event=playback_issue run={} kind={kind} segment={} stalled_ms={stalled_ms} pending_ms={pending_ms} {detail} t_ms={now_ms}",
                    self.run_id,
                    opt(segment_id.map(u64::from)),
                );
                vec![Action::SendText(
                    ClientFrame::PlaybackIssue {
                        kind,
                        segment_id,
                        stalled_ms,
                        pending_ms,
                        detail,
                    }
                    .to_json(),
                )]
            }
            Input::DecisionReply { decision_id, reply } => {
                // A tap is for the connection it was drawn on: while one is being got back there is nothing to
                // send it on, and the gateway tells the page where the decision stands once it is back.
                let Some(reply) = decision_reply_word(&reply) else {
                    return Vec::new();
                };
                if self.phase != Phase::Running
                    || self.reconnect.is_some()
                    || !valid_decision_id(&decision_id)
                {
                    return Vec::new();
                }
                diag_info!(
                    "event=decision_reply run={} reply={reply} t_ms={now_ms}",
                    self.run_id
                );
                vec![Action::SendText(
                    ClientFrame::DecisionReply { decision_id, reply }.to_json(),
                )]
            }
            Input::Ptt { down } => {
                // While the connection is being got back the button is only remembered: the new connection
                // is told on its `ready` if it is still held.
                if self.reconnect.is_some() && self.mode == Mode::PushToTalk && !self.paused() {
                    self.ptt_down = down;
                    return Vec::new();
                }
                if self.phase != Phase::Running
                    || self.mode != Mode::PushToTalk
                    || self.paused()
                    || self.ptt_down == down
                {
                    return Vec::new();
                }
                self.ptt_down = down;
                if !down {
                    self.chunker.clear();
                }
                diag_info!("event=ptt run={} down={down} t_ms={now_ms}", self.run_id);
                vec![Action::SendText(
                    if down {
                        ClientFrame::PttDown
                    } else {
                        ClientFrame::PttUp
                    }
                    .to_json(),
                )]
            }
            Input::Stop { reason } => {
                let mapped = reason::of_stop(&reason);
                diag_info!(
                    "event=stop_requested run={} requested={reason} reason={mapped} t_ms={now_ms}",
                    self.run_id
                );
                self.stop(mapped, now_ms)
            }
            Input::ReadyTimeout => {
                if self.phase == Phase::AwaitingReady && self.reconnect.is_some() {
                    self.retry_reconnect("ready_timeout", None, now_ms)
                } else if self.phase == Phase::AwaitingReady {
                    diag_warn!(
                        "event=ready_timeout run={} t_ms={now_ms} timeout_ms={READY_TIMEOUT_MS}",
                        self.run_id
                    );
                    self.stop(reason::ERROR, now_ms)
                } else {
                    Vec::new()
                }
            }
            Input::GatewaySilent { silent_ms } => {
                if self.phase != Phase::Running {
                    return Vec::new();
                }
                diag_warn!(
                    "event=gateway_silent run={} silent_ms={silent_ms} limit_ms={} t_ms={now_ms}",
                    self.run_id,
                    opt(self.silence_limit_ms())
                );
                self.begin_reconnect("silent", None, now_ms)
            }
            Input::NetworkChanged { available } => self.network_changed(available, now_ms),
            Input::GiveUpDue => match self.give_up_at_ms() {
                Some(at_ms) if now_ms >= at_ms => self.give_up(now_ms),
                _ => Vec::new(),
            },
            Input::PingTimeout => {
                if !self.ping_pending || self.phase != Phase::Running {
                    return Vec::new();
                }
                self.ping_pending = false;
                diag_warn!(
                    "event=ping_timeout run={} timeout_ms={PING_TIMEOUT_MS} t_ms={now_ms}",
                    self.run_id
                );
                self.begin_reconnect("ping", None, now_ms)
            }
            Input::InterruptionBegan => {
                if !self.live() || self.interrupted {
                    return Vec::new();
                }
                let was_paused = self.paused();
                self.interrupted = true;
                diag_info!(
                    "event=interruption_began run={} ptt_down={} user_paused={} t_ms={now_ms}",
                    self.run_id,
                    self.ptt_down,
                    self.user_paused
                );
                if was_paused {
                    // Playback is already held by the listener's pause; a call only changes what the control says.
                    return self.offline(vec![state(
                        NativeState::Paused,
                        Some(reason::INTERRUPTION.to_owned()),
                    )]);
                }
                let actions = self.pause_began(now_ms);
                self.offline(actions)
            }
            Input::InterruptionEnded { suspended_ms } => {
                if !self.live() || !self.interrupted {
                    return Vec::new();
                }
                self.interrupted = false;
                diag_info!(
                    "event=interruption_ended run={} suspended_ms={suspended_ms} user_paused={} t_ms={now_ms}",
                    self.run_id,
                    self.user_paused
                );
                if self.user_paused {
                    // The listener's pause goes on: only what the control says changes.
                    return self.offline(vec![state(
                        NativeState::Paused,
                        Some(reason::USER_PAUSE.to_owned()),
                    )]);
                }
                // Playback was held since the first pause began, which may be before the call did.
                let held = now_ms.saturating_sub(self.paused_at_ms);
                let actions = self.resumed(suspended_ms.max(held));
                self.offline(actions)
            }
            Input::UserPause => {
                if !self.live() || self.user_paused {
                    return Vec::new();
                }
                let was_paused = self.paused();
                self.user_paused = true;
                self.user_paused_at_ms = now_ms;
                diag_info!(
                    "event=user_pause run={} ptt_down={} interrupted={} t_ms={now_ms}",
                    self.run_id,
                    self.ptt_down,
                    self.interrupted
                );
                if was_paused {
                    // A call already holds everything and the control already says so.
                    return Vec::new();
                }
                let actions = self.pause_began(now_ms);
                self.offline(actions)
            }
            Input::UserResume => {
                if !self.live() || !self.user_paused {
                    return Vec::new();
                }
                self.user_paused = false;
                let held = now_ms.saturating_sub(self.paused_at_ms);
                diag_info!(
                    "event=user_resume run={} suspended_ms={held} interrupted={} t_ms={now_ms}",
                    self.run_id,
                    self.interrupted
                );
                if self.interrupted {
                    // Waits for the call to end: nothing is heard or said until then.
                    return Vec::new();
                }
                let actions = self.resumed(held);
                self.offline(actions)
            }
            Input::UserPauseTimeout => {
                let held = now_ms.saturating_sub(self.user_paused_at_ms);
                if !self.live() || !self.user_paused || held < USER_PAUSE_HOLD_MS {
                    return Vec::new();
                }
                diag_info!(
                    "event=user_pause_timeout run={} held_ms={held} t_ms={now_ms}",
                    self.run_id
                );
                self.stop(reason::USER, now_ms)
            }
        }
    }

    /// A pause has just begun while none was on: playback is held, the microphone is let go and a
    /// held push-to-talk button released. The second pause to begin does none of this.
    fn pause_began(&mut self, now_ms: u64) -> Vec<Action> {
        self.paused_at_ms = now_ms;
        self.chunker.clear();
        // A connection alert is a moment, not a state: a pause cuts it and a resume does not play it again.
        let reconnected_pending = self.cues.alert.is_some_and(|a| a.cue == Cue::Reconnected)
            || self.cues.queued == Some(Cue::Reconnected);
        self.cues.alert = None;
        self.cues.queued = None;
        if reconnected_pending && !self.cues.starting {
            // The microphone was held back for that alert; nothing is left to wait for.
            self.uplink_muted_until_ms = 0;
        }
        let mut actions = vec![Action::PausePlayback];
        if self.ptt_down {
            self.ptt_down = false;
            actions.push(Action::SendText(ClientFrame::PttUp.to_json()));
        }
        actions.push(state(
            NativeState::Paused,
            Some(self.pause_reason().to_owned()),
        ));
        actions
    }

    /// Both pauses are over: playback carries on and the gateway is told how long it was held.
    fn resumed(&mut self, suspended_ms: u64) -> Vec<Action> {
        vec![
            Action::ResumePlayback,
            Action::SendText(ClientFrame::Resume { suspended_ms }.to_json()),
            state(NativeState::Running, None),
        ]
    }

    /// The device's network changed (the platform's "default network lost" / "network available").
    fn network_changed(&mut self, available: bool, now_ms: u64) -> Vec<Action> {
        diag_info!(
            "event=network_changed run={} available={available} phase={:?} reconnecting={} t_ms={now_ms}",
            self.run_id,
            self.phase,
            self.reconnect.is_some()
        );
        if !available {
            // Already getting the connection back, or not connected yet: nothing more to lose.
            if self.phase == Phase::Running {
                return self.begin_reconnect("network_lost", None, now_ms);
            }
            return Vec::new();
        }
        if let Some(reconnect) = self.reconnect.as_mut() {
            // A network coming back skips the wait. An attempt whose socket is already open is left to its
            // `ready`: the network is evidently there.
            if self.phase != Phase::AwaitingSocket
                || reconnect
                    .last_hint_ms
                    .is_some_and(|at| now_ms.saturating_sub(at) < NETWORK_HINT_SPACING_MS)
            {
                return Vec::new();
            }
            reconnect.last_hint_ms = Some(now_ms);
            return vec![Action::DropSocket, Action::Reconnect { after_ms: 0 }];
        }
        // A new or changed network under a socket that still looks open: ask whether it is alive. Only a
        // gateway that said it answers; the keepalive watchdog covers the rest.
        if self.phase == Phase::Running && self.ping_ok && !self.ping_pending {
            let id = self.next_ping_id;
            self.next_ping_id = self.next_ping_id.wrapping_add(1).max(1);
            self.ping_pending = true;
            return vec![Action::SendText(ClientFrame::Ping { id }.to_json())];
        }
        Vec::new()
    }

    fn gateway_text(&mut self, text: String, now_ms: u64) -> Vec<Action> {
        let Some(frame) = GatewayFrame::parse(&text) else {
            diag_debug!(
                "event=gateway_text_ignored run={} chars={} t_ms={now_ms}",
                self.run_id,
                text.chars().count()
            );
            return Vec::new();
        };
        let mut actions = vec![Action::Forward(text)];
        match frame {
            GatewayFrame::Ready(ready) => {
                if self.phase != Phase::AwaitingReady && self.phase != Phase::Running {
                    return actions;
                }
                diag_info!(
                    "event=ready run={} protocol={} expected_protocol={PROTOCOL_VERSION} input_ok={} output_ok={} threshold={} min_speech_ms={} cues_enabled={} cues_volume={} phase={:?} t_ms={now_ms}",
                    self.run_id,
                    ready.protocol,
                    ready.input_ok,
                    ready.output_ok,
                    ready.onset.threshold,
                    ready.onset.min_speech_ms,
                    ready.cues.enabled,
                    ready.cues.volume,
                    self.phase
                );
                if ready.protocol != PROTOCOL_VERSION || !ready.input_ok || !ready.output_ok {
                    diag_warn!("event=ready_rejected run={} t_ms={now_ms}", self.run_id);
                    actions.extend(self.stop(reason::ERROR, now_ms));
                    return actions;
                }
                // A reconnection's `ready` is not the start of voice mode: no start beeps, no microphone hold-back.
                let first_ready = self.phase == Phase::AwaitingReady && self.reconnect.is_none();
                self.phase = Phase::Running;
                self.keepalive_ms = ready.keepalive_ms;
                self.ping_ok = ready.ping;
                self.ping_pending = false;
                let reconnected = self.reconnect.is_some();
                if let Some(reconnect) = self.reconnect.take() {
                    let suspended_ms = now_ms.saturating_sub(reconnect.lost_ms);
                    diag_info!(
                        "event=reconnected run={} attempts={} suspended_ms={suspended_ms} t_ms={now_ms}",
                        self.run_id,
                        reconnect.attempt
                    );
                    // Asks the gateway for the replies that finished while this client was away. While a call or
                    // the listener holds everything the ask waits for the end of the pause, which tells the gateway
                    // how long it was held (counted from when the pause began, before the connection was lost).
                    if !self.paused() {
                        actions.push(Action::SendText(
                            ClientFrame::Resume { suspended_ms }.to_json(),
                        ));
                    }
                    if self.mode == Mode::PushToTalk && self.ptt_down && !self.paused() {
                        actions.push(Action::SendText(ClientFrame::PttDown.to_json()));
                    }
                }
                self.cues = CueState {
                    settings: ready.cues,
                    // What the platform plays carries over, so a second `ready` can still stop it.
                    playing: self.cues.playing,
                    // So does a start cue still sounding: a repeated `ready` neither restarts nor cuts it.
                    starting: self.cues.starting,
                    start_ends_ms: self.cues.start_ends_ms,
                    // And so does a connection alert still sounding (a repeated `ready` does not cut it).
                    alert: self.cues.alert,
                    queued: self.cues.queued,
                    ..CueState::new()
                };
                if first_ready && ready.cues.enabled && ready.cues.volume > 0.0 {
                    // Live and listening: three beeps, once. Not on a repeated `ready`, nor when cues are off.
                    self.cues.starting = true;
                    self.cues.start_ends_ms =
                        now_ms.saturating_add(START_CUE_MS + START_CUE_LATENCY_MS);
                    self.uplink_muted_until_ms =
                        self.cues.start_ends_ms.saturating_add(START_CUE_TAIL_MS);
                }
                if reconnected {
                    // The connection is back: say so, once.
                    self.start_alert(Cue::Reconnected, now_ms);
                }
                actions.push(Action::ConfigureOnset(ready.onset));
                let reason = self.paused().then(|| self.pause_reason().to_owned());
                actions.push(state(self.state(), reason));
            }
            GatewayFrame::StopPlayback { new_reply } => {
                if self.phase == Phase::Running {
                    self.totals.stop_playbacks += 1;
                    let since_barge_in = self.barge_in.map(|b| now_ms.saturating_sub(b.at_ms));
                    if let Some(barge_in) = self.barge_in.as_mut() {
                        barge_in.answered = true;
                    }
                    diag_info!(
                        "event=stop_playback_received run={} new_reply={new_reply} since_barge_in_ms={} open_segments={} highest_segment={} drop_through_before={} t_ms={now_ms}",
                        self.run_id,
                        opt(since_barge_in),
                        self.segments.len(),
                        opt(self.highest_segment.map(u64::from)),
                        opt(self.drop_through.map(u64::from)),
                    );
                    self.finish_all(
                        None,
                        "stopped_by_gateway",
                        "stopped_by_gateway",
                        None,
                        now_ms,
                    );
                    self.interrupt(now_ms);
                    self.cues.speech.clear();
                    if new_reply {
                        // The gateway cut the old reply and goes on to speak the new one on this same
                        // socket, in order: the guard window would throw the new text away.
                        self.guard_until_ms = 0;
                    }
                    actions.push(Action::FlushPlayback);
                }
            }
            GatewayFrame::SegmentStart { segment_id } => {
                if let Some(barge_in) = self.barge_in.filter(|b| !b.answered) {
                    // The gateway went on speaking after this client stopped its own playback and told it so.
                    diag_warn!(
                        "event=segment_start_after_unanswered_barge_in run={} segment={segment_id} since_barge_in_ms={} t_ms={now_ms}",
                        self.run_id,
                        now_ms.saturating_sub(barge_in.at_ms)
                    );
                    self.barge_in = None;
                }
                diag_debug!(
                    "event=segment_start run={} segment={segment_id} highest_segment={} drop_through={} t_ms={now_ms}",
                    self.run_id,
                    opt(self.highest_segment.map(u64::from)),
                    opt(self.drop_through.map(u64::from)),
                );
                if self.phase == Phase::Running && !self.dropped(segment_id, now_ms, "start") {
                    self.segments.entry(segment_id).or_default().announced_ms = Some(now_ms);
                    self.highest_segment = Some(
                        self.highest_segment
                            .map_or(segment_id, |h| h.max(segment_id)),
                    );
                    self.cues.speech.insert(segment_id);
                }
            }
            GatewayFrame::Turn(turn) => {
                diag_info!(
                    "event=turn run={} state={turn:?} t_ms={now_ms}",
                    self.run_id
                );
                // A new turn state is new work: only the tool running when the task was announced counts as moved.
                self.cues.turn = turn;
                self.cues.tool_backgrounded = false;
                if turn == Turn::Idle {
                    self.cues.speech.clear();
                }
                if turn == Turn::Thinking {
                    self.cues.partial = false;
                }
            }
            GatewayFrame::Vad { speaking } => {
                diag_info!(
                    "event=vad run={} speaking={speaking} playing_segments={} t_ms={now_ms}",
                    self.run_id,
                    self.cues.speech.len()
                );
                self.cues.vad_speaking = speaking
            }
            GatewayFrame::Transcript { live } => {
                diag_debug!(
                    "event=transcript run={} live={live} t_ms={now_ms}",
                    self.run_id
                );
                self.cues.partial = live
            }
            GatewayFrame::Background => {
                if self.cues.turn == Turn::Working {
                    self.cues.tool_backgrounded = true;
                }
            }
            GatewayFrame::SegmentEnd { segment_id } => {
                if self.phase == Phase::Running && !self.dropped(segment_id, now_ms, "end") {
                    match self.segments.get(&segment_id) {
                        Some(stats) => diag_info!(
                            "event=segment_received run={} segment={segment_id} frames={} bytes={} audio_ms={} first_frame_ms={} span_ms={} max_frame_gap_ms={} t_ms={now_ms}",
                            self.run_id,
                            stats.frames,
                            stats.bytes,
                            stats.audio_ms(),
                            opt(stats
                                .first_frame_ms
                                .zip(stats.announced_ms)
                                .map(|(first, announced)| first.saturating_sub(announced))),
                            opt(stats.announced_ms.map(|at| now_ms.saturating_sub(at))),
                            stats.max_gap_ms,
                        ),
                        None => diag_info!(
                            "event=segment_received run={} segment={segment_id} frames=0 bytes=0 audio_ms=0 t_ms={now_ms}",
                            self.run_id
                        ),
                    }
                    actions.push(Action::SegmentEnd(segment_id));
                }
            }
            // The frame is forwarded above; the gateway closes the socket next.
            GatewayFrame::Detached { reason } => {
                diag_warn!(
                    "event=detached run={} reason={reason:?} t_ms={now_ms}",
                    self.run_id
                );
            }
            GatewayFrame::Other => {}
        }
        actions
    }
}

fn state(state: NativeState, reason: Option<String>) -> Action {
    Action::State(StateEvent {
        state,
        reason,
        code: None,
        unsent: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::UP_FRAME_BYTES;

    const READY: &str = r#"{"type":"ready","protocol":1,"sessionId":"s","input":{"encoding":"pcm16","sampleRate":16000},"output":{"encoding":"pcm16","sampleRate":24000},"stt":{"provider":"x","partials":true},"tts":{"provider":"y","voice":null},"onset":{"threshold":0.08,"minSpeechMs":240},"backgrounding":"native","limits":{"maxUtteranceSeconds":60}}"#;

    fn down(segment: u32, pcm: &[u8]) -> Vec<u8> {
        let mut bytes = vec![1, 0, 0, 0];
        bytes.extend_from_slice(&segment.to_le_bytes());
        bytes.extend_from_slice(pcm);
        bytes
    }

    /// A session that is running with the start cue long over, so tests of everything else, on small
    /// made-up clocks, see neither the beeps nor the microphone hold-back. `starting_session` keeps them.
    fn running(mode: Mode) -> Session {
        let mut session = starting_session(mode, READY);
        session.start_cue_over();
        session
    }

    fn starting_session(mode: Mode, ready: &str) -> Session {
        let mut session = Session::new(mode);
        session.handle(Input::SocketOpened, 0);
        session.handle(Input::GatewayText(ready.into()), 0);
        assert_eq!(session.state(), NativeState::Running);
        session
    }

    fn texts(actions: &[Action]) -> Vec<String> {
        actions
            .iter()
            .filter_map(|a| match a {
                Action::SendText(t) => Some(t.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn opening_the_socket_sends_hello_as_the_native_client() {
        let mut session = Session::new(Mode::HandsFree);
        assert_eq!(session.begin(), vec![state(NativeState::Connecting, None)]);
        let actions = session.handle(Input::SocketOpened, 0);
        assert_eq!(
            texts(&actions),
            vec![r#"{"type":"hello","protocol":1,"mode":"hands-free","client":"native"}"#]
        );
    }

    #[test]
    fn ready_configures_the_onset_detector_and_starts_the_session() {
        let mut session = Session::new(Mode::HandsFree);
        session.handle(Input::SocketOpened, 0);
        let actions = session.handle(Input::GatewayText(READY.into()), 0);
        assert_eq!(actions[0], Action::Forward(READY.into()));
        assert!(actions.contains(&Action::ConfigureOnset(Onset {
            threshold: 0.08,
            min_speech_ms: 240
        })));
        assert!(actions.contains(&state(NativeState::Running, None)));
    }

    #[test]
    fn a_gateway_that_never_sends_ready_ends_the_session_with_an_error() {
        let mut session = Session::new(Mode::HandsFree);
        session.handle(Input::SocketOpened, 0);
        let actions = session.handle(Input::ReadyTimeout, READY_TIMEOUT_MS);
        assert!(session.is_stopped());
        assert_eq!(texts(&actions), vec![r#"{"type":"bye"}"#]);
        assert!(actions.contains(&Action::CloseSocket));
        assert!(actions.contains(&Action::StopPlatform));
        assert!(actions.contains(&state(NativeState::Stopped, Some("error".into()))));
    }

    #[test]
    fn the_ready_timeout_is_ignored_once_ready_arrived_or_the_session_ended() {
        let mut running = running(Mode::HandsFree);
        assert!(running
            .handle(Input::ReadyTimeout, READY_TIMEOUT_MS)
            .is_empty());
        assert_eq!(running.state(), NativeState::Running);
        let mut stopped = Session::new(Mode::HandsFree);
        stopped.handle(
            Input::Stop {
                reason: "user".into(),
            },
            0,
        );
        assert!(stopped
            .handle(Input::ReadyTimeout, READY_TIMEOUT_MS)
            .is_empty());
    }

    #[test]
    fn a_ready_with_another_audio_format_ends_the_session() {
        let mut session = Session::new(Mode::HandsFree);
        session.handle(Input::SocketOpened, 0);
        let odd = READY.replace("24000", "48000");
        let actions = session.handle(Input::GatewayText(odd), 0);
        assert!(session.is_stopped());
        assert!(actions.contains(&Action::CloseSocket));
        assert!(actions.contains(&Action::StopPlatform));
        assert!(actions.contains(&state(NativeState::Stopped, Some("error".into()))));
    }

    #[test]
    fn gateway_frames_are_forwarded_unchanged_and_garbage_is_dropped() {
        let mut session = running(Mode::HandsFree);
        let frame =
            r#"{"type":"transcript","utteranceId":"u","text":"hi","final":true,"extra":[1]}"#;
        assert_eq!(
            session.handle(Input::GatewayText(frame.into()), 1),
            vec![Action::Forward(frame.into())]
        );
        assert!(session
            .handle(Input::GatewayText("not json".into()), 1)
            .is_empty());
        assert!(session
            .handle(Input::GatewayText("{}".into()), 1)
            .is_empty());
    }

    #[test]
    fn a_decision_frame_is_forwarded_to_the_web_ui_and_changes_nothing_else() {
        let mut session = running(Mode::HandsFree);
        let frame = r#"{"type":"decision","decisionId":"dec_000000000001","phase":"listening","question":"Which?"}"#;
        assert_eq!(
            session.handle(Input::GatewayText(frame.into()), 1),
            vec![Action::Forward(frame.into())]
        );
        // Capture still flows: the frame did not pause, mute or stop anything.
        assert_eq!(session.handle(Input::Capture(vec![7; UP_FRAME_BYTES]), 2).len(), 1);
    }

    #[test]
    fn a_decision_tap_is_sent_to_the_gateway_as_a_decision_reply_in_either_mode() {
        for mode in [Mode::HandsFree, Mode::PushToTalk] {
            let mut session = running(mode);
            for reply in ["yes", "no", "cancel"] {
                let sent = session.handle(
                    Input::DecisionReply {
                        decision_id: "dec_000000000001".into(),
                        reply: reply.into(),
                    },
                    1,
                );
                assert_eq!(
                    texts(&sent),
                    vec![format!(
                        r#"{{"type":"decision_reply","decisionId":"dec_000000000001","reply":"{reply}"}}"#
                    )]
                );
            }
        }
    }

    #[test]
    fn a_decision_tap_that_cannot_be_sent_is_dropped_not_queued() {
        let tap = |id: &str, reply: &str| Input::DecisionReply {
            decision_id: id.into(),
            reply: reply.into(),
        };
        // Before the gateway said ready there is no call to answer on.
        let mut early = Session::new(Mode::HandsFree);
        early.handle(Input::SocketOpened, 0);
        assert!(early.handle(tap("dec_000000000001", "yes"), 0).is_empty());
        // Nothing but the three words and a plain id is ever put in a frame.
        let mut session = running(Mode::HandsFree);
        for (id, reply) in [
            ("dec_000000000001", "send it now"),
            ("dec_000000000001", "Yes"),
            ("", "yes"),
            ("dec_1\"}", "yes"),
        ] {
            assert!(session.handle(tap(id, reply), 1).is_empty());
        }
        // While the connection is being got back there is nothing to send it on, and it is not held for the new one.
        lost(&mut session, None, 0);
        assert!(session.handle(tap("dec_000000000001", "yes"), 2).is_empty());
    }

    #[test]
    fn hands_free_capture_is_sent_continuously_in_exact_frames() {
        let mut session = running(Mode::HandsFree);
        let actions = session.handle(Input::Capture(vec![7; UP_FRAME_BYTES * 2 + 10]), 1);
        assert_eq!(actions.len(), 2);
        assert!(actions
            .iter()
            .all(|a| matches!(a, Action::SendBinary(f) if f.len() == UP_FRAME_BYTES)));
    }

    #[test]
    fn capture_is_not_sent_before_ready() {
        let mut session = Session::new(Mode::HandsFree);
        session.handle(Input::SocketOpened, 0);
        assert!(session.handle(Input::Capture(vec![0; 640]), 0).is_empty());
    }

    #[test]
    fn push_to_talk_sends_audio_only_between_down_and_up() {
        let mut session = running(Mode::PushToTalk);
        assert!(session.handle(Input::Capture(vec![0; 640]), 1).is_empty());
        let down = session.handle(Input::Ptt { down: true }, 2);
        assert_eq!(texts(&down), vec![r#"{"type":"ptt_down"}"#]);
        assert_eq!(session.handle(Input::Capture(vec![0; 640]), 3).len(), 1);
        let up = session.handle(Input::Ptt { down: false }, 4);
        assert_eq!(texts(&up), vec![r#"{"type":"ptt_up"}"#]);
        assert!(session.handle(Input::Capture(vec![0; 640]), 5).is_empty());
    }

    #[test]
    fn ptt_is_ignored_in_hands_free_and_repeats_are_not_resent() {
        let mut hands_free = running(Mode::HandsFree);
        assert!(hands_free.handle(Input::Ptt { down: true }, 1).is_empty());
        let mut ptt = running(Mode::PushToTalk);
        assert_eq!(ptt.handle(Input::Ptt { down: true }, 1).len(), 1);
        assert!(ptt.handle(Input::Ptt { down: true }, 2).is_empty());
    }

    #[test]
    fn down_audio_becomes_playback_and_bad_frames_are_dropped() {
        let mut session = running(Mode::HandsFree);
        assert_eq!(
            session.handle(Input::GatewayBinary(down(1, &[1, 2, 3, 4])), 1),
            vec![Action::Play {
                segment_id: 1,
                pcm: vec![1, 2, 3, 4]
            }]
        );
        assert!(session
            .handle(Input::GatewayBinary(vec![9; 3]), 1)
            .is_empty());
        assert!(session
            .handle(Input::GatewayBinary(down(1, &[])), 1)
            .is_empty());
        let mut early = Session::new(Mode::HandsFree);
        early.handle(Input::SocketOpened, 0);
        assert!(early
            .handle(Input::GatewayBinary(down(1, &[1, 2])), 0)
            .is_empty());
    }

    #[test]
    fn segment_end_is_passed_to_playback_so_it_can_report_played() {
        let mut session = running(Mode::HandsFree);
        let end = r#"{"type":"segment_end","segmentId":4}"#;
        let actions = session.handle(Input::GatewayText(end.into()), 1);
        assert_eq!(
            actions,
            vec![Action::Forward(end.into()), Action::SegmentEnd(4)]
        );
        assert_eq!(
            texts(&session.handle(Input::SegmentPlayed(4), 2)),
            vec![r#"{"type":"played","segmentId":4}"#]
        );
    }

    #[test]
    fn onset_reports_a_barge_in_and_drops_the_interrupted_reply() {
        let mut session = running(Mode::HandsFree);
        session.handle(
            Input::GatewayText(
                r#"{"type":"segment_start","segmentId":3,"messageId":null,"text":"x"}"#.into(),
            ),
            10,
        );
        session.handle(Input::GatewayBinary(down(3, &[1, 2])), 11);
        let actions = session.handle(
            Input::Onset {
                segment_id: Some(3),
                played_ms: 1200,
            },
            1000,
        );
        assert_eq!(
            texts(&actions),
            vec![r#"{"type":"barge_in","segmentId":3,"playedMs":1200}"#]
        );
        // Audio and the end marker of the interrupted segment no longer play,
        // and it is never reported as played.
        assert!(session
            .handle(Input::GatewayBinary(down(3, &[1, 2])), 2000)
            .is_empty());
        let end = session.handle(
            Input::GatewayText(r#"{"type":"segment_end","segmentId":3}"#.into()),
            2000,
        );
        assert_eq!(end.len(), 1);
        assert!(matches!(end[0], Action::Forward(_)));
        assert!(session.handle(Input::SegmentPlayed(3), 2001).is_empty());
        // The next reply plays.
        assert_eq!(
            session
                .handle(Input::GatewayBinary(down(4, &[1, 2])), 2002)
                .len(),
            1
        );
    }

    #[test]
    fn a_barge_in_without_a_playing_segment_carries_null() {
        let mut session = running(Mode::HandsFree);
        let actions = session.handle(
            Input::Onset {
                segment_id: None,
                played_ms: 0,
            },
            5,
        );
        assert_eq!(
            texts(&actions),
            vec![r#"{"type":"barge_in","segmentId":null,"playedMs":0}"#]
        );
    }

    #[test]
    fn audio_in_flight_when_playback_stopped_is_dropped_inside_the_guard_window() {
        let mut session = running(Mode::HandsFree);
        session.handle(Input::GatewayBinary(down(3, &[1, 2])), 10);
        session.handle(
            Input::Onset {
                segment_id: Some(3),
                played_ms: 500,
            },
            100,
        );
        // Segment 4 was already on the wire: its start and audio arrive after
        // the onset but inside the guard window.
        session.handle(
            Input::GatewayText(
                r#"{"type":"segment_start","segmentId":4,"messageId":null,"text":"x"}"#.into(),
            ),
            150,
        );
        assert!(session
            .handle(Input::GatewayBinary(down(4, &[1, 2])), 160)
            .is_empty());
        // After the window a new segment 5 is a new reply and plays.
        assert_eq!(
            session
                .handle(
                    Input::GatewayBinary(down(5, &[1, 2])),
                    100 + INTERRUPT_GUARD_MS + 1
                )
                .len(),
            1
        );
        // And 4 stays dropped even late.
        assert!(session
            .handle(
                Input::GatewayBinary(down(4, &[1, 2])),
                100 + INTERRUPT_GUARD_MS + 2
            )
            .is_empty());
    }

    #[test]
    fn stop_playback_flushes_and_drops_what_is_queued() {
        let mut session = running(Mode::HandsFree);
        session.handle(Input::GatewayBinary(down(7, &[1, 2])), 10);
        let frame = r#"{"type":"stop_playback","reason":"speech"}"#;
        let actions = session.handle(Input::GatewayText(frame.into()), 20);
        assert_eq!(
            actions,
            vec![Action::Forward(frame.into()), Action::FlushPlayback]
        );
        assert!(session
            .handle(Input::GatewayBinary(down(7, &[1, 2])), 30)
            .is_empty());
        // The gateway initiated it, so the client does not send a barge_in.
        assert!(texts(&actions).is_empty());
    }

    #[test]
    fn a_new_reply_stop_drops_the_old_audio_but_not_the_new_text_that_follows_at_once() {
        let mut session = running(Mode::HandsFree);
        session.handle(Input::GatewayBinary(down(7, &[1, 2])), 10);
        let frame = r#"{"type":"stop_playback","reason":"new_reply"}"#;
        let actions = session.handle(Input::GatewayText(frame.into()), 20);
        assert_eq!(
            actions,
            vec![Action::Forward(frame.into()), Action::FlushPlayback]
        );
        // What was queued of the old reply stays dropped, even late.
        assert!(session
            .handle(Input::GatewayBinary(down(7, &[1, 2])), 30)
            .is_empty());
        // The new reply's first audio, well inside the speech guard window, is played.
        assert_eq!(
            session
                .handle(Input::GatewayBinary(down(8, &[1, 2])), 170)
                .len(),
            1
        );
    }

    #[test]
    fn stop_says_bye_closes_the_socket_and_stops_the_platform_once() {
        let mut session = running(Mode::HandsFree);
        let actions = session.handle(
            Input::Stop {
                reason: "notification".into(),
            },
            1,
        );
        assert_eq!(texts(&actions), vec![r#"{"type":"bye"}"#]);
        assert!(actions.contains(&Action::CloseSocket));
        assert!(actions.contains(&Action::StopPlatform));
        assert!(actions.contains(&state(NativeState::Stopped, Some("notification".into()))));
        assert!(session.is_stopped());
        // Everything after the stop is ignored, including a second stop.
        assert!(session
            .handle(
                Input::Stop {
                    reason: "user".into()
                },
                2
            )
            .is_empty());
        assert!(session.handle(Input::Capture(vec![0; 640]), 2).is_empty());
        assert!(session
            .handle(
                Input::SocketClosed {
                    code: Some(1000),
                    reason: String::new()
                },
                3
            )
            .is_empty());
    }

    #[test]
    fn stopping_before_the_socket_opened_sends_no_bye() {
        let mut session = Session::new(Mode::HandsFree);
        let actions = session.handle(
            Input::Stop {
                reason: "user".into(),
            },
            0,
        );
        assert!(texts(&actions).is_empty());
        assert!(actions.contains(&Action::CloseSocket));
    }

    #[test]
    fn a_closed_socket_reports_the_close_code_to_the_web() {
        // The deliberate endings; a lost connection or a gateway going away is reconnected instead.
        for code in [4401u16, 4404, 4409, 4429, 1000, 4400] {
            let mut session = running(Mode::HandsFree);
            let actions = session.handle(
                Input::SocketClosed {
                    code: Some(code),
                    reason: String::new(),
                },
                1,
            );
            assert_eq!(
                actions,
                vec![
                    Action::StopPlatform,
                    Action::State(StateEvent {
                        state: NativeState::Stopped,
                        reason: Some("socket_closed".into()),
                        code: Some(code),
                        unsent: false,
                    })
                ]
            );
        }
    }

    #[test]
    fn a_4409_close_reaches_the_web_as_stopped_socket_closed_4409() {
        let mut session = running(Mode::HandsFree);
        let actions = session.handle(
            Input::SocketClosed {
                code: Some(4409),
                reason: "in_use".into(),
            },
            1,
        );
        let json = actions
            .iter()
            .find_map(|a| match a {
                Action::State(event) => Some(event.to_json()),
                _ => None,
            })
            .expect("a state event");
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "type": "native_state",
                "state": "stopped",
                "reason": "socket_closed",
                "code": 4409
            })
        );
    }

    fn lost(session: &mut Session, code: Option<u16>, now_ms: u64) -> Vec<Action> {
        session.handle(
            Input::SocketClosed {
                code,
                reason: String::new(),
            },
            now_ms,
        )
    }

    const READY_WITH_KEEPALIVE: &str = r#"{"type":"ready","protocol":1,"sessionId":"s","input":{"encoding":"pcm16","sampleRate":16000},"output":{"encoding":"pcm16","sampleRate":24000},"stt":{"provider":"x","partials":true},"tts":{"provider":"y","voice":null},"onset":{"threshold":0.08,"minSpeechMs":240},"backgrounding":"native","limits":{"maxUtteranceSeconds":60},"keepaliveMs":10000}"#;

    #[test]
    fn a_lost_connection_is_reconnected_instead_of_ending_voice_mode() {
        for code in [
            None,
            Some(1001),
            Some(1006),
            Some(1011),
            Some(1012),
            Some(1013),
            Some(1014),
        ] {
            let mut session = running(Mode::HandsFree);
            let actions = lost(&mut session, code, 1);
            assert!(!session.is_stopped(), "{code:?}");
            assert!(session.is_reconnecting());
            assert_eq!(session.state(), NativeState::Connecting);
            assert!(actions.contains(&Action::DropSocket));
            assert!(actions.contains(&Action::FlushPlayback));
            assert!(actions.contains(&state(NativeState::Connecting, Some("reconnecting".into()))));
            assert!(actions.contains(&Action::Reconnect { after_ms: 250 }));
            // The platform keeps running: the microphone and speaker come back with the connection.
            assert!(!actions.contains(&Action::StopPlatform));
        }
    }

    #[test]
    fn a_reconnected_session_says_hello_again_and_asks_for_what_it_missed() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 0);
        let hello = session.handle(Input::SocketOpened, 300);
        assert_eq!(
            texts(&hello),
            vec![r#"{"type":"hello","protocol":1,"mode":"hands-free","client":"native"}"#]
        );
        let ready = session.handle(Input::GatewayText(READY.into()), 1_500);
        assert_eq!(session.state(), NativeState::Running);
        assert!(!session.is_reconnecting());
        assert!(texts(&ready).contains(&r#"{"type":"resume","suspendedMs":1500}"#.to_owned()));
        assert!(ready.contains(&state(NativeState::Running, None)));
        // Not the start of voice mode: no start beeps, only the reconnected alert, and the microphone
        // comes back once it has sounded (see the alert tests).
        assert_eq!(cue_actions(&ready), vec![Some(Cue::Reconnected)]);
        let sent = session.handle(
            Input::Capture(vec![0; UP_FRAME_BYTES]),
            1_500 + 360 + 300 + 250,
        );
        // The alert is over (the loop is stopped) and the microphone is sent up again.
        assert!(sent.iter().any(|a| matches!(a, Action::SendBinary(_))));
        assert_eq!(cue_actions(&sent), vec![None]);
    }

    #[test]
    fn audio_on_the_new_connection_plays_even_after_a_cut_on_the_old_one() {
        let mut session = running(Mode::HandsFree);
        session.handle(Input::GatewayBinary(down(3, &[1, 0])), 10);
        session.handle(
            Input::Onset {
                segment_id: Some(3),
                played_ms: 5,
            },
            20,
        );
        lost(&mut session, None, 30);
        session.handle(Input::SocketOpened, 300);
        session.handle(Input::GatewayText(READY.into()), 310);
        // The gateway may number the replayed reply's segments from where it likes.
        let replay = session.handle(Input::GatewayBinary(down(1, &[1, 0])), 320);
        assert_eq!(
            replay,
            vec![Action::Play {
                segment_id: 1,
                pcm: vec![1, 0]
            }]
        );
    }

    #[test]
    fn nothing_is_sent_up_while_the_connection_is_being_got_back() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 1);
        assert!(session
            .handle(Input::Capture(vec![0; UP_FRAME_BYTES]), 2)
            .is_empty());
        assert!(session.handle(Input::SegmentPlayed(1), 3).is_empty());
    }

    #[test]
    fn failed_attempts_back_off_and_the_session_gives_up_after_two_minutes() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 0);
        let mut waits = Vec::new();
        let mut now = 0;
        loop {
            now += 5_000;
            let actions = lost(&mut session, None, now);
            if session.is_stopped() {
                assert!(now >= RECONNECT_GIVE_UP_MS);
                // The gave-up alert sounds first; the platform is stopped after its length and the start latency.
                assert!(actions.contains(&Action::StopPlatformAfter {
                    after_ms: 610 + 300
                }));
                assert!(!actions.contains(&Action::StopPlatform));
                // A connection that could not be got back reads as lost, not as a start that failed.
                assert!(
                    actions.contains(&state(NativeState::Stopped, Some("socket_closed".into())))
                );
                assert!(!session.is_reconnecting());
                break;
            }
            assert!(actions.contains(&Action::DropSocket));
            waits.extend(actions.iter().filter_map(|a| match a {
                Action::Reconnect { after_ms } => Some(*after_ms),
                _ => None,
            }));
        }
        assert_eq!(&waits[..6], &[1_000, 2_000, 4_000, 8_000, 10_000, 10_000]);
    }

    #[test]
    fn a_gateway_that_does_not_answer_a_reconnection_is_tried_again() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 0);
        session.handle(Input::SocketOpened, 300);
        let actions = session.handle(Input::ReadyTimeout, 300 + READY_TIMEOUT_MS);
        assert!(!session.is_stopped());
        assert!(actions.contains(&Action::DropSocket));
        assert!(actions.contains(&Action::Reconnect { after_ms: 1_000 }));
    }

    #[test]
    fn a_reconnection_the_gateway_refuses_ends_voice_mode_with_its_reason() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 0);
        session.handle(Input::SocketOpened, 300);
        let actions = lost(&mut session, Some(4409), 400);
        assert!(session.is_stopped());
        assert!(actions.contains(&Action::State(StateEvent {
            state: NativeState::Stopped,
            reason: Some("socket_closed".into()),
            code: Some(4409),
            unsent: false,
        })));
    }

    #[test]
    fn a_deliberate_ending_before_a_reconnection_opened_is_the_end_too() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 0);
        let actions = lost(&mut session, Some(4401), 300);
        assert!(session.is_stopped());
        assert!(!actions
            .iter()
            .any(|a| matches!(a, Action::Reconnect { .. })));
        assert!(actions.contains(&Action::StopPlatform));
        // Reported with its code, so the web can say why (access lost), not as a generic failure.
        assert!(actions.contains(&Action::State(StateEvent {
            state: NativeState::Stopped,
            reason: Some("socket_closed".into()),
            code: Some(4401),
            unsent: false,
        })));
    }

    #[test]
    fn a_push_to_talk_button_held_through_a_reconnection_is_still_held_after_it() {
        let mut session = running(Mode::PushToTalk);
        session.handle(Input::Ptt { down: true }, 1);
        lost(&mut session, None, 0);
        session.handle(Input::SocketOpened, 300);
        let ready = session.handle(Input::GatewayText(READY.into()), 310);
        assert!(
            texts(&ready).contains(&r#"{"type":"ptt_down"}"#.to_owned()),
            "{ready:?}"
        );
        // The lost alert is still sounding at 310 ms; the reconnected one follows it (frames keep arriving
        // every 20 ms, which is what moves the alerts along), and the microphone returns after it.
        session.handle(Input::Capture(vec![0; UP_FRAME_BYTES]), 690);
        let sent = session.handle(Input::Capture(vec![0; UP_FRAME_BYTES]), 1_700);
        assert!(sent.iter().any(|a| matches!(a, Action::SendBinary(_))));
    }

    #[test]
    fn a_push_to_talk_button_let_go_during_a_reconnection_is_not_pressed_again() {
        let mut session = running(Mode::PushToTalk);
        session.handle(Input::Ptt { down: true }, 1);
        lost(&mut session, None, 10);
        assert!(session.handle(Input::Ptt { down: false }, 20).is_empty());
        session.handle(Input::SocketOpened, 300);
        let ready = session.handle(Input::GatewayText(READY.into()), 310);
        assert!(
            !texts(&ready).iter().any(|t| t.contains("ptt_")),
            "{ready:?}"
        );
        let sent = session.handle(Input::Capture(vec![0; UP_FRAME_BYTES]), 311);
        assert!(sent.is_empty());
    }

    #[test]
    fn a_listener_pause_held_when_the_connection_dropped_survives_the_reconnection() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 100);
        assert!(session.user_paused());
        lost(&mut session, None, 200);
        // The pause belongs to the listener, not the socket: the platform's mute stays on, and so does the clock.
        assert!(session.user_paused());
        session.handle(Input::SocketOpened, 500);
        let ready = session.handle(Input::GatewayText(READY.into()), 600);
        assert_eq!(session.state(), NativeState::Paused);
        assert!(ready.contains(&state(NativeState::Paused, Some("user".into()))));
        // No `resume` yet: the gateway is told when the pause ends, counted from when it began.
        assert_eq!(resume_ms(&ready), None);
        assert!(session
            .handle(Input::Capture(vec![0; UP_FRAME_BYTES]), 601)
            .is_empty());
        let resumed = session.handle(Input::UserResume, 1_100);
        assert_eq!(resume_ms(&resumed), Some(1_000));
        assert!(resumed.contains(&Action::ResumePlayback));
        assert!(resumed.contains(&state(NativeState::Running, None)));
    }

    #[test]
    fn a_listener_pause_during_a_reconnection_holds_from_the_new_connection() {
        let mut session = paused_session();
        lost(&mut session, None, 100);
        let paused = session.handle(Input::UserPause, 150);
        // Playback is held, but nothing is sent on the dead socket and the control keeps saying "reconnecting".
        // The lost alert, still sounding, is cut: the listener's pause holds the audio.
        assert_eq!(paused, vec![Action::SetCue(None), Action::PausePlayback]);
        assert!(session.user_paused());
        assert_eq!(session.state(), NativeState::Connecting);
        session.handle(Input::SocketOpened, 400);
        let ready = session.handle(Input::GatewayText(READY.into()), 500);
        assert!(ready.contains(&state(NativeState::Paused, Some("user".into()))));
        assert_eq!(resume_ms(&ready), None);
        let resumed = session.handle(Input::UserResume, 900);
        assert_eq!(resume_ms(&resumed), Some(750));
    }

    #[test]
    fn a_listener_resume_during_a_reconnection_leaves_the_resume_to_the_new_connection() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 100);
        lost(&mut session, None, 200);
        let resumed = session.handle(Input::UserResume, 250);
        assert_eq!(resumed, vec![Action::ResumePlayback]);
        assert!(!session.user_paused());
        let ready = {
            session.handle(Input::SocketOpened, 500);
            session.handle(Input::GatewayText(READY.into()), 600)
        };
        assert_eq!(session.state(), NativeState::Running);
        assert_eq!(resume_ms(&ready), Some(400));
    }

    #[test]
    fn a_call_that_ends_during_a_reconnection_does_not_leave_voice_mode_paused() {
        let mut session = paused_session();
        session.handle(Input::InterruptionBegan, 100);
        lost(&mut session, None, 150);
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 80 }, 200);
        assert_eq!(ended, vec![Action::ResumePlayback]);
        let ready = {
            session.handle(Input::SocketOpened, 500);
            session.handle(Input::GatewayText(READY.into()), 600)
        };
        assert_eq!(session.state(), NativeState::Running);
        assert!(resume_ms(&ready).is_some());
    }

    #[test]
    fn a_call_that_begins_during_a_reconnection_holds_the_new_connection() {
        let mut session = paused_session();
        lost(&mut session, None, 100);
        assert_eq!(
            session.handle(Input::InterruptionBegan, 150),
            vec![Action::SetCue(None), Action::PausePlayback]
        );
        session.handle(Input::SocketOpened, 400);
        let ready = session.handle(Input::GatewayText(READY.into()), 500);
        assert!(ready.contains(&state(NativeState::Paused, Some("interruption".into()))));
        // Held by the call: no reconnected alert either.
        assert!(cue_actions(&ready).is_empty());
        assert_eq!(resume_ms(&ready), None);
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 0 }, 900);
        assert_eq!(resume_ms(&ended), Some(750));
    }

    #[test]
    fn a_listener_pause_that_outlasts_the_hold_ends_voice_mode_even_while_reconnecting() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 0);
        lost(&mut session, None, 10);
        assert!(session.user_paused());
        let ended = session.handle(Input::UserPauseTimeout, USER_PAUSE_HOLD_MS);
        assert!(session.is_stopped());
        assert!(ended.contains(&Action::StopPlatform));
    }

    #[test]
    fn a_pause_before_the_first_ready_is_still_ignored_when_no_connection_was_lost() {
        let mut session = Session::new(Mode::HandsFree);
        assert!(session.handle(Input::UserPause, 1).is_empty());
        assert!(!session.user_paused());
    }

    #[test]
    fn a_stop_while_reconnecting_ends_at_once_without_another_attempt() {
        let mut session = running(Mode::HandsFree);
        lost(&mut session, None, 0);
        let actions = session.handle(
            Input::Stop {
                reason: "user".into(),
            },
            100,
        );
        assert!(session.is_stopped());
        assert!(!session.is_reconnecting());
        assert!(
            texts(&actions).is_empty(),
            "no bye on a socket that is not open"
        );
        assert!(actions.contains(&Action::StopPlatform));
        assert!(!actions
            .iter()
            .any(|a| matches!(a, Action::Reconnect { .. })));
        assert!(lost(&mut session, None, 200).is_empty());
    }

    #[test]
    fn silence_is_only_judged_on_a_running_connection_whose_gateway_sends_keepalives() {
        let mut session = Session::new(Mode::HandsFree);
        assert_eq!(session.silence_limit_ms(), None);
        session.handle(Input::SocketOpened, 0);
        assert_eq!(session.silence_limit_ms(), None);
        session.handle(Input::GatewayText(READY_WITH_KEEPALIVE.into()), 0);
        assert_eq!(session.silence_limit_ms(), Some(30_000));
        assert_eq!(
            running(Mode::HandsFree).silence_limit_ms(),
            None,
            "no keepaliveMs"
        );
        lost(&mut session, None, 1);
        assert_eq!(session.silence_limit_ms(), None);
    }

    #[test]
    fn a_silent_gateway_is_taken_for_a_lost_connection() {
        let mut session = starting_session(Mode::HandsFree, READY_WITH_KEEPALIVE);
        let actions = session.handle(Input::GatewaySilent { silent_ms: 30_000 }, 40_000);
        assert!(session.is_reconnecting());
        assert!(actions.contains(&Action::DropSocket));
        assert!(actions.contains(&Action::Reconnect { after_ms: 250 }));
        // Only a running connection: one being got back is judged by its attempts.
        assert!(session
            .handle(Input::GatewaySilent { silent_ms: 30_000 }, 40_001)
            .is_empty());
    }

    #[test]
    fn a_failed_connection_reports_an_error() {
        let mut session = Session::new(Mode::HandsFree);
        let actions = session.handle(
            Input::SocketClosed {
                code: None,
                reason: String::new(),
            },
            0,
        );
        assert!(actions.contains(&state(NativeState::Stopped, Some("error".into()))));
    }

    #[test]
    fn a_close_code_before_the_socket_opened_is_an_error_without_a_code() {
        let mut session = Session::new(Mode::HandsFree);
        let actions = session.handle(
            Input::SocketClosed {
                code: Some(1006),
                reason: String::new(),
            },
            0,
        );
        assert!(actions.contains(&Action::State(StateEvent {
            state: NativeState::Stopped,
            reason: Some("error".into()),
            code: None,
            unsent: false,
        })));
    }

    #[test]
    fn detached_is_forwarded_and_the_close_that_follows_stops_the_session() {
        let mut session = running(Mode::HandsFree);
        let detached = r#"{"type":"detached","reason":"taken_over"}"#;
        assert_eq!(
            session.handle(Input::GatewayText(detached.into()), 1),
            vec![Action::Forward(detached.into())]
        );
        let actions = session.handle(
            Input::SocketClosed {
                code: Some(1000),
                reason: String::new(),
            },
            2,
        );
        assert!(actions.contains(&Action::State(StateEvent {
            state: NativeState::Stopped,
            reason: Some("socket_closed".into()),
            code: Some(1000),
            unsent: false,
        })));
    }

    #[test]
    fn stop_reasons_map_onto_the_contract_values() {
        for (asked, reported) in [
            ("user", "user"),
            ("notification", "notification"),
            ("lock_screen", "notification"),
            ("focus_lost", "interruption"),
            ("interruption", "interruption"),
            ("task_removed", "user"),
            ("connect_failed", "error"),
            ("anything else", "error"),
        ] {
            let mut session = running(Mode::HandsFree);
            let actions = session.handle(
                Input::Stop {
                    reason: asked.into(),
                },
                1,
            );
            assert!(
                actions.contains(&state(NativeState::Stopped, Some(reported.into()))),
                "{asked}"
            );
        }
    }

    #[test]
    fn an_interruption_pauses_capture_and_playback_and_resume_tells_the_gateway() {
        let mut session = running(Mode::HandsFree);
        let began = session.handle(Input::InterruptionBegan, 10);
        assert!(began.contains(&Action::PausePlayback));
        assert!(began.contains(&state(NativeState::Paused, Some("interruption".into()))));
        assert_eq!(session.state(), NativeState::Paused);
        assert!(session.handle(Input::Capture(vec![0; 640]), 11).is_empty());
        // A second begin is a no-op.
        assert!(session.handle(Input::InterruptionBegan, 12).is_empty());
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 4200 }, 4210);
        assert_eq!(
            texts(&ended),
            vec![r#"{"type":"resume","suspendedMs":4200}"#]
        );
        assert!(ended.contains(&Action::ResumePlayback));
        assert!(ended.contains(&state(NativeState::Running, None)));
        assert_eq!(session.handle(Input::Capture(vec![0; 640]), 4211).len(), 1);
        // An end without a begin is a no-op.
        assert!(session
            .handle(Input::InterruptionEnded { suspended_ms: 1 }, 5000)
            .is_empty());
    }

    #[test]
    fn an_interruption_releases_a_held_push_to_talk_button() {
        let mut session = running(Mode::PushToTalk);
        session.handle(Input::Ptt { down: true }, 1);
        let began = session.handle(Input::InterruptionBegan, 2);
        assert_eq!(texts(&began), vec![r#"{"type":"ptt_up"}"#]);
        session.handle(Input::InterruptionEnded { suspended_ms: 10 }, 12);
        // The user has to press again.
        assert!(session.handle(Input::Capture(vec![0; 640]), 13).is_empty());
    }

    fn paused_session() -> Session {
        // A running hands-free session at t=0 (the start cue is over).
        let mut session = running(Mode::HandsFree);
        session.start_cue_over();
        session
    }

    fn resume_ms(actions: &[Action]) -> Option<u64> {
        actions.iter().find_map(|action| match action {
            Action::SendText(text) => text
                .contains("\"resume\"")
                .then(|| serde_json::from_str::<serde_json::Value>(text).ok())
                .flatten()
                .and_then(|value| value["suspendedMs"].as_u64()),
            _ => None,
        })
    }

    #[test]
    fn a_user_pause_holds_playback_and_capture_and_a_user_resume_carries_on() {
        let mut session = paused_session();
        let paused = session.handle(Input::UserPause, 100);
        assert!(paused.contains(&Action::PausePlayback));
        assert!(!paused.contains(&Action::FlushPlayback));
        assert!(paused.contains(&state(NativeState::Paused, Some("user".into()))));
        assert_eq!(session.state(), NativeState::Paused);
        assert!(session.user_paused());
        assert!(session
            .handle(Input::Capture(vec![0; 640]), 110)
            .iter()
            .all(|a| !matches!(a, Action::SendBinary(_))));

        let resumed = session.handle(Input::UserResume, 4300);
        assert!(resumed.contains(&Action::ResumePlayback));
        assert_eq!(resume_ms(&resumed), Some(4200));
        assert!(resumed.contains(&state(NativeState::Running, None)));
        assert_eq!(session.state(), NativeState::Running);
        assert!(!session.user_paused());
    }

    #[test]
    fn a_user_pause_releases_a_held_push_to_talk_button() {
        let mut session = paused_session_ptt();
        session.handle(Input::Ptt { down: true }, 1);
        let paused = session.handle(Input::UserPause, 2);
        assert!(paused.contains(&Action::SendText(ClientFrame::PttUp.to_json())));
        // The button is not held when the pause ends.
        session.handle(Input::UserResume, 12);
        assert!(session.handle(Input::Ptt { down: false }, 13).is_empty());
    }

    fn paused_session_ptt() -> Session {
        let mut session = running(Mode::PushToTalk);
        session.start_cue_over();
        session
    }

    #[test]
    fn push_to_talk_is_ignored_while_the_listener_is_paused() {
        let mut session = paused_session_ptt();
        session.handle(Input::UserPause, 1);
        assert!(session.handle(Input::Ptt { down: true }, 2).is_empty());
    }

    #[test]
    fn a_repeated_user_pause_or_resume_is_a_no_op() {
        let mut session = paused_session();
        assert!(session.handle(Input::UserResume, 1).is_empty());
        session.handle(Input::UserPause, 2);
        assert!(session.handle(Input::UserPause, 3).is_empty());
        session.handle(Input::UserResume, 4);
        assert!(session.handle(Input::UserResume, 5).is_empty());
    }

    #[test]
    fn a_user_pause_before_ready_or_after_the_end_is_ignored() {
        let mut starting = Session::new(Mode::HandsFree);
        starting.handle(Input::SocketOpened, 0);
        assert_eq!(starting.state(), NativeState::Connecting);
        assert!(starting.handle(Input::UserPause, 1).is_empty());
        assert!(!starting.user_paused());
        let mut stopped = paused_session();
        stopped.handle(
            Input::Stop {
                reason: "user".into(),
            },
            1,
        );
        assert!(stopped.handle(Input::UserPause, 2).is_empty());
    }

    #[test]
    fn the_end_of_a_call_does_not_resume_a_user_pause() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 10);
        let began = session.handle(Input::InterruptionBegan, 20);
        // Playback is already held; only the reason the control shows changes.
        assert!(!began.contains(&Action::PausePlayback));
        assert_eq!(
            began,
            vec![state(NativeState::Paused, Some("interruption".into()))]
        );
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 500 }, 520);
        assert!(!ended.contains(&Action::ResumePlayback));
        assert_eq!(resume_ms(&ended), None);
        assert_eq!(ended, vec![state(NativeState::Paused, Some("user".into()))]);
        assert_eq!(session.state(), NativeState::Paused);
        // Capture is still not sent.
        assert!(session
            .handle(Input::Capture(vec![0; 640]), 530)
            .iter()
            .all(|a| !matches!(a, Action::SendBinary(_))));
        // The listener resumes: held since the user pause began.
        let resumed = session.handle(Input::UserResume, 1010);
        assert!(resumed.contains(&Action::ResumePlayback));
        assert_eq!(resume_ms(&resumed), Some(1000));
    }

    #[test]
    fn a_user_pause_during_a_call_changes_nothing_and_the_call_ending_then_keeps_it() {
        let mut session = paused_session();
        session.handle(Input::InterruptionBegan, 10);
        assert!(session.handle(Input::UserPause, 20).is_empty());
        assert_eq!(session.state(), NativeState::Paused);
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 100 }, 110);
        assert_eq!(ended, vec![state(NativeState::Paused, Some("user".into()))]);
        let resumed = session.handle(Input::UserResume, 210);
        assert!(resumed.contains(&Action::ResumePlayback));
        assert_eq!(resume_ms(&resumed), Some(200));
    }

    #[test]
    fn a_user_resume_during_a_call_waits_for_the_call_to_end() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 10);
        session.handle(Input::InterruptionBegan, 20);
        assert!(session.handle(Input::UserResume, 30).is_empty());
        assert_eq!(session.state(), NativeState::Paused);
        assert!(!session.user_paused());
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 100 }, 120);
        assert!(ended.contains(&Action::ResumePlayback));
        // Held since the user pause, longer than the call.
        assert_eq!(resume_ms(&ended), Some(110));
        assert_eq!(session.state(), NativeState::Running);
    }

    #[test]
    fn a_call_then_a_user_pause_then_the_call_ending_waits_for_the_resume() {
        let mut session = paused_session();
        session.handle(Input::InterruptionBegan, 10);
        session.handle(Input::UserPause, 15);
        session.handle(Input::InterruptionEnded { suspended_ms: 90 }, 100);
        session.handle(Input::UserResume, 150);
        assert_eq!(session.state(), NativeState::Running);
    }

    #[test]
    fn speech_during_a_pause_does_not_cut_the_held_sentence() {
        for first in [Input::UserPause, Input::InterruptionBegan] {
            let mut session = paused_session();
            session.handle(first, 10);
            let onset = Input::Onset {
                segment_id: Some(1),
                played_ms: 500,
            };
            assert!(session.handle(onset.clone(), 20).is_empty());
            // Nothing was dropped: the sentence carries on when the pause ends.
            let ended = match session.handle(Input::UserResume, 30) {
                actions if actions.contains(&Action::ResumePlayback) => actions,
                _ => session.handle(Input::InterruptionEnded { suspended_ms: 20 }, 30),
            };
            assert!(ended.contains(&Action::ResumePlayback));
            // Once running again an onset is a barge-in as before.
            assert!(!session.handle(onset, 40).is_empty());
        }
    }

    #[test]
    fn a_plain_interruption_still_resumes_with_the_platforms_duration() {
        let mut session = paused_session();
        session.handle(Input::InterruptionBegan, 10);
        let ended = session.handle(Input::InterruptionEnded { suspended_ms: 4200 }, 4210);
        assert_eq!(resume_ms(&ended), Some(4200));
    }

    #[test]
    fn a_user_pause_that_lasts_ten_minutes_ends_voice_mode() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 1_000);
        // Too early (a timer of an earlier pause, say).
        assert!(session
            .handle(Input::UserPauseTimeout, 1_000 + USER_PAUSE_HOLD_MS - 1)
            .is_empty());
        let ended = session.handle(Input::UserPauseTimeout, 1_000 + USER_PAUSE_HOLD_MS);
        assert!(ended.contains(&Action::StopPlatform));
        assert!(ended.contains(&state(NativeState::Stopped, Some("user".into()))));
        assert!(session.is_stopped());
    }

    #[test]
    fn the_pause_timeout_is_ignored_when_the_pause_is_over() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 0);
        session.handle(Input::UserResume, 10);
        assert!(session
            .handle(Input::UserPauseTimeout, USER_PAUSE_HOLD_MS + 10)
            .is_empty());
        assert!(!session.is_stopped());
        // A new pause counts from its own start.
        session.handle(Input::UserPause, USER_PAUSE_HOLD_MS + 20);
        assert!(session
            .handle(Input::UserPauseTimeout, USER_PAUSE_HOLD_MS + 30)
            .is_empty());
        assert!(!session.is_stopped());
    }

    #[test]
    fn the_pause_timeout_ends_voice_mode_even_during_a_call() {
        let mut session = paused_session();
        session.handle(Input::UserPause, 0);
        session.handle(Input::InterruptionBegan, 5);
        assert!(session
            .handle(Input::UserPauseTimeout, USER_PAUSE_HOLD_MS)
            .contains(&Action::StopPlatform));
    }

    #[test]
    fn a_route_change_is_not_an_interruption() {
        // Headphones coming and going never reach the core: the platform keeps
        // the session going. The core has no input for it by design.
        let session = running(Mode::HandsFree);
        assert_eq!(session.state(), NativeState::Running);
    }

    #[test]
    fn state_events_serialize_as_native_state_frames() {
        let json = StateEvent {
            state: NativeState::Stopped,
            reason: Some("socket_closed".into()),
            code: None,
            unsent: false,
        }
        .to_json();
        assert_eq!(
            json,
            r#"{"reason":"socket_closed","state":"stopped","type":"native_state"}"#
        );
        let bare = StateEvent {
            state: NativeState::Running,
            reason: None,
            code: None,
            unsent: false,
        }
        .to_json();
        assert_eq!(bare, r#"{"state":"running","type":"native_state"}"#);
    }

    // ── sound cues ──────────────────────────────────────────────────────────

    fn cue_actions(actions: &[Action]) -> Vec<Option<Cue>> {
        actions
            .iter()
            .filter_map(|a| match a {
                Action::SetCue(request) => Some(request.map(|r| r.cue)),
                _ => None,
            })
            .collect()
    }

    /// Feeds a gateway frame and returns the cue changes it caused.
    fn frame(session: &mut Session, json: &str) -> Vec<Option<Cue>> {
        cue_actions(&session.handle(Input::GatewayText(json.into()), 1))
    }

    fn turn(session: &mut Session, state: &str) -> Vec<Option<Cue>> {
        frame(session, &format!(r#"{{"type":"turn","state":"{state}"}}"#))
    }

    fn ready_with(cues: &str) -> String {
        READY.replace(
            r#""backgrounding""#,
            &format!(r#""cues":{cues},"backgrounding""#),
        )
    }

    fn running_with(cues: &str) -> Session {
        let mut session = starting_session(Mode::HandsFree, &ready_with(cues));
        session.start_cue_over();
        session
    }

    fn start_speech(session: &mut Session, id: u32) -> Vec<Option<Cue>> {
        frame(
            session,
            &format!(
                r#"{{"type":"segment_start","segmentId":{id},"messageId":null,"text":"Hi."}}"#
            ),
        )
    }

    #[test]
    fn a_ready_with_cue_settings_is_read_and_one_without_means_the_defaults() {
        let loud = GatewayFrame::parse(&ready_with(r#"{"enabled":false,"volume":0.8}"#));
        let Some(GatewayFrame::Ready(loud)) = loud else {
            panic!("not ready")
        };
        assert_eq!(
            loud.cues,
            CueSettings {
                enabled: false,
                volume: 0.8
            }
        );
        let Some(GatewayFrame::Ready(plain)) = GatewayFrame::parse(READY) else {
            panic!("not ready")
        };
        assert_eq!(plain.cues, CueSettings::default());
        let Some(GatewayFrame::Ready(odd)) =
            GatewayFrame::parse(&ready_with(r#"{"enabled":"no","volume":9}"#))
        else {
            panic!("not ready")
        };
        assert_eq!(
            odd.cues,
            CueSettings {
                enabled: true,
                volume: 1.0
            }
        );
    }

    #[test]
    fn thinking_starts_the_cue_a_tool_switches_it_and_speech_stops_it() {
        let mut session = running(Mode::HandsFree);
        assert_eq!(turn(&mut session, "thinking"), vec![Some(Cue::Thinking)]);
        assert_eq!(turn(&mut session, "working"), vec![Some(Cue::Tool)]);
        assert_eq!(turn(&mut session, "thinking"), vec![Some(Cue::Thinking)]);
        assert_eq!(turn(&mut session, "speaking"), vec![None]);
        assert!(start_speech(&mut session, 1).is_empty());
    }

    #[test]
    fn the_request_carries_the_configured_volume() {
        let mut session = running_with(r#"{"enabled":true,"volume":0.45}"#);
        let actions = session.handle(
            Input::GatewayText(r#"{"type":"turn","state":"thinking"}"#.into()),
            1,
        );
        assert!(actions.contains(&Action::SetCue(Some(CueRequest {
            cue: Cue::Thinking,
            volume: 0.45
        }))));
    }

    #[test]
    fn the_cue_is_asked_for_once_not_on_every_frame() {
        let mut session = running(Mode::HandsFree);
        assert_eq!(turn(&mut session, "thinking").len(), 1);
        assert!(frame(
            &mut session,
            r#"{"type":"metrics","utteranceId":"u","sttMs":1,"ttfaMs":null}"#
        )
        .is_empty());
        assert!(frame(&mut session, r#"{"type":"holding","text":"x"}"#).is_empty());
    }

    #[test]
    fn nothing_sounds_when_cues_are_off_or_silent() {
        for cues in [
            r#"{"enabled":false,"volume":0.3}"#,
            r#"{"enabled":true,"volume":0}"#,
        ] {
            let mut session = running_with(cues);
            assert!(turn(&mut session, "thinking").is_empty());
            assert!(turn(&mut session, "working").is_empty());
            start_speech(&mut session, 1);
            assert!(turn(&mut session, "idle").is_empty());
        }
    }

    #[test]
    fn a_gateway_without_cue_settings_gets_the_defaults() {
        let mut session = running(Mode::HandsFree);
        let actions = session.handle(
            Input::GatewayText(r#"{"type":"turn","state":"working"}"#.into()),
            1,
        );
        assert!(actions.contains(&Action::SetCue(Some(CueRequest {
            cue: Cue::Tool,
            volume: 0.3
        }))));
    }

    #[test]
    fn the_cue_is_silent_while_the_user_is_heard_and_returns_after() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "thinking");
        assert_eq!(
            frame(&mut session, r#"{"type":"vad","speaking":true}"#),
            vec![None]
        );
        assert_eq!(
            frame(&mut session, r#"{"type":"vad","speaking":false}"#),
            vec![Some(Cue::Thinking)]
        );
        assert_eq!(
            frame(
                &mut session,
                r#"{"type":"transcript","utteranceId":"u","text":"wait","final":false}"#
            ),
            vec![None]
        );
        assert_eq!(
            frame(
                &mut session,
                r#"{"type":"transcript","utteranceId":"u","text":"wait","final":true}"#
            ),
            vec![Some(Cue::Thinking)]
        );
    }

    #[test]
    fn push_to_talk_held_silences_the_cue() {
        let mut session = running(Mode::PushToTalk);
        turn(&mut session, "thinking");
        assert_eq!(
            cue_actions(&session.handle(Input::Ptt { down: true }, 2)),
            vec![None]
        );
        assert_eq!(
            cue_actions(&session.handle(Input::Ptt { down: false }, 3)),
            vec![Some(Cue::Thinking)]
        );
    }

    #[test]
    fn a_holding_line_over_long_work_silences_the_tool_cue_until_it_has_played() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "working");
        assert_eq!(start_speech(&mut session, 4), vec![None]);
        session.handle(Input::GatewayBinary(down(4, &[1, 0, 2, 0])), 2);
        frame(&mut session, r#"{"type":"segment_end","segmentId":4}"#);
        assert_eq!(
            cue_actions(&session.handle(Input::SegmentPlayed(4), 3)),
            vec![Some(Cue::Tool)]
        );
    }

    #[test]
    fn a_stop_playback_frees_the_cue_because_the_dropped_speech_never_reports_played() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "working");
        assert_eq!(start_speech(&mut session, 7), vec![None]);
        assert_eq!(
            frame(&mut session, r#"{"type":"stop_playback"}"#),
            vec![Some(Cue::Tool)]
        );
    }

    #[test]
    fn the_end_of_a_turn_frees_the_cue_from_speech_that_never_reported_played() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "thinking");
        assert_eq!(start_speech(&mut session, 3), vec![None]);
        assert!(turn(&mut session, "idle").is_empty());
        assert_eq!(turn(&mut session, "thinking"), vec![Some(Cue::Thinking)]);
    }

    #[test]
    fn a_new_thinking_turn_forgets_a_live_transcript_that_never_ended() {
        let mut session = running(Mode::HandsFree);
        frame(
            &mut session,
            r#"{"type":"transcript","utteranceId":"u","text":"hm","final":false}"#,
        );
        assert_eq!(turn(&mut session, "thinking"), vec![Some(Cue::Thinking)]);
    }

    #[test]
    fn a_second_ready_can_still_stop_the_cue_it_found_playing() {
        for cues in [
            r#"{"enabled":false,"volume":0.3}"#,
            r#"{"enabled":true,"volume":0.3}"#,
        ] {
            let mut session = running(Mode::HandsFree);
            assert_eq!(turn(&mut session, "thinking"), vec![Some(Cue::Thinking)]);
            // The new ready starts the turn state over, so nothing is wanted: the platform must be told.
            let again = session.handle(Input::GatewayText(ready_with(cues)), 5);
            assert_eq!(cue_actions(&again), vec![None], "cues {cues}");
        }
    }

    #[test]
    fn a_barge_in_clears_the_speech_that_was_cut() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "thinking");
        start_speech(&mut session, 1);
        turn(&mut session, "speaking");
        let cut = session.handle(
            Input::Onset {
                segment_id: Some(1),
                played_ms: 100,
            },
            4,
        );
        assert!(cue_actions(&cut).is_empty());
        // The gateway then runs a new turn that is thinking: the cue is not held back by the cut speech.
        assert_eq!(turn(&mut session, "thinking"), vec![Some(Cue::Thinking)]);
    }

    #[test]
    fn a_tool_moved_to_the_background_hands_over_to_thinking_and_the_turn_ending_stops_it() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "working");
        assert_eq!(
            frame(
                &mut session,
                r#"{"type":"background","taskId":"t","description":"build"}"#
            ),
            vec![Some(Cue::Thinking)]
        );
        assert!(turn(&mut session, "thinking").is_empty());
        assert_eq!(turn(&mut session, "idle"), vec![None]);
        // Background work outliving the turn is silent, and a background frame while idle changes nothing.
        assert!(frame(
            &mut session,
            r#"{"type":"background","taskId":"u","description":null}"#
        )
        .is_empty());
    }

    #[test]
    fn a_new_tool_after_a_backgrounded_one_gets_the_tool_cue_again() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "working");
        frame(
            &mut session,
            r#"{"type":"background","taskId":"t","description":null}"#,
        );
        turn(&mut session, "thinking");
        assert_eq!(turn(&mut session, "working"), vec![Some(Cue::Tool)]);
    }

    #[test]
    fn a_call_pauses_the_cue_and_the_end_of_the_call_brings_it_back() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "thinking");
        let paused = session.handle(Input::InterruptionBegan, 2);
        assert_eq!(cue_actions(&paused), vec![None]);
        let resumed = session.handle(Input::InterruptionEnded { suspended_ms: 500 }, 3);
        assert_eq!(cue_actions(&resumed), vec![Some(Cue::Thinking)]);
    }

    #[test]
    fn a_user_pause_silences_the_cue_and_a_resume_brings_it_back() {
        let mut session = running(Mode::HandsFree);
        turn(&mut session, "thinking");
        let paused = session.handle(Input::UserPause, 2);
        assert_eq!(cue_actions(&paused), vec![None]);
        let resumed = session.handle(Input::UserResume, 3);
        assert_eq!(cue_actions(&resumed), vec![Some(Cue::Thinking)]);
    }

    #[test]
    fn a_user_pause_makes_no_sound_of_its_own() {
        let mut session = running(Mode::HandsFree);
        assert!(cue_actions(&session.handle(Input::UserPause, 2)).is_empty());
    }

    #[test]
    fn stopping_silences_the_cue_before_the_platform_is_stopped() {
        for end in [
            Input::Stop {
                reason: "user".into(),
            },
            Input::SocketClosed {
                code: Some(4409),
                reason: String::new(),
            },
        ] {
            let mut session = running(Mode::HandsFree);
            turn(&mut session, "working");
            let actions = session.handle(end, 5);
            let silence = actions.iter().position(|a| *a == Action::SetCue(None));
            let stop = actions.iter().position(|a| *a == Action::StopPlatform);
            assert!(
                silence.is_some() && stop.is_some() && silence < stop,
                "{actions:?}"
            );
        }
    }

    #[test]
    fn cue_frames_are_still_forwarded_to_the_web_ui() {
        let mut session = running(Mode::HandsFree);
        let json = r#"{"type":"turn","state":"thinking"}"#;
        let actions = session.handle(Input::GatewayText(json.into()), 1);
        assert_eq!(actions[0], Action::Forward(json.into()));
    }

    // ── the start cue: three beeps when voice mode is live ──────────────────

    /// When the session stops the start loop after asking for it: the beeps plus the latency headroom.
    const STOP: u64 = START_CUE_MS + START_CUE_LATENCY_MS;

    fn ready_at(session: &mut Session, ready: &str, now: u64) -> Vec<Option<Cue>> {
        cue_actions(&session.handle(Input::GatewayText(ready.into()), now))
    }

    fn tick(session: &mut Session, now: u64) -> Vec<Option<Cue>> {
        cue_actions(&session.handle(Input::Capture(vec![0; 64]), now))
    }

    fn awaiting_ready(mode: Mode) -> Session {
        let mut session = Session::new(mode);
        session.handle(Input::SocketOpened, 0);
        session
    }

    #[test]
    fn the_first_ready_starts_the_beeps_once_and_they_stop_when_done() {
        let mut session = awaiting_ready(Mode::HandsFree);
        assert_eq!(ready_at(&mut session, READY, 1_000), vec![Some(Cue::Start)]);
        // Nothing more is asked while they sound; at the end the platform is told to stop the loop.
        assert!(tick(&mut session, 1_100).is_empty());
        assert!(tick(&mut session, 1_000 + STOP - 1).is_empty());
        assert_eq!(tick(&mut session, 1_000 + STOP), vec![None]);
        assert!(tick(&mut session, 5_000).is_empty());
    }

    #[test]
    fn the_loop_is_not_stopped_before_a_slow_platform_has_played_all_three_beeps() {
        let mut session = awaiting_ready(Mode::HandsFree);
        ready_at(&mut session, READY, 0);
        // Even if the platform took 250 ms to start sounding, the last beep (ending at 340 ms
        // after it started) is not cut off: the stop comes later, and well before the 2 s loop ends.
        assert!(tick(&mut session, START_CUE_MS + 250).is_empty());
        const { assert!(STOP + START_CUE_TAIL_MS < 2_000) };
        assert_eq!(tick(&mut session, STOP), vec![None]);
    }

    #[test]
    fn the_beeps_are_asked_for_at_the_configured_volume() {
        let mut session = awaiting_ready(Mode::HandsFree);
        let actions = session.handle(
            Input::GatewayText(ready_with(r#"{"enabled":true,"volume":0.45}"#)),
            0,
        );
        assert!(actions.contains(&Action::SetCue(Some(CueRequest {
            cue: Cue::Start,
            volume: 0.45
        }))));
    }

    #[test]
    fn nothing_beeps_before_ready_or_when_the_start_fails() {
        let mut session = awaiting_ready(Mode::HandsFree);
        assert!(tick(&mut session, 100).is_empty());
        let closed = cue_actions(&session.handle(
            Input::SocketClosed {
                code: Some(1011),
                reason: String::new(),
            },
            200,
        ));
        assert!(closed.is_empty());
        let mut refused = awaiting_ready(Mode::HandsFree);
        let bad = READY.replace(r#""protocol":1"#, r#""protocol":99"#);
        assert!(ready_at(&mut refused, &bad, 0).is_empty());
        let mut timed_out = awaiting_ready(Mode::HandsFree);
        let actions = timed_out.handle(Input::ReadyTimeout, 10_000);
        assert!(cue_actions(&actions).is_empty());
    }

    #[test]
    fn a_ready_with_cues_off_or_silent_makes_no_beeps_and_no_hold_back() {
        for cues in [
            r#"{"enabled":false,"volume":0.3}"#,
            r#"{"enabled":true,"volume":0}"#,
        ] {
            let mut session = awaiting_ready(Mode::HandsFree);
            assert!(ready_at(&mut session, &ready_with(cues), 0).is_empty());
            assert_eq!(
                session
                    .handle(Input::Capture(vec![7; UP_FRAME_BYTES]), 1)
                    .len(),
                1
            );
        }
    }

    #[test]
    fn a_repeated_ready_does_not_beep_again() {
        let mut session = awaiting_ready(Mode::HandsFree);
        assert_eq!(ready_at(&mut session, READY, 0), vec![Some(Cue::Start)]);
        assert_eq!(tick(&mut session, STOP), vec![None]);
        assert!(ready_at(&mut session, READY, 2_000).is_empty());
        assert!(tick(&mut session, 9_000).is_empty());
        // Nor one that arrives while the first beeps still sound: neither restarted nor cut.
        let mut early = awaiting_ready(Mode::HandsFree);
        assert_eq!(ready_at(&mut early, READY, 0), vec![Some(Cue::Start)]);
        assert!(ready_at(&mut early, READY, 100).is_empty());
        assert_eq!(tick(&mut early, STOP), vec![None]);
    }

    #[test]
    fn each_new_session_beeps_once_so_a_second_start_beeps_again() {
        for _ in 0..2 {
            let mut session = awaiting_ready(Mode::HandsFree);
            assert_eq!(ready_at(&mut session, READY, 0), vec![Some(Cue::Start)]);
            session.handle(
                Input::Stop {
                    reason: "user".into(),
                },
                50,
            );
            assert!(session.is_stopped());
        }
    }

    #[test]
    fn hanging_up_or_a_call_while_the_beeps_sound_stops_them_and_they_do_not_come_back() {
        let mut session = awaiting_ready(Mode::HandsFree);
        ready_at(&mut session, READY, 0);
        let paused = cue_actions(&session.handle(Input::InterruptionBegan, 100));
        assert_eq!(paused, vec![None]);
        let back = cue_actions(&session.handle(Input::InterruptionEnded { suspended_ms: 50 }, 150));
        assert!(back.is_empty());
        assert!(tick(&mut session, 200).is_empty());
    }

    #[test]
    fn the_microphone_is_held_back_while_the_beeps_sound_and_for_a_tail_after() {
        let mut session = awaiting_ready(Mode::HandsFree);
        ready_at(&mut session, READY, 1_000);
        let hold = 1_000 + STOP + START_CUE_TAIL_MS;
        let loud = vec![9; UP_FRAME_BYTES];
        for now in [1_001, 1_200, hold - 1] {
            assert!(session
                .handle(Input::Capture(loud.clone()), now)
                .iter()
                .all(|a| !matches!(a, Action::SendBinary(_))));
        }
        let sent = session.handle(Input::Capture(loud), hold);
        assert_eq!(
            sent.iter()
                .filter(|a| matches!(a, Action::SendBinary(_)))
                .count(),
            1
        );
    }

    #[test]
    fn the_beeps_never_ask_for_a_barge_in_or_a_transcript() {
        // Not through the speech player: nothing is playing, so there is no segment to cut, and the
        // only actions the beeps cause are cue changes and the forwarded frame.
        let mut session = awaiting_ready(Mode::HandsFree);
        let actions = session.handle(Input::GatewayText(READY.into()), 0);
        assert!(actions.iter().all(|a| matches!(
            a,
            Action::Forward(_) | Action::ConfigureOnset(_) | Action::State(_) | Action::SetCue(_)
        )));
        assert!(!actions.iter().any(|a| matches!(
            a,
            Action::SendText(_) | Action::FlushPlayback | Action::Play { .. }
        )));
    }

    #[test]
    fn push_to_talk_beeps_too_and_a_held_button_silences_them() {
        let mut session = awaiting_ready(Mode::PushToTalk);
        assert_eq!(ready_at(&mut session, READY, 0), vec![Some(Cue::Start)]);
        let mut held = awaiting_ready(Mode::PushToTalk);
        ready_at(&mut held, READY, 0);
        let down = cue_actions(&held.handle(Input::Ptt { down: true }, 100));
        assert_eq!(down, vec![None]);
        let up = cue_actions(&held.handle(Input::Ptt { down: false }, 150));
        assert!(up.is_empty());
    }

    #[test]
    fn a_thinking_turn_right_after_the_beeps_gets_its_own_cue() {
        let mut session = awaiting_ready(Mode::HandsFree);
        ready_at(&mut session, READY, 0);
        let after = cue_actions(&session.handle(
            Input::GatewayText(r#"{"type":"turn","state":"thinking"}"#.into()),
            STOP,
        ));
        assert_eq!(after, vec![Some(Cue::Thinking)]);
    }

    fn down_seq(seq: u16, segment: u32, pcm: &[u8]) -> Vec<u8> {
        let mut bytes = down(segment, pcm);
        bytes[2..4].copy_from_slice(&seq.to_le_bytes());
        bytes
    }

    #[test]
    fn the_diagnostic_totals_count_frames_gaps_and_drops_without_changing_the_actions() {
        let mut session = running(Mode::HandsFree);
        session.handle(Input::GatewayBinary(down_seq(0, 1, &[1, 2, 3, 4])), 1);
        // Two frames lost, then a frame that repeats an earlier number.
        session.handle(Input::GatewayBinary(down_seq(3, 1, &[1, 2])), 2);
        session.handle(Input::GatewayBinary(down_seq(3, 1, &[1, 2])), 3);
        session.handle(Input::GatewayBinary(vec![9; 3]), 4);
        let totals = session.totals();
        assert_eq!(totals.down_frames, 3);
        assert_eq!(totals.down_bytes, 8);
        assert_eq!(totals.seq_gaps, 2);
        assert_eq!(totals.seq_missing, 2);
        assert_eq!(totals.down_invalid, 1);
        session.handle(
            Input::Onset {
                segment_id: Some(1),
                played_ms: 10,
            },
            5,
        );
        session.handle(Input::GatewayBinary(down_seq(4, 1, &[1, 2])), 6);
        assert_eq!(session.totals().down_dropped, 1);
        assert_eq!(session.totals().barge_ins, 1);
    }

    fn issue(kind: &str, detail: &str) -> Input {
        Input::PlaybackIssue {
            kind: kind.into(),
            segment_id: Some(1),
            stalled_ms: 620,
            pending_ms: 6100,
            detail: detail.into(),
        }
    }

    #[test]
    fn a_playback_issue_goes_to_the_gateway_so_its_log_says_why_a_reply_was_not_heard() {
        let mut session = running(Mode::HandsFree);
        let actions = session.handle(
            issue("stalled", "play_state=3 track_device=builtin_speaker"),
            9,
        );
        assert_eq!(
            texts(&actions),
            vec![
                r#"{"type":"playback_issue","kind":"stalled","segmentId":1,"stalledMs":620,"pendingMs":6100,"detail":"play_state=3 track_device=builtin_speaker"}"#
            ]
        );
        for kind in ["restarted", "failed", "recovered"] {
            assert_eq!(
                texts(&session.handle(issue(kind, ""), 10)).len(),
                1,
                "{kind}"
            );
        }
    }

    #[test]
    fn a_playback_issue_with_an_unknown_kind_or_outside_a_running_session_is_not_sent() {
        let mut session = running(Mode::HandsFree);
        assert!(session.handle(issue("exploded", ""), 1).is_empty());
        let mut connecting = Session::new(Mode::HandsFree);
        connecting.handle(Input::SocketOpened, 0);
        assert!(connecting.handle(issue("stalled", ""), 1).is_empty());
    }

    #[test]
    fn a_playback_issue_detail_is_cut_to_a_short_plain_line() {
        let mut session = running(Mode::HandsFree);
        let detail = format!("a=b \"quoted\"\n{}", "x".repeat(400));
        let sent = texts(&session.handle(issue("stalled", &detail), 1));
        let value: serde_json::Value = serde_json::from_str(&sent[0]).unwrap();
        let cleaned = value["detail"].as_str().unwrap();
        assert!(cleaned.starts_with("a=b quotedxxx"), "{cleaned}");
        assert_eq!(cleaned.len(), 160);
    }

    // ── connection alerts, ping and network hints ───────────────────────────

    const READY_PING: &str = r#"{"type":"ready","protocol":1,"sessionId":"s","input":{"encoding":"pcm16","sampleRate":16000},"output":{"encoding":"pcm16","sampleRate":24000},"stt":{"provider":"x","partials":true},"tts":{"provider":"y","voice":null},"onset":{"threshold":0.08,"minSpeechMs":240},"backgrounding":"native","limits":{"maxUtteranceSeconds":60},"keepaliveMs":10000,"ping":true}"#;

    fn ready_cues(cues: &str) -> String {
        READY_PING.replace(
            r#""keepaliveMs""#,
            &format!(r#""cues":{cues},"keepaliveMs""#),
        )
    }

    /// The cues the platform was asked to start (not stops), with their volumes.
    fn started(actions: &[Action]) -> Vec<(Cue, f32)> {
        actions
            .iter()
            .filter_map(|a| match a {
                Action::SetCue(Some(request)) => Some((request.cue, request.volume)),
                _ => None,
            })
            .collect()
    }

    fn running_ping() -> Session {
        let mut session = starting_session(Mode::HandsFree, READY_PING);
        session.start_cue_over();
        session
    }

    fn running_cues(cues: &str) -> Session {
        let mut session = starting_session(Mode::HandsFree, &ready_cues(cues));
        session.start_cue_over();
        session
    }

    /// Opens the next attempt's socket and hands it `ready`.
    fn back(session: &mut Session, at: u64, ready: &str) -> Vec<Action> {
        session.handle(Input::SocketOpened, at);
        session.handle(Input::GatewayText(ready.into()), at + 50)
    }

    fn has_up(actions: &[Action]) -> bool {
        actions.iter().any(|a| matches!(a, Action::SendBinary(_)))
    }

    #[test]
    fn a_lost_connection_sounds_the_lost_alert_once_not_per_retry() {
        let mut session = running_ping();
        let first = lost(&mut session, None, 1_000);
        assert_eq!(started(&first), vec![(Cue::Lost, 0.3)]);
        // Several failed attempts: no second alert.
        let mut now = 1_000;
        for _ in 0..5 {
            now += 3_000;
            let retry = lost(&mut session, None, now);
            assert!(started(&retry).is_empty(), "{retry:?}");
        }
        assert!(session.is_reconnecting());
    }

    #[test]
    fn the_lost_alert_is_stopped_after_its_length_so_it_never_loops() {
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        // Still sounding just before 390 ms + the start latency, over just after.
        assert!(cue_actions(&session.handle(Input::Capture(vec![0; 640]), 1_000 + 689)).is_empty());
        assert_eq!(
            cue_actions(&session.handle(Input::Capture(vec![0; 640]), 1_000 + 690)),
            vec![None]
        );
    }

    #[test]
    fn the_alerts_sound_with_cues_off_and_never_quieter_than_a_third() {
        for (cues, volume) in [
            (r#"{"enabled":false,"volume":0.8}"#, 0.8),
            (r#"{"enabled":false,"volume":0.0}"#, 0.3),
            (r#"{"enabled":true,"volume":0.1}"#, 0.3),
            (r#"{"enabled":true,"volume":0.5}"#, 0.5),
        ] {
            let mut session = running_cues(cues);
            let loss = lost(&mut session, None, 1_000);
            assert_eq!(started(&loss), vec![(Cue::Lost, volume)], "{cues}");
            let ready = back(&mut session, 2_000, &ready_cues(cues));
            assert_eq!(started(&ready), vec![(Cue::Reconnected, volume)], "{cues}");
        }
    }

    #[test]
    fn one_lost_and_one_reconnected_across_several_failed_attempts() {
        let mut session = running_ping();
        let mut chimes = started(&lost(&mut session, None, 1_000));
        let mut now = 1_000;
        for _ in 0..4 {
            now += 4_000;
            chimes.extend(started(&session.handle(Input::SocketOpened, now)));
            chimes.extend(started(&lost(&mut session, None, now + 10)));
            now += 10;
        }
        chimes.extend(started(&back(&mut session, now + 1_000, READY_PING)));
        // A second `ready` on the same connection is not another reconnection, and while the reconnected
        // alert still sounds it neither repeats nor cuts it.
        let after = session.handle(Input::GatewayText(READY_PING.into()), now + 1_100);
        assert!(cue_actions(&after).is_empty(), "{after:?}");
        chimes.extend(started(&after));
        chimes.extend(started(
            &session.handle(Input::GatewayText(READY_PING.into()), now + 5_000),
        ));
        assert_eq!(
            chimes.iter().map(|(cue, _)| *cue).collect::<Vec<_>>(),
            vec![Cue::Lost, Cue::Reconnected]
        );
    }

    #[test]
    fn the_microphone_waits_for_the_reconnected_alert_and_the_start_cue_tail() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        session.handle(Input::SocketOpened, 1_300);
        session.handle(Input::GatewayText(READY_PING.into()), 1_500);
        // 360 ms of notes + 300 ms start latency + 250 ms tail after the `ready`.
        assert!(!has_up(
            &session.handle(Input::Capture(vec![0; 640]), 1_500 + 909)
        ));
        assert!(has_up(
            &session.handle(Input::Capture(vec![0; 640]), 1_500 + 910)
        ));
    }

    /// A connection back within the lost alert's length does not cut it off: the reconnected alert follows
    /// it, and the microphone waits for that one.
    #[test]
    fn a_quick_reconnection_lets_the_lost_alert_finish_first() {
        let mut session = running_ping();
        let loss = lost(&mut session, None, 1_000);
        assert_eq!(started(&loss), vec![(Cue::Lost, 0.3)]);
        session.handle(Input::SocketOpened, 1_250);
        let ready = session.handle(Input::GatewayText(READY_PING.into()), 1_300);
        // Still the lost alert (it sounds until 390 ms + the start latency after the loss): nothing changes.
        assert!(cue_actions(&ready).is_empty(), "{ready:?}");
        assert!(texts(&ready).iter().any(|t| t.contains("resume")));
        assert!(cue_actions(&session.handle(Input::Capture(vec![0; 640]), 1_689)).is_empty());
        // Then the reconnected alert, starting where the lost one ended.
        let next = session.handle(Input::Capture(vec![0; 640]), 1_690);
        assert_eq!(started(&next), vec![(Cue::Reconnected, 0.3)]);
        // It ends like any alert (1 690 + 360 + 300), and the microphone is held back for the start cue's tail
        // after that: until 1 690 + 360 + 300 + 250.
        assert_eq!(
            cue_actions(&session.handle(Input::Capture(vec![0; 640]), 2_350)),
            vec![None]
        );
        assert!(!has_up(
            &session.handle(Input::Capture(vec![0; 640]), 2_599)
        ));
        assert!(has_up(&session.handle(Input::Capture(vec![0; 640]), 2_600)));
    }

    /// Losing the connection again while the reconnected alert waits drops it.
    #[test]
    fn a_second_loss_drops_a_waiting_reconnected_alert() {
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        session.handle(Input::SocketOpened, 1_250);
        session.handle(Input::GatewayText(READY_PING.into()), 1_300);
        let again = lost(&mut session, None, 1_400);
        assert!(session.is_reconnecting());
        assert!(started(&again).is_empty(), "{again:?}");
        // Nothing sounds the stale reconnected alert later.
        let later = session.handle(Input::Capture(vec![0; 640]), 1_700);
        assert!(started(&later).is_empty(), "{later:?}");
    }

    /// A `lost` that waited behind the sounding `reconnected` never sounds once the connection is back.
    #[test]
    fn a_lost_alert_that_never_sounded_is_dropped_when_the_connection_is_back() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        back(&mut session, 150, READY_PING);
        // The reconnected alert starts as the lost one ends, and sounds until 700 + 360 + 300.
        let next = session.handle(Input::Capture(vec![0; 640]), 700);
        assert_eq!(started(&next), vec![(Cue::Reconnected, 0.3)]);
        // Lost again while it sounds: the new lost alert waits behind it.
        let again = lost(&mut session, None, 800);
        assert!(started(&again).is_empty(), "{again:?}");
        back(&mut session, 950, READY_PING);
        // Back already: the waiting lost alert is stale and nothing sounds it, now or later.
        assert_eq!(
            cue_actions(&session.handle(Input::Capture(vec![0; 640]), 1_700)),
            vec![None]
        );
        for at in [1_720, 2_500, 4_000] {
            let later = session.handle(Input::Capture(vec![0; 640]), at);
            assert!(cue_actions(&later).is_empty(), "{at}: {later:?}");
        }
        assert!(!session.is_reconnecting());
    }

    /// A lost alert that starts over (a second loss while it still sounds) is one alert, not two in a row.
    #[test]
    fn a_second_loss_while_the_lost_alert_sounds_restarts_it_without_repeating() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        back(&mut session, 100, READY_PING);
        let again = lost(&mut session, None, 300);
        assert!(started(&again).is_empty(), "{again:?}");
        // The first one would have ended at 690; the restarted one sounds until 300 + 390 + 300.
        assert!(cue_actions(&session.handle(Input::Capture(vec![0; 640]), 700)).is_empty());
        assert!(cue_actions(&session.handle(Input::Capture(vec![0; 640]), 989)).is_empty());
        assert_eq!(
            cue_actions(&session.handle(Input::Capture(vec![0; 640]), 990)),
            vec![None]
        );
        assert!(cue_actions(&session.handle(Input::Capture(vec![0; 640]), 1_500)).is_empty());
    }

    /// The waiting `reconnected` of the first loss is gone when the connection is lost again, so it does
    /// not sound later while still reconnecting.
    #[test]
    fn a_stale_reconnected_alert_never_sounds_while_reconnecting() {
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        back(&mut session, 1_250, READY_PING);
        lost(&mut session, None, 1_400);
        for at in [1_700, 2_100, 2_800, 5_000] {
            let later = session.handle(Input::Capture(vec![0; 640]), at);
            assert!(started(&later).is_empty(), "{at}: {later:?}");
            assert!(session.is_reconnecting());
        }
    }

    /// A pause cuts the alert and a resume does not play it again.
    #[test]
    fn a_pause_and_resume_does_not_replay_the_lost_alert() {
        for (pause, resume) in [
            (Input::UserPause, Input::UserResume),
            (
                Input::InterruptionBegan,
                Input::InterruptionEnded { suspended_ms: 100 },
            ),
        ] {
            let mut session = running_ping();
            lost(&mut session, None, 0);
            let paused = session.handle(pause.clone(), 100);
            assert_eq!(cue_actions(&paused), vec![None], "{pause:?}");
            let resumed = session.handle(resume, 200);
            assert!(started(&resumed).is_empty(), "{pause:?}: {resumed:?}");
            let later = session.handle(Input::Capture(vec![0; 640]), 250);
            assert!(started(&later).is_empty(), "{pause:?}: {later:?}");
        }
    }

    /// A pause that drops a waiting `reconnected` alert leaves the microphone free: no chime is coming for
    /// it to wait on.
    #[test]
    fn a_pause_drops_a_waiting_reconnected_alert_and_its_microphone_hold() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        back(&mut session, 150, READY_PING);
        session.handle(Input::UserPause, 300);
        session.handle(Input::UserResume, 400);
        let after = session.handle(Input::Capture(vec![0; 640]), 700);
        assert!(started(&after).is_empty(), "{after:?}");
        assert!(has_up(&after), "{after:?}");
    }

    /// A deliberate close or a hang-up cuts a lost alert that still sounds.
    #[test]
    fn a_deliberate_close_cuts_a_sounding_lost_alert() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        session.handle(Input::SocketOpened, 100);
        let closed = lost(&mut session, Some(4409), 200);
        assert!(session.is_stopped());
        assert_eq!(cue_actions(&closed), vec![None], "{closed:?}");
        // The assistant hangs up while it sounds.
        let mut session = running_ping();
        lost(&mut session, None, 0);
        back(&mut session, 100, READY_PING);
        let detached = session.handle(
            Input::GatewayText(r#"{"type":"detached","reason":"ended"}"#.into()),
            250,
        );
        let closed = lost(&mut session, Some(1000), 260);
        assert!(session.is_stopped());
        let cues: Vec<_> = cue_actions(&detached)
            .into_iter()
            .chain(cue_actions(&closed))
            .collect();
        assert!(cues.contains(&None), "{cues:?}");
        assert!(started(&detached).is_empty() && started(&closed).is_empty());
    }

    #[test]
    fn giving_up_sounds_the_alert_before_the_platform_stops_and_only_once() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        let mut now = 0;
        let mut gave_up = Vec::new();
        while !session.is_stopped() {
            now += 5_000;
            let actions = lost(&mut session, None, now);
            if session.is_stopped() {
                gave_up = actions;
            } else {
                assert!(started(&actions).is_empty());
            }
        }
        assert!(now >= RECONNECT_GIVE_UP_MS);
        assert_eq!(started(&gave_up), vec![(Cue::GaveUp, 0.3)]);
        assert!(gave_up.contains(&Action::StopPlatformAfter { after_ms: 910 }));
        assert!(!gave_up.contains(&Action::StopPlatform), "{gave_up:?}");
        assert!(gave_up.contains(&state(NativeState::Stopped, Some("socket_closed".into()))));
        // Nothing more once it has ended.
        assert!(lost(&mut session, None, now + 1).is_empty());
    }

    /// The two minutes are counted from the loss, not from the next failed attempt: an attempt still under way
    /// then is dropped, and its `ready` coming after that does not bring the connection back.
    #[test]
    fn giving_up_happens_two_minutes_after_the_loss_with_an_attempt_under_way() {
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        assert_eq!(session.give_up_at_ms(), Some(1_000 + RECONNECT_GIVE_UP_MS));
        // An attempt dialled just before the two minutes are up, its socket open and its `ready` not yet here.
        session.handle(Input::SocketOpened, 120_500);
        assert!(session
            .handle(Input::GiveUpDue, RECONNECT_GIVE_UP_MS)
            .is_empty());
        assert!(!session.is_stopped());
        let gave_up = session.handle(Input::GiveUpDue, 1_000 + RECONNECT_GIVE_UP_MS);
        assert!(session.is_stopped());
        assert_eq!(started(&gave_up), vec![(Cue::GaveUp, 0.3)]);
        assert!(gave_up.contains(&Action::CloseSocket));
        assert!(gave_up.contains(&Action::StopPlatformAfter { after_ms: 910 }));
        assert!(gave_up.contains(&state(NativeState::Stopped, Some("socket_closed".into()))));
        assert_eq!(session.give_up_at_ms(), None);
        // The attempt's `ready` comes too late: nothing more happens.
        assert!(session
            .handle(Input::GatewayText(READY_PING.into()), 125_000)
            .is_empty());
        assert!(session.handle(Input::GiveUpDue, 130_000).is_empty());
    }

    #[test]
    fn a_give_up_time_left_from_an_outage_that_ended_does_nothing() {
        let mut session = running_ping();
        assert_eq!(session.give_up_at_ms(), None);
        assert!(session.handle(Input::GiveUpDue, 1_000).is_empty());
        lost(&mut session, None, 1_000);
        session.handle(Input::SocketOpened, 1_300);
        session.handle(Input::GatewayText(READY_PING.into()), 1_400);
        assert!(!session.is_reconnecting());
        assert_eq!(session.give_up_at_ms(), None);
        // (Only the reconnected alert, queued behind the lost one, may start here: no gave-up, no stop.)
        let late = session.handle(Input::GiveUpDue, 1_000 + RECONNECT_GIVE_UP_MS);
        assert!(
            !started(&late).iter().any(|(cue, _)| *cue == Cue::GaveUp),
            "{late:?}"
        );
        assert!(!session.is_stopped());
        // A later outage has its own two minutes.
        lost(&mut session, None, 50_000);
        assert_eq!(session.give_up_at_ms(), Some(50_000 + RECONNECT_GIVE_UP_MS));
        let early = session.handle(Input::GiveUpDue, 1_000 + RECONNECT_GIVE_UP_MS);
        assert!(
            !started(&early).iter().any(|(cue, _)| *cue == Cue::GaveUp),
            "{early:?}"
        );
        assert!(!session.is_stopped());
    }

    #[test]
    fn giving_up_while_a_call_holds_the_audio_makes_no_sound_and_stops_at_once() {
        let mut session = running_ping();
        lost(&mut session, None, 0);
        session.handle(Input::InterruptionBegan, 10);
        let actions = lost(&mut session, None, RECONNECT_GIVE_UP_MS + 1);
        assert!(started(&actions).is_empty());
        assert!(actions.contains(&Action::StopPlatform));
    }

    /// Nothing sounds for a stop, a pause, a take-over or a hang-up, running or reconnecting.
    #[test]
    fn deliberate_endings_make_no_alert() {
        for code in [1000u16, 1005, 4000, 4400, 4401, 4404, 4409, 4429] {
            let mut session = running_ping();
            let actions = lost(&mut session, Some(code), 1_000);
            assert!(session.is_stopped(), "{code}");
            assert!(started(&actions).is_empty(), "{code}: {actions:?}");
            // And on a reconnection attempt.
            let mut session = running_ping();
            lost(&mut session, None, 1_000);
            session.handle(Input::SocketOpened, 1_300);
            let actions = lost(&mut session, Some(code), 1_400);
            assert!(session.is_stopped(), "{code}");
            assert!(started(&actions).is_empty(), "{code}: {actions:?}");
        }
    }

    #[test]
    fn a_stop_or_a_hang_up_makes_no_alert_and_cuts_a_sounding_one() {
        let mut session = running_ping();
        let actions = session.handle(
            Input::Stop {
                reason: "user".into(),
            },
            1_000,
        );
        assert!(started(&actions).is_empty());
        assert!(actions.contains(&Action::StopPlatform));
        // Lost, then the user stops while the lost alert sounds.
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        let actions = session.handle(
            Input::Stop {
                reason: "user".into(),
            },
            1_100,
        );
        assert!(started(&actions).is_empty());
        assert!(actions.contains(&Action::StopPlatform));
        assert_eq!(cue_actions(&actions), vec![None]);
        // The assistant hangs up: `detached` then the close that follows.
        let mut session = running_ping();
        let detached = session.handle(
            Input::GatewayText(r#"{"type":"detached","reason":"ended"}"#.into()),
            1_000,
        );
        assert!(started(&detached).is_empty());
        let closed = lost(&mut session, Some(1000), 1_010);
        assert!(started(&closed).is_empty());
    }

    #[test]
    fn a_pause_holds_the_alerts_back_too() {
        for pause in [Input::UserPause, Input::InterruptionBegan] {
            let mut session = running_ping();
            session.handle(pause.clone(), 500);
            let loss = lost(&mut session, None, 1_000);
            assert!(started(&loss).is_empty(), "{pause:?}: {loss:?}");
            let ready = back(&mut session, 1_300, READY_PING);
            assert!(started(&ready).is_empty(), "{pause:?}: {ready:?}");
        }
    }

    #[test]
    fn a_start_that_never_connected_makes_no_alert() {
        let mut session = Session::new(Mode::HandsFree);
        let closed = session.handle(
            Input::SocketClosed {
                code: None,
                reason: String::new(),
            },
            10,
        );
        assert!(started(&closed).is_empty());
        let mut session = Session::new(Mode::HandsFree);
        session.handle(Input::SocketOpened, 5);
        let timeout = session.handle(Input::ReadyTimeout, 10_005);
        assert!(started(&timeout).is_empty());
    }

    fn connecting_state(actions: &[Action]) -> Option<StateEvent> {
        actions.iter().find_map(|a| match a {
            Action::State(event) if event.state == NativeState::Connecting => Some(event.clone()),
            _ => None,
        })
    }

    #[test]
    fn a_loss_while_the_user_is_heard_says_what_they_were_saying_was_not_sent() {
        let heard = [
            r#"{"type":"vad","speaking":true}"#,
            r#"{"type":"transcript","utteranceId":1,"text":"turn the","final":false}"#,
        ];
        for frame in heard {
            let mut session = running_ping();
            session.handle(Input::GatewayText(frame.into()), 100);
            let event = connecting_state(&lost(&mut session, None, 200)).expect("a state");
            assert!(event.unsent, "{frame}");
            assert_eq!(event.reason.as_deref(), Some("reconnecting"));
            assert_eq!(
                event.to_json(),
                r#"{"reason":"reconnecting","state":"connecting","type":"native_state","unsent":true}"#
            );
        }
        let mut session = running(Mode::PushToTalk);
        session.handle(Input::Ptt { down: true }, 100);
        assert!(
            connecting_state(&lost(&mut session, None, 200))
                .unwrap()
                .unsent
        );
    }

    #[test]
    fn a_loss_while_nobody_was_heard_carries_no_unsent_flag() {
        let mut session = running_ping();
        // A finished utterance is not one the gateway still waits on.
        session.handle(
            Input::GatewayText(r#"{"type":"vad","speaking":true}"#.into()),
            100,
        );
        session.handle(
            Input::GatewayText(r#"{"type":"vad","speaking":false}"#.into()),
            150,
        );
        let event = connecting_state(&lost(&mut session, None, 200)).expect("a state");
        assert!(!event.unsent);
        assert_eq!(
            event.to_json(),
            r#"{"reason":"reconnecting","state":"connecting","type":"native_state"}"#
        );
        // Push-to-talk with the button up.
        let mut session = running(Mode::PushToTalk);
        session.handle(Input::Ptt { down: true }, 100);
        session.handle(Input::Ptt { down: false }, 150);
        assert!(
            !connecting_state(&lost(&mut session, None, 200))
                .unwrap()
                .unsent
        );
    }

    #[test]
    fn a_network_change_pings_a_connection_that_looks_open() {
        let mut session = running_ping();
        let ping = session.handle(Input::NetworkChanged { available: true }, 1_000);
        assert_eq!(texts(&ping), vec![r#"{"type":"ping","id":1}"#.to_owned()]);
        assert!(session.ping_pending());
        // One ping at a time.
        assert!(session
            .handle(Input::NetworkChanged { available: true }, 1_200)
            .is_empty());
        // The pong (any message) answers it: no timeout later, and the next change pings again, with a new id.
        session.handle(
            Input::GatewayText(r#"{"type":"pong","id":1}"#.into()),
            1_300,
        );
        assert!(!session.ping_pending());
        assert!(session.handle(Input::PingTimeout, 4_000).is_empty());
        assert!(!session.is_reconnecting());
        let again = session.handle(Input::NetworkChanged { available: true }, 5_000);
        assert_eq!(texts(&again), vec![r#"{"type":"ping","id":2}"#.to_owned()]);
    }

    #[test]
    fn any_message_clears_a_pending_ping_not_only_the_pong() {
        for frame in [
            r#"{"type":"keepalive"}"#,
            r#"{"type":"vad","speaking":false}"#,
        ] {
            let mut session = running_ping();
            session.handle(Input::NetworkChanged { available: true }, 1_000);
            session.handle(Input::GatewayText(frame.into()), 1_100);
            assert!(!session.ping_pending(), "{frame}");
        }
        let mut session = running_ping();
        session.handle(Input::NetworkChanged { available: true }, 1_000);
        session.handle(Input::GatewayBinary(down(1, &[1, 0])), 1_100);
        assert!(!session.ping_pending());
    }

    #[test]
    fn a_ping_with_nothing_back_in_time_is_a_lost_connection() {
        let mut session = running_ping();
        session.handle(Input::NetworkChanged { available: true }, 1_000);
        let actions = session.handle(Input::PingTimeout, 1_000 + PING_TIMEOUT_MS);
        assert!(session.is_reconnecting());
        assert!(!session.ping_pending());
        assert!(actions.contains(&Action::DropSocket));
        assert!(actions.contains(&Action::FlushPlayback));
        assert!(actions.contains(&Action::Reconnect { after_ms: 250 }));
        assert_eq!(started(&actions), vec![(Cue::Lost, 0.3)]);
        // A timeout that arrives after the connection went anyway does nothing (the alert's end is only the
        // loop being stopped).
        assert!(session
            .handle(Input::PingTimeout, 5_000)
            .iter()
            .all(|a| matches!(a, Action::SetCue(None))));
    }

    #[test]
    fn a_gateway_that_does_not_answer_pings_is_never_sent_one() {
        let mut session = starting_session(Mode::HandsFree, READY_WITH_KEEPALIVE);
        session.start_cue_over();
        assert!(session
            .handle(Input::NetworkChanged { available: true }, 1_000)
            .is_empty());
        assert!(!session.ping_pending());
        let mut older = starting_session(Mode::HandsFree, READY);
        older.start_cue_over();
        assert!(older
            .handle(Input::NetworkChanged { available: true }, 1_000)
            .is_empty());
    }

    #[test]
    fn no_ping_before_ready_or_while_the_connection_is_being_got_back() {
        let mut session = Session::new(Mode::HandsFree);
        session.handle(Input::SocketOpened, 0);
        assert!(session
            .handle(Input::NetworkChanged { available: true }, 10)
            .is_empty());
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        session.handle(Input::SocketOpened, 1_300);
        assert!(
            !texts(&session.handle(Input::NetworkChanged { available: true }, 1_400))
                .iter()
                .any(|t| t.contains("ping"))
        );
    }

    #[test]
    fn the_network_being_lost_is_a_lost_connection_at_once() {
        let mut session = running_ping();
        let actions = session.handle(Input::NetworkChanged { available: false }, 1_000);
        assert!(session.is_reconnecting());
        assert!(actions.contains(&Action::DropSocket));
        assert!(actions.contains(&Action::Reconnect { after_ms: 250 }));
        assert_eq!(started(&actions), vec![(Cue::Lost, 0.3)]);
        // Already reconnecting: nothing more, and no second alert.
        assert!(session
            .handle(Input::NetworkChanged { available: false }, 1_100)
            .is_empty());
        // Nor before the first `ready`.
        let mut starting = Session::new(Mode::HandsFree);
        starting.handle(Input::SocketOpened, 0);
        assert!(starting
            .handle(Input::NetworkChanged { available: false }, 10)
            .is_empty());
        assert!(!starting.is_reconnecting());
    }

    #[test]
    fn a_pending_ping_is_dropped_when_the_network_goes() {
        let mut session = running_ping();
        session.handle(Input::NetworkChanged { available: true }, 1_000);
        session.handle(Input::NetworkChanged { available: false }, 1_100);
        assert!(!session.ping_pending());
    }

    #[test]
    fn a_network_coming_back_skips_the_reconnect_wait() {
        let mut session = running_ping();
        session.handle(Input::NetworkChanged { available: false }, 1_000);
        // Several failed attempts later the wait is long; the network comes back and the next attempt is now.
        for step in 1..=4u64 {
            lost(&mut session, None, 1_000 + step * 3_000);
        }
        let now = 14_000;
        let actions = session.handle(Input::NetworkChanged { available: true }, now);
        assert_eq!(
            actions,
            vec![Action::DropSocket, Action::Reconnect { after_ms: 0 }]
        );
        assert!(session.is_reconnecting());
        // A flapping network does not restart the attempt every time.
        assert!(session
            .handle(Input::NetworkChanged { available: true }, now + 200)
            .is_empty());
        assert_eq!(
            session
                .handle(Input::NetworkChanged { available: true }, now + 1_000)
                .len(),
            2
        );
        // The attempt then goes the usual way.
        let ready = back(&mut session, now + 1_200, READY_PING);
        assert_eq!(started(&ready), vec![(Cue::Reconnected, 0.3)]);
        assert!(!session.is_reconnecting());
    }

    #[test]
    fn a_network_coming_back_leaves_an_attempt_whose_socket_is_open_alone() {
        let mut session = running_ping();
        lost(&mut session, None, 1_000);
        session.handle(Input::SocketOpened, 1_300);
        assert!(session
            .handle(Input::NetworkChanged { available: true }, 1_400)
            .is_empty());
    }

    /// `session.rs` mirrors the timings in gateway-events (the source of truth); a change there that
    /// is not made here is caught.
    #[test]
    fn the_timings_match_the_gateway_events_constants() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../gateway-events/src/voice-protocol.ts");
        let Ok(source) = std::fs::read_to_string(&path) else {
            // Built outside the monorepo: nothing to compare with.
            return;
        };
        let number = |name: &str| -> u64 {
            let line = source
                .lines()
                .find(|line| line.contains(&format!("export const {name} ")))
                .unwrap_or_else(|| panic!("{name} not found"));
            let value = line.split('=').nth(1).unwrap().trim().replace('_', "");
            value.split_whitespace().next().unwrap().parse().unwrap()
        };
        assert_eq!(number("VOICE_RECONNECT_GIVE_UP_MS"), RECONNECT_GIVE_UP_MS);
        assert_eq!(number("VOICE_PING_TIMEOUT_MS"), PING_TIMEOUT_MS);
        assert_eq!(number("VOICE_READY_TIMEOUT_MS"), READY_TIMEOUT_MS);
        let line = source
            .lines()
            .find(|line| line.contains("export const VOICE_RECONNECT_BACKOFF_MS"))
            .expect("backoff");
        let list = line.split('[').nth(1).unwrap().split(']').next().unwrap();
        let backoff: Vec<u64> = list
            .split(',')
            .map(|n| n.trim().replace('_', "").parse().unwrap())
            .collect();
        assert_eq!(backoff, RECONNECT_BACKOFF_MS.to_vec());
    }
}
