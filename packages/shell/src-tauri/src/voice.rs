//! The native voice session (contracts/native-voice.md).
//!
//! Voice mode must keep working with the screen locked, and a backgrounded
//! WebView may suspend JavaScript, so while it runs the whole loop is native:
//! platform audio (Kotlin on Android, Swift on iOS) captures and plays, this
//! module owns the gateway socket through the `stream` machinery, and the two
//! are joined by [`hundredfold_voice_core::session::Session`]. Binary audio
//! never reaches JavaScript. The WebView only sends the four commands below and
//! receives the gateway's JSON frames (plus `native_state` frames about the
//! native session itself) on a channel; if it is suspended or gone, the session
//! carries on.

use hundredfold_voice_core::{
    cues::render_loop,
    diag_debug, diag_info, diag_warn,
    protocol::{Mode, Onset},
    session::{
        Action, Input, NativeState, Session, PING_TIMEOUT_MS, READY_TIMEOUT_MS, USER_PAUSE_HOLD_MS,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, ipc::InvokeResponseBody, Runtime, State, WebviewWindow};
use tokio::sync::{
    mpsc::{self, error::TrySendError},
    oneshot,
};

use crate::{
    commands::{confine, NativeError, NativeState as ShellState},
    origin::{CanonicalOrigin, GatewayTarget},
    stream::{open_gateway_stream, OutgoingFrame, SocketSink},
};

/// Up-frames queued between the platform's capture thread and the session. At
/// 50 frames a second this is about five seconds; older audio is worthless to
/// a live conversation, so a full queue drops the newest frame.
const CAPTURE_QUEUE_FRAMES: usize = 256;
/// How long `voice_start` waits for the gateway socket to connect.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long `voice_stop` waits for the session to finish ending.
const STOP_WAIT: Duration = Duration::from_secs(3);
/// How long `voice_start` waits for a run that is already ending (a stop was asked for, and the
/// socket, the audio engine and the audio session are still being released) before it answers
/// `voice-busy`. Longer than `STOP_WAIT`: that one gives up on a slow teardown, this one is what
/// the next start rides out.
const TEARDOWN_WAIT: Duration = Duration::from_secs(8);
const TEARDOWN_POLL: Duration = Duration::from_millis(20);
/// How often the session's running counts are logged.
const STATS_EVERY: Duration = Duration::from_secs(10);
/// A gap this long between gateway frames is worth a warning: the gateway sends a keepalive well inside it.
const GATEWAY_SILENCE_WARN: Duration = Duration::from_secs(15);
/// How long the end of a run waits for the platform to release the audio before it gives the voice
/// slot up anyway (see [`PlatformThread`]).
const PLATFORM_STOP_WAIT: Duration = Duration::from_secs(3);
/// A platform audio call running this long has not returned and will not: the run is ended.
const PLATFORM_CALL_STUCK: Duration = Duration::from_secs(5);
const PLATFORM_CHECK_EVERY: Duration = Duration::from_secs(1);

/// What the session asks of the platform's audio code.
#[derive(Clone, Debug, PartialEq)]
pub enum PlatformCommand {
    ConfigureOnset(Onset),
    Play {
        segment_id: u32,
        pcm: Vec<u8>,
    },
    SegmentEnd(u32),
    Flush,
    Pause,
    Resume,
    /// Loop this PCM16LE mono 24 kHz buffer as a sound cue, on a channel of its own beside the speech
    /// player (never through it, so it cannot arm the onset detector); `None` stops the cue.
    Cue(Option<Vec<u8>>),
    /// Whether the listener has paused voice mode. The platform keeps the system's own input mute
    /// in step (iOS: the AirPods press mutes the call), so the next press toggles the right way.
    /// Sent after every pause or resume input, so a press the session could not take (before `ready`)
    /// is put right too.
    UserPaused(bool),
}

/// The platform half of native voice. Android implements it over JNI, iOS over
/// C-ABI functions exported by Swift. Platform code reports back through
/// [`platform_capture`] and [`platform_event`].
pub trait AudioPlatform: Send + Sync + 'static {
    /// Ask for microphone access (Android also asks for notification access, which voice does not
    /// need). Blocks until answered. `permission-denied` means the person refused; anything that kept the question from being asked or answered is its own error.
    fn request_permissions(&self) -> Result<(), NativeError>;
    /// Start the audio session (Android: the foreground service). Capture runs
    /// from here on; frames are dropped by the session until the gateway is
    /// ready.
    fn start(&self, mode: Mode) -> Result<(), NativeError>;
    fn command(&self, command: PlatformCommand);
    fn stop(&self);
}

#[cfg(target_os = "android")]
fn platform() -> Option<Arc<dyn AudioPlatform>> {
    crate::android::platform()
}

#[cfg(target_os = "ios")]
fn platform() -> Option<Arc<dyn AudioPlatform>> {
    crate::ios::install_log_sink();
    Some(Arc::new(crate::ios::IosPlatform))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn platform() -> Option<Arc<dyn AudioPlatform>> {
    None
}

/// What the answer to a permission prompt means for the start. `None` is a prompt nothing answered,
/// whether interrupted or left open too long: nobody refused, so it is not reported as a refusal.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn permission_answer(granted: Option<bool>) -> Result<(), NativeError> {
    match granted {
        Some(true) => Ok(()),
        Some(false) => Err(NativeError::permission_denied()),
        None => Err(NativeError::transport()),
    }
}

/// A permission prompt that the platform answers later, from another thread.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) struct PermissionPrompt {
    /// `None` while the prompt is open, `Some(None)` once it closed with nobody answering.
    answer: Mutex<Option<Option<bool>>>,
    closed: Condvar,
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
impl PermissionPrompt {
    pub(crate) const fn new() -> Self {
        Self {
            answer: Mutex::new(None),
            closed: Condvar::new(),
        }
    }

    /// Opens the prompt and blocks until it closes, at most `timeout`.
    pub(crate) fn ask(
        &self,
        timeout: Duration,
        open: impl FnOnce() -> Result<(), NativeError>,
    ) -> Result<(), NativeError> {
        *self.answer.lock().map_err(|_| NativeError::transport())? = None;
        open()?;
        let guard = self.answer.lock().map_err(|_| NativeError::transport())?;
        let (guard, _) = self
            .closed
            .wait_timeout_while(guard, timeout, |answer| answer.is_none())
            .map_err(|_| NativeError::transport())?;
        permission_answer(guard.flatten())
    }

    pub(crate) fn answer(&self, granted: Option<bool>) {
        if let Ok(mut answer) = self.answer.lock() {
            *answer = Some(granted);
            self.closed.notify_all();
        }
    }
}

#[derive(Clone, Copy)]
struct Status {
    running: bool,
    /// A stop has been asked for (or the session decided to end) and the run is still releasing
    /// its sockets and audio. `running` stays true until that is done.
    stopping: bool,
    state: &'static str,
}

struct Active {
    id: u64,
    /// The start token the web side minted for this run (see [`Stops`]); `None` from a web build that predates it.
    token: Option<String>,
    control: mpsc::UnboundedSender<Input>,
    #[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
    capture: mpsc::Sender<Vec<u8>>,
    status: Arc<Mutex<Status>>,
}

/// The one running session, reachable from platform callbacks that have no
/// access to Tauri state.
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);
static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
/// What the in-app stops (`voice_stop`) have cancelled; see [`Stops`].
static STOPS: Stops = Stops::new();
/// How long a stop for a start token is remembered. A stop that overtakes its start (the IPC calls can
/// arrive in either order) has to still be there when the start looks, which can be after a permission
/// prompt that sat on screen; tokens are unique per run, so a stale entry matches nothing.
const STOPPED_TOKEN_TTL: Duration = Duration::from_secs(300);
/// The most stopped tokens kept; the oldest go first.
const STOPPED_TOKENS_MAX: usize = 64;
/// Longest start token accepted.
const TOKEN_MAX_LEN: usize = 64;

/// A start token: the web side mints one per run and sends it with `voice_start` and with the
/// `voice_stop` that is meant for that run. Letters, digits, `-` and `_` only, so it is safe to log.
fn parse_token(token: Option<String>) -> Result<Option<String>, NativeError> {
    match token {
        None => Ok(None),
        Some(token)
            if !token.is_empty()
                && token.len() <= TOKEN_MAX_LEN
                && token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') =>
        {
            Ok(Some(token))
        }
        Some(_) => Err(NativeError::invalid_request()),
    }
}

/// Which starts a `voice_stop` has cancelled.
///
/// A stop carrying a start token cancels only the start (or run) carrying that token, so one chat's
/// controller cannot cancel another's: the token is remembered, which also makes a stop that reaches
/// Rust before its start has looked still cancel it. A stop without a token (a web build that predates
/// tokens) bumps `epoch`, which cancels every start that began before it, as it always did.
/// Stops from the platform (notification, lock screen, audio focus) touch neither: they end the run in
/// the slot and say nothing about a start that is waiting.
struct Stops {
    epoch: AtomicU64,
    tokens: Mutex<VecDeque<(String, Instant)>>,
}

impl Stops {
    const fn new() -> Self {
        Self {
            epoch: AtomicU64::new(0),
            tokens: Mutex::new(VecDeque::new()),
        }
    }

    /// Read before anything else when a start begins, so a stop that lands during its setup still cancels it.
    fn began(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    /// Records a stop: for `token` alone, or, with none, for every start that began before it.
    fn record(&self, token: Option<&str>) {
        self.record_at(token, Instant::now());
    }

    fn record_at(&self, token: Option<&str>, now: Instant) {
        let Some(token) = token else {
            self.epoch.fetch_add(1, Ordering::SeqCst);
            return;
        };
        let mut tokens = self.tokens.lock().unwrap_or_else(|e| e.into_inner());
        Self::expire(&mut tokens, now);
        // A repeated stop starts the memory again, so the queue stays ordered oldest first.
        tokens.retain(|(t, _)| t != token);
        tokens.push_back((token.to_owned(), now));
        while tokens.len() > STOPPED_TOKENS_MAX {
            tokens.pop_front();
        }
    }

    /// Whether a start that `began` at that epoch and carries `token` has been stopped.
    fn cancelled(&self, began: u64, token: Option<&str>) -> bool {
        self.cancelled_at(began, token, Instant::now())
    }

    fn cancelled_at(&self, began: u64, token: Option<&str>, now: Instant) -> bool {
        if self.epoch.load(Ordering::SeqCst) != began {
            return true;
        }
        let Some(token) = token else { return false };
        let mut tokens = self.tokens.lock().unwrap_or_else(|e| e.into_inner());
        Self::expire(&mut tokens, now);
        tokens.iter().any(|(t, _)| t == token)
    }

    fn expire(tokens: &mut VecDeque<(String, Instant)>, now: Instant) {
        while tokens
            .front()
            .is_some_and(|(_, at)| now.saturating_duration_since(*at) >= STOPPED_TOKEN_TTL)
        {
            tokens.pop_front();
        }
    }
}

/// Capture blocks handed over by the platform, their bytes, and those dropped because the session
/// was not keeping up. Plain counters: the capture thread does no formatting for them.
static CAPTURE_BLOCKS: AtomicU64 = AtomicU64::new(0);
static CAPTURE_BYTES: AtomicU64 = AtomicU64::new(0);
static CAPTURE_DROPPED: AtomicU64 = AtomicU64::new(0);
/// The run whose platform stop has not returned, or 0. While it is set the platform's audio calls are
/// stuck (an audio API waiting on itself), and a new run would hang on its first call too, so a start
/// is refused with `voice-audio-stuck` instead of `voice-busy` or a start that never answers.
static PLATFORM_STUCK: AtomicU64 = AtomicU64::new(0);

/// What a run's platform thread is asked to do.
enum PlatformJob {
    Command(PlatformCommand),
    /// Stop the platform, say so, and end the thread.
    Stop(oneshot::Sender<()>),
}

/// A run's calls into the platform's audio code (Swift on iOS, Kotlin on Android), made one at a
/// time and in order on a thread of their own. They block, and one that never returns must not take
/// the session loop with it: made on the loop's task, a stuck call stopped the gateway's frames, the
/// socket's pongs and the stop that would have ended the run, so the voice slot stayed taken (every
/// start refused as busy) until the app was killed.
struct PlatformThread {
    jobs: Option<std::sync::mpsc::Sender<PlatformJob>>,
    /// When the call under way began, while one is.
    busy_since: Arc<Mutex<Option<Instant>>>,
    /// Used directly when no thread could be started.
    platform: Arc<dyn AudioPlatform>,
}

impl PlatformThread {
    fn spawn(run: u64, platform: Arc<dyn AudioPlatform>) -> Self {
        let (jobs, queue) = std::sync::mpsc::channel::<PlatformJob>();
        let worker = platform.clone();
        let busy_since = Arc::new(Mutex::new(None));
        let busy = busy_since.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("voice-platform-{run}"))
            .spawn(move || {
                let mark = |at: Option<Instant>| {
                    if let Ok(mut busy) = busy.lock() {
                        *busy = at;
                    }
                };
                for job in queue {
                    match job {
                        PlatformJob::Command(command) => {
                            mark(Some(Instant::now()));
                            worker.command(command);
                            mark(None);
                        }
                        PlatformJob::Stop(done) => {
                            worker.stop();
                            let _ = done.send(());
                            return;
                        }
                    }
                }
                // The run ended without asking for a stop: release the audio all the same.
                worker.stop();
            });
        if let Err(error) = &spawned {
            diag_warn!("event=platform_thread_failed run={run} error={error}");
        }
        Self {
            jobs: spawned.is_ok().then_some(jobs),
            busy_since,
            platform,
        }
    }

    /// How long the call under way has been running, if one is.
    fn stuck_for(&self) -> Option<Duration> {
        self.busy_since
            .lock()
            .ok()
            .and_then(|busy| busy.map(|since| since.elapsed()))
    }

    fn command(&self, command: PlatformCommand) {
        match &self.jobs {
            Some(jobs) => {
                let _ = jobs.send(PlatformJob::Command(command));
            }
            None => self.platform.command(command),
        }
    }

    /// Asks for the platform's stop; the receiver answers when it has returned.
    fn stop(&self) -> oneshot::Receiver<()> {
        let (done, stopped) = oneshot::channel();
        match &self.jobs {
            Some(jobs) => {
                let _ = jobs.send(PlatformJob::Stop(done));
            }
            None => {
                self.platform.stop();
                let _ = done.send(());
            }
        }
        stopped
    }
}

/// A start while an earlier run's audio calls are stuck would hang on its own first one.
fn refuse_if_platform_stuck(stuck: &AtomicU64, session_id: &str) -> Result<(), NativeError> {
    let run = stuck.load(Ordering::SeqCst);
    if run == 0 {
        return Ok(());
    }
    diag_warn!(
        "event=voice_start_refused session_id={session_id} reason=platform_stuck stuck_run={run}"
    );
    Err(NativeError::voice_audio_stuck())
}

/// Waits up to `wait` for run `id`'s platform stop. Returns whether it came back. One that does not
/// leaves the run's id in `stuck` until it does, and logs both ends, so the run can end (and give the
/// voice slot up) while the audio is still stuck.
async fn await_platform_stop(
    id: u64,
    stopped: oneshot::Receiver<()>,
    wait: Duration,
    stuck: &'static AtomicU64,
) -> bool {
    let started = Instant::now();
    let mut stopped = stopped;
    if tokio::time::timeout(wait, &mut stopped).await.is_ok() {
        return true;
    }
    stuck.store(id, Ordering::SeqCst);
    diag_warn!(
        "event=platform_stop_stuck run={id} waited_ms={}",
        wait.as_millis()
    );
    tauri::async_runtime::spawn(async move {
        let _ = stopped.await;
        let _ = stuck.compare_exchange(id, 0, Ordering::SeqCst, Ordering::SeqCst);
        diag_warn!(
            "event=platform_stop_returned_late run={id} ms={}",
            started.elapsed().as_millis()
        );
    });
    false
}

/// Captured audio from the platform. Called on the capture thread; never
/// blocks.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub fn platform_capture(bytes: &[u8]) {
    CAPTURE_BLOCKS.fetch_add(1, Ordering::Relaxed);
    CAPTURE_BYTES.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    if let Ok(active) = ACTIVE.lock() {
        if let Some(active) = active.as_ref() {
            if let Err(TrySendError::Full(_)) = active.capture.try_send(bytes.to_vec()) {
                let dropped = CAPTURE_DROPPED.fetch_add(1, Ordering::Relaxed) + 1;
                // Powers of two only: a stuck session would otherwise log 50 lines a second.
                if dropped.is_power_of_two() {
                    diag_warn!(
                        "event=capture_queue_full run={} dropped_total={dropped} queue_frames={CAPTURE_QUEUE_FRAMES}",
                        active.id
                    );
                }
            }
        }
    }
}

/// An event from platform audio: an onset, a segment that finished playing, a
/// Stop from the notification or lock screen, or an audio interruption.
pub fn platform_event(input: Input) {
    deliver(&ACTIVE, input);
}

/// The in-app stop. With a `token`, cancels the start carrying it and stops the run in `slot` only if
/// that run carries it too; without one, cancels every start that began before it and stops whatever
/// runs. Returns the status of the run it stopped, for the caller to wait on.
fn user_stop(
    slot: &Mutex<Option<Active>>,
    stops: &Stops,
    token: Option<&str>,
) -> Option<Arc<Mutex<Status>>> {
    // Recorded before the delivery: a start that claims the slot in between sees it when it looks again.
    stops.record(token);
    let active = slot.lock().ok()?;
    let active = active.as_ref()?;
    if token.is_some() && active.token.as_deref() != token {
        return None;
    }
    mark_stopping(&active.status);
    let _ = active.control.send(Input::Stop {
        reason: "user".into(),
    });
    Some(active.status.clone())
}

/// Hands an event to the run in `slot`. A stop marks the run as ending at once, so a start that
/// arrives before the session has got to it waits for it rather than being refused.
fn deliver(slot: &Mutex<Option<Active>>, input: Input) {
    if let Ok(active) = slot.lock() {
        if let Some(active) = active.as_ref() {
            if matches!(input, Input::Stop { .. }) {
                mark_stopping(&active.status);
            }
            let _ = active.control.send(input);
        }
    }
}

fn mark_stopping(status: &Mutex<Status>) {
    if let Ok(mut status) = status.lock() {
        if status.running {
            status.stopping = true;
        }
    }
}

/// A run that never got as far as `run_session` (cancelled, refused permission, or failed to bring the
/// platform up): empties `slot` if this run still holds it, and marks the run ended, which is otherwise
/// `run_session`'s job. A `voice_stop` waiting on this run's status returns then, not after `STOP_WAIT`.
fn give_back(slot: &Mutex<Option<Active>>, id: u64) {
    let held = slot.lock().ok().and_then(|mut held| {
        if held.as_ref().is_some_and(|a| a.id == id) {
            held.take()
        } else {
            None
        }
    });
    if let Some(active) = held {
        mark_ended(&active.status);
    }
}

fn mark_ended(status: &Mutex<Status>) {
    if let Ok(mut status) = status.lock() {
        status.running = false;
        status.stopping = false;
        status.state = NativeState::Stopped.as_str();
    }
}

/// One gateway connection's events, tagged with the connection they came from. A run that reconnects
/// has had several; only the current one's events reach the session, so a dead connection's late
/// close cannot count against the next one.
struct VoiceSink {
    events: mpsc::UnboundedSender<(u64, Input)>,
    connection: u64,
}

impl VoiceSink {
    fn send(&self, input: Input) -> bool {
        self.events.send((self.connection, input)).is_ok()
    }
}

impl SocketSink for VoiceSink {
    fn opened(&self, _: &str) -> bool {
        self.send(Input::SocketOpened)
    }
    fn text(&self, _: &str, text: String) -> bool {
        self.send(Input::GatewayText(text))
    }
    fn binary(&self, _: &str, bytes: Vec<u8>) -> bool {
        self.send(Input::GatewayBinary(bytes))
    }
    fn closed(&self, _: &str, code: Option<u16>, reason: String) {
        self.send(Input::SocketClosed { code, reason });
    }
    fn failed(&self, _: &str) {
        self.send(Input::SocketClosed {
            code: None,
            reason: String::new(),
        });
    }
}

/// Opens connection number `connection` of a run; returns its sender.
type Reopen =
    Box<dyn Fn(u64) -> Result<mpsc::UnboundedSender<OutgoingFrame>, NativeError> + Send + 'static>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStartInput {
    pub target: GatewayTarget,
    pub session_id: String,
    pub mode: String,
    /// Identifies this run, so the `voice_stop` that carries it cancels this start and no other.
    /// Absent from a web build that predates it.
    #[serde(default)]
    pub token: Option<String>,
}

/// The input of `voice_stop`; the whole input is optional, for a web build that sends none.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStopInput {
    /// The token of the run being stopped. Without one, the stop applies to every start and run.
    #[serde(default)]
    pub token: Option<String>,
}

#[derive(Deserialize)]
pub struct VoicePttInput {
    pub down: bool,
}

/// The input of `voice_decision_reply`: a tap on the decision confirmation's Yes, No or Cancel.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDecisionReplyInput {
    pub decision_id: String,
    pub reply: String,
}

#[derive(Debug, Serialize)]
pub struct VoiceAck {
    pub ok: bool,
}

#[derive(Debug, Serialize)]
pub struct VoiceStatus {
    pub running: bool,
    pub state: &'static str,
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && id != "."
        && id != ".."
}

/// The gateway path for a voice session, or `None` for an id that is not a
/// plain identifier.
pub fn voice_path(session_id: &str) -> Option<String> {
    valid_session_id(session_id).then(|| format!("/ws/voice/{session_id}"))
}

fn lock_status(status: &Mutex<Status>) -> Status {
    status.lock().map(|s| *s).unwrap_or(Status {
        running: false,
        stopping: false,
        state: "idle",
    })
}

/// Why the single session slot could not be taken.
#[derive(Debug, PartialEq)]
enum Refusal {
    /// A run is live: this start is refused.
    Busy {
        active_run: u64,
    },
    /// A run is ending: a start may wait for it.
    Ending {
        active_run: u64,
    },
    Poisoned,
}

/// Takes the single session slot for `new`, or gives it back with the reason it could not be
/// taken. A run that has finished (`running` false) does not hold it.
fn try_claim(slot: &Mutex<Option<Active>>, new: Active) -> Result<(), (Refusal, Active)> {
    let Ok(mut slot) = slot.lock() else {
        return Err((Refusal::Poisoned, new));
    };
    if let Some(current) = slot.as_ref() {
        let status = lock_status(&current.status);
        if status.running {
            let active_run = current.id;
            let refusal = if status.stopping {
                Refusal::Ending { active_run }
            } else {
                Refusal::Busy { active_run }
            };
            return Err((refusal, new));
        }
    }
    *slot = Some(new);
    Ok(())
}

/// Reserves the single session slot. A live run refuses the start at once (`voice-busy`). A run that
/// is already ending is waited for, up to `wait`: the stop came first, so the start that follows it
/// has to follow it, not fail because the audio session is still being released. A `voice_stop` that
/// comes after the start began (the epoch moved past `began`, or it carries the start's own token) cancels
/// the start with `voice-cancelled`: it is aimed at the run being started, which is not in the slot.
async fn claim_slot(
    slot: &Mutex<Option<Active>>,
    stops: &Stops,
    began: u64,
    new: Active,
    wait: Duration,
    session_id: &str,
) -> Result<(), NativeError> {
    claim_slot_between(slot, stops, began, new, wait, session_id, || {}).await
}

/// [`claim_slot`], calling `between` after each cancel check and before the claim it guards (tests use it
/// to land a stop in that gap).
async fn claim_slot_between(
    slot: &Mutex<Option<Active>>,
    stops: &Stops,
    began: u64,
    mut new: Active,
    wait: Duration,
    session_id: &str,
    between: impl Fn(),
) -> Result<(), NativeError> {
    let id = new.id;
    let token = new.token.clone();
    let started = Instant::now();
    let mut waited = false;
    loop {
        if stops.cancelled(began, new.token.as_deref()) {
            return Err(stopped_while_waiting(id, session_id, started));
        }
        between();
        match try_claim(slot, new) {
            Ok(()) => {
                // A Stop between the check above and the claim could not reach this run (it was not
                // in the slot yet), so look again now that it is.
                if stops.cancelled(began, token.as_deref()) {
                    give_back(slot, id);
                    return Err(stopped_while_waiting(id, session_id, started));
                }
                if waited {
                    diag_info!(
                        "event=voice_start_waited run={id} session_id={session_id} ms={}",
                        started.elapsed().as_millis()
                    );
                }
                return Ok(());
            }
            Err((Refusal::Poisoned, _)) => return Err(NativeError::transport()),
            Err((Refusal::Ending { active_run }, back)) if started.elapsed() < wait => {
                if !waited {
                    waited = true;
                    diag_info!(
                        "event=voice_start_waiting run={id} session_id={session_id} reason=ending active_run={active_run}"
                    );
                }
                new = back;
                tokio::time::sleep(TEARDOWN_POLL).await;
            }
            Err((refusal, _)) => {
                let active_run = match refusal {
                    Refusal::Busy { active_run } | Refusal::Ending { active_run } => active_run,
                    Refusal::Poisoned => 0,
                };
                diag_warn!(
                    "event=voice_start_refused run={id} session_id={session_id} reason=busy active_run={active_run} waited_ms={}",
                    started.elapsed().as_millis()
                );
                return Err(NativeError::voice_busy());
            }
        }
    }
}

fn stopped_while_waiting(id: u64, session_id: &str, started: Instant) -> NativeError {
    diag_warn!(
        "event=voice_start_cancelled run={id} session_id={session_id} reason=stop_while_waiting ms={}",
        started.elapsed().as_millis()
    );
    NativeError::voice_cancelled()
}

#[tauri::command]
pub async fn voice_start<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, ShellState>,
    input: VoiceStartInput,
    on_event: Channel<InvokeResponseBody>,
) -> Result<VoiceAck, NativeError> {
    start_on(platform, window, state, input, on_event).await
}

/// `voice_start` over whatever platform audio `find_platform` gives, so tests can bring their own.
async fn start_on<R: Runtime>(
    find_platform: impl FnOnce() -> Option<Arc<dyn AudioPlatform>>,
    window: WebviewWindow<R>,
    state: State<'_, ShellState>,
    input: VoiceStartInput,
    on_event: Channel<InvokeResponseBody>,
) -> Result<VoiceAck, NativeError> {
    confine(&window)?;
    let started_at = Instant::now();
    // Read before anything else, so a `voice_stop` that lands during the setup below still cancels this start.
    let began = STOPS.began();
    let token = parse_token(input.token.clone())?;
    let mode = Mode::parse(&input.mode).ok_or_else(NativeError::invalid_request)?;
    let path = voice_path(&input.session_id).ok_or_else(NativeError::invalid_path)?;
    let origin = CanonicalOrigin::parse(&input.target.origin)?;
    let platform = find_platform().ok_or_else(NativeError::unsupported)?;
    if crate::credentials::get_off_runtime(&state.credentials, &origin)
        .await?
        .is_none()
    {
        return Err(NativeError::not_paired());
    }
    refuse_if_platform_stuck(&PLATFORM_STUCK, &input.session_id)?;

    // Reserve the single session slot before touching the platform.
    let (control_tx, control_rx) = mpsc::unbounded_channel();
    // This session's own handle, for ending it if the connect fails; the global
    // slot may already belong to a later session by then.
    let own_control = control_tx.clone();
    let (capture_tx, capture_rx) = mpsc::channel(CAPTURE_QUEUE_FRAMES);
    let status = Arc::new(Mutex::new(Status {
        running: true,
        stopping: false,
        state: NativeState::Connecting.as_str(),
    }));
    let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    claim_slot(
        &ACTIVE,
        &STOPS,
        began,
        Active {
            id,
            token: token.clone(),
            control: control_tx.clone(),
            capture: capture_tx,
            status: status.clone(),
        },
        TEARDOWN_WAIT,
        &input.session_id,
    )
    .await?;
    // The run this start waited for may have ended with its audio stuck (the slot is given up then).
    if let Err(error) = refuse_if_platform_stuck(&PLATFORM_STUCK, &input.session_id) {
        give_back(&ACTIVE, id);
        mark_ended(&status);
        return Err(error);
    }
    // The capture counters are process-wide: a run's `stats` lines count from its own start.
    CAPTURE_BLOCKS.store(0, Ordering::Relaxed);
    CAPTURE_BYTES.store(0, Ordering::Relaxed);
    CAPTURE_DROPPED.store(0, Ordering::Relaxed);
    diag_info!(
        "event=voice_start run={id} session_id={} mode={:?}",
        input.session_id,
        mode
    );
    // Every exit before `run_session` takes over: give the slot back and mark this run ended.
    let release = {
        let status = status.clone();
        move || {
            give_back(&ACTIVE, id);
            mark_ended(&status);
        }
    };

    let permitted = {
        let platform = platform.clone();
        tauri::async_runtime::spawn_blocking(move || platform.request_permissions())
            .await
            .unwrap_or_else(|_| Err(NativeError::transport()))
    };
    diag_info!(
        "event=voice_permissions run={id} granted={} code={} ms={}",
        permitted.is_ok(),
        permitted.as_ref().err().map_or("none", |error| error.code),
        started_at.elapsed().as_millis()
    );
    // The permission prompt can sit on screen for a while: an in-app stop meanwhile ends this start,
    // whatever the answer, before the platform audio session (and Android's foreground service) is
    // brought up for nothing.
    if STOPS.cancelled(began, token.as_deref()) {
        diag_info!("event=voice_start_cancelled run={id} at=permissions");
        release();
        return Err(NativeError::voice_cancelled());
    }
    if let Err(error) = permitted {
        release();
        return Err(error);
    }
    // Starting the audio session can wait on the OS (Android brings up the
    // foreground service), so it runs off the async workers.
    let started = {
        let platform = platform.clone();
        tauri::async_runtime::spawn_blocking(move || platform.start(mode)).await
    };
    match started {
        Ok(Ok(())) => diag_info!(
            "event=platform_started run={id} ms={}",
            started_at.elapsed().as_millis()
        ),
        Ok(Err(error)) => {
            diag_warn!(
                "event=platform_start_failed run={id} code={} ms={}",
                error.code,
                started_at.elapsed().as_millis()
            );
            // The service may still come up late; make sure nothing is left running.
            platform.stop();
            release();
            return Err(error);
        }
        Err(_) => {
            diag_warn!("event=platform_start_failed run={id} code=join_error");
            platform.stop();
            release();
            return Err(NativeError::transport());
        }
    }
    let (socket_tx, socket_rx) = mpsc::unbounded_channel();
    let reopen: Reopen = {
        let credentials = state.credentials.clone();
        let streams = state.streams.clone();
        let target = input.target.clone();
        // A client coming back: the gateway resumes the conversation even if it still holds the old socket open.
        let path = format!("{path}?resume=1");
        let events = socket_tx.clone();
        Box::new(move |connection| {
            open_gateway_stream(
                &credentials,
                &streams,
                &target,
                &path,
                VoiceSink {
                    events: events.clone(),
                    connection,
                },
            )
            .map(|(_, sender)| sender)
        })
    };
    let opened = {
        let (credentials, streams) = (state.credentials.clone(), state.streams.clone());
        let (target, path) = (input.target.clone(), path.clone());
        crate::credentials::blocking(move || {
            open_gateway_stream(
                &credentials,
                &streams,
                &target,
                &path,
                VoiceSink {
                    events: socket_tx,
                    connection: 0,
                },
            )
        })
        .await
    };
    let (_, sender) = match opened {
        Ok(opened) => opened,
        Err(error) => {
            diag_warn!("event=socket_open_failed run={id} code={}", error.code);
            platform.stop();
            release();
            return Err(error);
        }
    };

    let (started_tx, started_rx) = oneshot::channel();
    tauri::async_runtime::spawn(run_session(
        id,
        mode,
        platform.clone(),
        sender,
        reopen,
        control_rx,
        socket_rx,
        capture_rx,
        on_event,
        status,
        started_tx,
    ));
    match tokio::time::timeout(CONNECT_TIMEOUT, started_rx).await {
        Ok(Ok(true)) => {
            diag_info!(
                "event=voice_connected run={id} ms={}",
                started_at.elapsed().as_millis()
            );
            Ok(VoiceAck { ok: true })
        }
        outcome => {
            diag_warn!(
                "event=voice_connect_failed run={id} timed_out={} ms={}",
                outcome.is_err(),
                started_at.elapsed().as_millis()
            );
            let _ = own_control.send(Input::Stop {
                reason: "connect_failed".into(),
            });
            Err(NativeError::transport())
        }
    }
}

#[tauri::command]
pub async fn voice_stop<R: Runtime>(
    window: WebviewWindow<R>,
    input: Option<VoiceStopInput>,
) -> Result<VoiceAck, NativeError> {
    confine(&window)?;
    let token = parse_token(input.and_then(|input| input.token))?;
    let status = user_stop(&ACTIVE, &STOPS, token.as_deref());
    diag_info!(
        "event=voice_stop_command has_token={} running={}",
        token.is_some(),
        status.as_ref().is_some_and(|s| lock_status(s).running)
    );
    // Return once the session has ended, so a start in the same tick is not refused
    // as busy. Bounded: the stop is already on its way if the session is slow to end.
    if let Some(status) = status {
        let deadline = tokio::time::Instant::now() + STOP_WAIT;
        while lock_status(&status).running && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        if lock_status(&status).running {
            // Teardown is stuck (the platform's stop has not returned); the next start waits and
            // is then refused, so leave a line that says why.
            diag_warn!(
                "event=voice_stop_timeout waited_ms={}",
                STOP_WAIT.as_millis()
            );
        }
    }
    Ok(VoiceAck { ok: true })
}

#[tauri::command]
pub async fn voice_ptt<R: Runtime>(
    window: WebviewWindow<R>,
    input: VoicePttInput,
) -> Result<VoiceAck, NativeError> {
    confine(&window)?;
    platform_event(Input::Ptt { down: input.down });
    Ok(VoiceAck { ok: true })
}

/// A tap on the decision confirmation's Yes, No or Cancel, sent to the gateway as a `decision_reply` frame. The
/// gateway handles it exactly as the spoken word, and ignores one that is not for the decision it is waiting on.
/// Nothing but the three words and a plain id crosses: anything else is refused here and never reaches the socket.
#[tauri::command]
pub async fn voice_decision_reply<R: Runtime>(
    window: WebviewWindow<R>,
    input: VoiceDecisionReplyInput,
) -> Result<VoiceAck, NativeError> {
    confine(&window)?;
    if hundredfold_voice_core::protocol::decision_reply_word(&input.reply).is_none()
        || !hundredfold_voice_core::protocol::valid_decision_id(&input.decision_id)
    {
        return Err(NativeError::invalid_request());
    }
    platform_event(Input::DecisionReply {
        decision_id: input.decision_id,
        reply: input.reply,
    });
    Ok(VoiceAck { ok: true })
}

/// The in-app control (or the lock screen, through the web) pauses voice mode: playback is held and
/// nothing is listened for, until `voice_resume`.
#[tauri::command]
pub async fn voice_pause<R: Runtime>(window: WebviewWindow<R>) -> Result<VoiceAck, NativeError> {
    confine(&window)?;
    platform_event(Input::UserPause);
    Ok(VoiceAck { ok: true })
}

#[tauri::command]
pub async fn voice_resume<R: Runtime>(window: WebviewWindow<R>) -> Result<VoiceAck, NativeError> {
    confine(&window)?;
    platform_event(Input::UserResume);
    Ok(VoiceAck { ok: true })
}

#[tauri::command]
pub async fn voice_status<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<VoiceStatus, NativeError> {
    confine(&window)?;
    let status = ACTIVE
        .lock()
        .ok()
        .and_then(|active| active.as_ref().map(|a| lock_status(&a.status)))
        .unwrap_or(Status {
            running: false,
            stopping: false,
            state: "idle",
        });
    Ok(VoiceStatus {
        running: status.running,
        state: status.state,
    })
}

/// Sleeps until `deadline`, or for ever without one.
async fn sleep_until(deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending::<()>().await,
    }
}

/// Waits out `hold` before the platform is stopped, unless a stop was already asked for (that one is not held:
/// a person ended the run and nothing is left to hear).
async fn hold_for_the_last_sound(stop_already_asked: bool, hold: Option<Duration>) {
    if let (false, Some(hold)) = (stop_already_asked, hold) {
        tokio::time::sleep(hold).await;
    }
}

/// When `ready` is due on a connection that opened at `now`: [`READY_TIMEOUT_MS`] after a reconnection attempt
/// was dialled (`began`), or after the socket opened for the first connection.
fn ready_due(
    began: Option<tokio::time::Instant>,
    now: tokio::time::Instant,
) -> tokio::time::Instant {
    began.unwrap_or(now) + Duration::from_millis(READY_TIMEOUT_MS)
}

#[allow(clippy::too_many_arguments)]
async fn run_session(
    id: u64,
    mode: Mode,
    platform: Arc<dyn AudioPlatform>,
    sender: mpsc::UnboundedSender<OutgoingFrame>,
    reopen: Reopen,
    mut control: mpsc::UnboundedReceiver<Input>,
    mut socket_events: mpsc::UnboundedReceiver<(u64, Input)>,
    mut capture: mpsc::Receiver<Vec<u8>>,
    web: Channel<InvokeResponseBody>,
    status: Arc<Mutex<Status>>,
    started: oneshot::Sender<bool>,
) {
    let mut started = Some(started);
    let mut session = Session::new(mode);
    session.set_run_id(id);
    let clock = Instant::now();
    let platform = PlatformThread::spawn(id, platform);
    let mut platform_stop: Option<oneshot::Receiver<()>> = None;
    // The connection whose events the session takes, and its sender; a reconnect moves both on.
    let mut sender = sender;
    let mut connection = 0u64;
    let mut reconnect_at: Option<tokio::time::Instant> = None;
    // A reconnection attempt whose socket has not opened by then has failed: a connect to an unreachable
    // gateway can otherwise hang for as long as the network stack allows.
    let mut attempt_deadline: Option<tokio::time::Instant> = None;
    // When the reconnection attempt under way was dialled: its `ready` is due [`READY_TIMEOUT_MS`] after that,
    // not after its socket opened, so a slow connect cannot stretch an attempt past the contract's ten seconds.
    let mut attempt_began: Option<tokio::time::Instant> = None;
    let mut platform_check = tokio::time::interval(PLATFORM_CHECK_EVERY);
    platform_check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut platform_reported = false;
    let mut last_gateway_rx = Instant::now();
    let mut last_stats = (Instant::now(), 0u64, 0u64);
    let mut play_commands = 0u64;
    // Set when the socket opens, cleared once `ready` has arrived (or the session ended).
    let mut ready_deadline: Option<tokio::time::Instant> = None;
    // Set when the listener pauses, cleared when the pause ends: a pause does not go on for ever.
    let mut user_pause_deadline: Option<tokio::time::Instant> = None;
    // What the platform was last told about the pause (false: not paused).
    let mut platform_user_paused = false;
    // Set while a `ping` is out: nothing at all from the gateway by then and the connection is lost.
    let mut ping_deadline: Option<tokio::time::Instant> = None;
    // The session ended with a sound still playing (the gave-up alert): the platform is held this long
    // before it is released, so the sound is heard.
    let mut stop_platform_after: Option<Duration> = None;
    let mut pending = session.begin();
    loop {
        // The session has decided to end (a stop, a closed socket, an error): from here the platform
        // is released, which can take a while, and a start that comes now waits for it.
        if session.is_stopped() {
            mark_stopping(&status);
        }
        for action in pending.drain(..) {
            match action {
                Action::SendText(text) => {
                    // Client frames carry only ids and numbers, never speech.
                    diag_debug!(
                        "event=client_frame run={id} chars={} frame={text}",
                        text.chars().count()
                    );
                    if sender.send(OutgoingFrame::Text(text)).is_err() {
                        diag_warn!("event=client_frame_not_sent run={id} reason=socket_task_gone");
                    }
                }
                Action::SendBinary(bytes) => {
                    let _ = sender.send(OutgoingFrame::Binary(bytes));
                }
                Action::Forward(json) => {
                    let _ = web.send(InvokeResponseBody::Json(json));
                }
                Action::State(event) => {
                    diag_info!(
                        "event=native_state run={id} state={} reason={:?} code={}",
                        event.state.as_str(),
                        event.reason.as_deref().unwrap_or(""),
                        event.code.map_or(-1, i32::from)
                    );
                    if let Ok(mut status) = status.lock() {
                        status.state = event.state.as_str();
                        // A stopped session still holds the slot until the platform has released the audio
                        // (or been given up on): only the end of this function clears `running`. A start that
                        // took the slot earlier would call into a platform whose stop is still under way.
                        if event.state == NativeState::Stopped {
                            status.stopping = true;
                        }
                    }
                    let _ = web.send(InvokeResponseBody::Json(event.to_json()));
                }
                Action::ConfigureOnset(onset) => {
                    platform.command(PlatformCommand::ConfigureOnset(onset))
                }
                Action::Play { segment_id, pcm } => {
                    play_commands += 1;
                    diag_debug!(
                        "event=platform_play run={id} segment={segment_id} bytes={} count={play_commands}",
                        pcm.len()
                    );
                    platform.command(PlatformCommand::Play { segment_id, pcm })
                }
                Action::SegmentEnd(segment) => {
                    diag_debug!("event=platform_segment_end run={id} segment={segment}");
                    platform.command(PlatformCommand::SegmentEnd(segment))
                }
                Action::SetCue(request) => {
                    diag_debug!(
                        "event=platform_cue run={id} cue={:?}",
                        request.as_ref().map(|request| request.cue)
                    );
                    platform.command(PlatformCommand::Cue(
                        request.map(|request| render_loop(request.cue, request.volume)),
                    ))
                }
                Action::FlushPlayback => {
                    diag_info!("event=platform_flush run={id} cause=gateway_stop_playback");
                    platform.command(PlatformCommand::Flush)
                }
                Action::PausePlayback => {
                    diag_info!("event=platform_pause run={id}");
                    platform.command(PlatformCommand::Pause)
                }
                Action::ResumePlayback => {
                    diag_info!("event=platform_resume run={id}");
                    platform.command(PlatformCommand::Resume)
                }
                Action::CloseSocket => {
                    let _ = sender.send(OutgoingFrame::Close);
                }
                Action::DropSocket => {
                    let _ = sender.send(OutgoingFrame::Abandon);
                    attempt_deadline = None;
                    attempt_began = None;
                }
                Action::Reconnect { after_ms } => {
                    // From here the old connection's events are stale.
                    connection += 1;
                    ready_deadline = None;
                    reconnect_at =
                        Some(tokio::time::Instant::now() + Duration::from_millis(after_ms));
                    diag_info!(
                        "event=reconnect_scheduled run={id} connection={connection} after_ms={after_ms}"
                    );
                }
                Action::StopPlatformAfter { after_ms } => {
                    diag_info!("event=platform_stop_after run={id} after_ms={after_ms}");
                    stop_platform_after = Some(Duration::from_millis(after_ms));
                }
                Action::StopPlatform => {
                    // An immediate stop outranks a timed one.
                    stop_platform_after = None;
                    if platform_stop.is_none() {
                        diag_info!("event=platform_stop run={id}");
                        platform_stop = Some(platform.stop());
                    }
                }
            }
        }
        if session.is_stopped() {
            break;
        }
        // A running connection that has gone quiet for several keepalives is dead, whatever its socket says.
        let silent_at = session.silence_limit_ms().map(|limit| {
            tokio::time::Instant::from_std(last_gateway_rx) + Duration::from_millis(limit)
        });
        // A lost connection is given up on two minutes after it went, even with an attempt still under way.
        let give_up_at = session
            .give_up_at_ms()
            .map(|at_ms| tokio::time::Instant::from_std(clock) + Duration::from_millis(at_ms));
        let input = tokio::select! {
            biased;
            // Events first: after the loop was not running for a while (the app frozen in the background),
            // what arrived meanwhile is read before any deadline is judged, so frames already queued are
            // not taken for silence, nor a `ready` already here for a timeout.
            input = control.recv() => match input {
                Some(input) => input,
                None => Input::Stop { reason: "closed".into() },
            },
            event = socket_events.recv() => match event {
                Some((from, input)) if from == connection => input,
                Some((from, input)) => {
                    diag_debug!(
                        "event=stale_connection_event run={id} from={from} current={connection} closed={}",
                        matches!(input, Input::SocketClosed { .. })
                    );
                    continue;
                }
                // `reopen` keeps a sender, so this does not happen while the run lives.
                None => continue,
            },
            _ = sleep_until(ready_deadline) => {
                ready_deadline = None;
                Input::ReadyTimeout
            }
            _ = sleep_until(user_pause_deadline) => {
                user_pause_deadline = None;
                Input::UserPauseTimeout
            }
            _ = sleep_until(ping_deadline) => {
                ping_deadline = None;
                Input::PingTimeout
            }
            _ = sleep_until(give_up_at) => Input::GiveUpDue,
            _ = sleep_until(reconnect_at) => {
                reconnect_at = None;
                match reopen(connection) {
                    Ok(opened) => {
                        diag_info!("event=reconnect_opening run={id} connection={connection}");
                        sender = opened;
                        let now = tokio::time::Instant::now();
                        attempt_began = Some(now);
                        attempt_deadline = Some(now + CONNECT_TIMEOUT);
                        continue;
                    }
                    Err(error) => {
                        diag_warn!(
                            "event=reconnect_open_failed run={id} connection={connection} code={}",
                            error.code
                        );
                        // No pairing any more: that is the end, not a connection to wait for.
                        let code = (error.code == "not-paired").then_some(4401);
                        Input::SocketClosed { code, reason: String::new() }
                    }
                }
            }
            _ = sleep_until(attempt_deadline) => {
                attempt_deadline = None;
                diag_warn!(
                    "event=reconnect_connect_timeout run={id} connection={connection} timeout_ms={}",
                    CONNECT_TIMEOUT.as_millis()
                );
                Input::SocketClosed { code: None, reason: String::new() }
            }
            _ = sleep_until(silent_at) => Input::GatewaySilent {
                silent_ms: u64::try_from(last_gateway_rx.elapsed().as_millis()).unwrap_or(u64::MAX),
            },
            _ = platform_check.tick() => {
                match platform.stuck_for() {
                    Some(stuck) if stuck >= PLATFORM_CALL_STUCK && !platform_reported => {
                        platform_reported = true;
                        diag_warn!(
                            "event=platform_call_stuck run={id} ms={}",
                            stuck.as_millis()
                        );
                        // Nothing will play or be heard again in this run: end it now rather than leave it
                        // looking alive until the person notices.
                        Input::Stop { reason: "platform_stuck".into() }
                    }
                    _ => continue,
                }
            }
            frame = capture.recv() => match frame {
                Some(frame) => Input::Capture(frame),
                None => continue,
            },
        };
        if matches!(input, Input::GatewayText(_) | Input::GatewayBinary(_)) {
            let silent = last_gateway_rx.elapsed();
            if silent >= GATEWAY_SILENCE_WARN {
                diag_warn!(
                    "event=gateway_silence run={id} ms={} t_ms={}",
                    silent.as_millis(),
                    clock.elapsed().as_millis()
                );
            }
            last_gateway_rx = Instant::now();
        }
        if last_stats.0.elapsed() >= STATS_EVERY {
            let blocks = CAPTURE_BLOCKS.load(Ordering::Relaxed);
            let bytes = CAPTURE_BYTES.load(Ordering::Relaxed);
            let totals = session.totals();
            diag_info!(
                "event=stats run={id} t_ms={} state={} capture_blocks={} capture_bytes={} capture_dropped_total={} up_frames={} up_discarded_bytes={} down_frames={} down_bytes={} down_dropped={} down_invalid={} seq_gaps={} gateway_idle_ms={}",
                clock.elapsed().as_millis(),
                session.state().as_str(),
                blocks - last_stats.1,
                bytes - last_stats.2,
                CAPTURE_DROPPED.load(Ordering::Relaxed),
                totals.up_frames,
                totals.up_discarded_bytes,
                totals.down_frames,
                totals.down_bytes,
                totals.down_dropped,
                totals.down_invalid,
                totals.seq_gaps,
                last_gateway_rx.elapsed().as_millis()
            );
            last_stats = (Instant::now(), blocks, bytes);
        }
        if let Some(started) =
            started.take_if(|_| matches!(input, Input::SocketOpened | Input::SocketClosed { .. }))
        {
            let _ = started.send(matches!(input, Input::SocketOpened));
        }
        if matches!(input, Input::SocketOpened) {
            attempt_deadline = None;
            // A new connection's silence is measured from when it opened.
            last_gateway_rx = Instant::now();
            ready_deadline = Some(ready_due(attempt_began.take(), tokio::time::Instant::now()));
        }
        let pause_input = matches!(input, Input::UserPause | Input::UserResume);
        pending = session.handle(input, clock.elapsed().as_millis() as u64);
        if session.state() != NativeState::Connecting {
            ready_deadline = None;
        }
        // A ping is out: its clock starts when it is sent, and a message of any kind ends it.
        if session.ping_pending() {
            ping_deadline.get_or_insert_with(|| {
                tokio::time::Instant::now() + Duration::from_millis(PING_TIMEOUT_MS)
            });
        } else {
            ping_deadline = None;
        }
        let user_paused = session.user_paused();
        if user_paused && user_pause_deadline.is_none() {
            user_pause_deadline =
                Some(tokio::time::Instant::now() + Duration::from_millis(USER_PAUSE_HOLD_MS));
        } else if !user_paused {
            user_pause_deadline = None;
        }
        if pause_input || user_paused != platform_user_paused {
            platform_user_paused = user_paused;
            platform.command(PlatformCommand::UserPaused(user_paused));
        }
    }
    if let Some(started) = started.take() {
        let _ = started.send(false);
    }
    // The session has ended and the platform may still be playing its last sound: let it finish. The state
    // event is already out, so the control shows the end meanwhile, and the voice slot is held for this
    // short time like any teardown (a start that comes now waits for it).
    hold_for_the_last_sound(platform_stop.is_some(), stop_platform_after).await;
    // Bounded: a stop that does not come back must not keep the run (and the voice slot) alive.
    let stopped = platform_stop.unwrap_or_else(|| platform.stop());
    let released = await_platform_stop(id, stopped, PLATFORM_STOP_WAIT, &PLATFORM_STUCK).await;
    diag_info!(
        "event=run_session_end run={id} t_ms={} capture_dropped_total={} platform_released={released}",
        clock.elapsed().as_millis(),
        CAPTURE_DROPPED.load(Ordering::Relaxed)
    );
    if let Ok(mut status) = status.lock() {
        status.running = false;
        status.state = NativeState::Stopped.as_str();
    }
    if let Ok(mut active) = ACTIVE.lock() {
        if active.as_ref().is_some_and(|a| a.id == id) {
            *active = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        claim_slot, claim_slot_between, deliver, give_back, lock_status, mark_stopping, try_claim,
        user_stop, valid_session_id, voice_decision_reply, voice_path, voice_ptt, voice_start,
        voice_status, voice_stop,
        Active, Refusal, Status, Stops, STOPPED_TOKENS_MAX, STOPPED_TOKEN_TTL,
    };
    use super::{
        parse_token, VoiceDecisionReplyInput, VoicePttInput, VoiceStartInput, VoiceStopInput,
    };
    use crate::{
        commands::NativeState,
        credentials::{CredentialStore, GatewayCredential, SessionCredentialStore},
        origin::{CanonicalOrigin, GatewayTarget},
    };
    use hundredfold_voice_core::session::Input;
    use std::{
        sync::{
            atomic::{AtomicU64, Ordering},
            Arc, Mutex,
        },
        time::{Duration, Instant},
    };
    use tauri::{
        ipc::{Channel, InvokeResponseBody},
        test::{mock_builder, mock_context, noop_assets, MockRuntime},
        Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    };
    use tokio::sync::mpsc;

    #[test]
    fn start_failures_use_the_contracts_kebab_case_codes() {
        use crate::commands::NativeError;
        for (error, code) in [
            (NativeError::permission_denied(), "permission-denied"),
            (NativeError::not_paired(), "not-paired"),
            (NativeError::unsupported(), "unsupported"),
            (NativeError::voice_busy(), "voice-busy"),
            (NativeError::voice_cancelled(), "voice-cancelled"),
            (NativeError::voice_audio_stuck(), "voice-audio-stuck"),
            (NativeError::invalid_path(), "invalid-path"),
            (NativeError::invalid_request(), "invalid-request"),
            (NativeError::transport(), "transport-failed"),
        ] {
            assert_eq!(error.code, code);
        }
    }

    #[test]
    fn session_ids_are_plain_identifiers_only() {
        assert!(valid_session_id("0b9d7f4e-2a1c-4e0a-9d52-6c1d1e1f2a3b"));
        assert!(valid_session_id("abc_DEF.123"));
        for bad in [
            "",
            ".",
            "..",
            "a/b",
            "a b",
            "a?x=1",
            "a#b",
            "%2e%2e",
            "é",
            &"a".repeat(129),
        ] {
            assert!(!valid_session_id(bad), "{bad:?}");
            assert!(voice_path(bad).is_none(), "{bad:?}");
        }
        assert_eq!(voice_path("s1").as_deref(), Some("/ws/voice/s1"));
    }

    fn app() -> tauri::App<MockRuntime> {
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app");
        app.manage(NativeState::new().expect("native state"));
        app
    }

    fn window(app: &tauri::App<MockRuntime>, label: &str, url: &str) -> WebviewWindow<MockRuntime> {
        WebviewWindowBuilder::new(app, label, WebviewUrl::External(url.parse().unwrap()))
            .build()
            .expect("mock window")
    }

    fn start_input() -> VoiceStartInput {
        VoiceStartInput {
            target: GatewayTarget {
                origin: "http://127.0.0.1:7779".into(),
            },
            session_id: "s1".into(),
            mode: "hands-free".into(),
            token: None,
        }
    }

    fn channel() -> Channel<InvokeResponseBody> {
        Channel::new(|_| Ok(()))
    }

    fn denied<T: std::fmt::Debug>(result: Result<T, crate::commands::NativeError>) -> bool {
        matches!(result, Err(error) if error.code == "denied")
    }

    #[test]
    fn every_voice_command_is_confined_to_the_local_main_window() {
        let app = app();
        let remote_main = window(&app, "main", "https://example.com/");
        let local_other = window(&app, "other", "tauri://localhost/");
        for window in [&remote_main, &local_other] {
            tauri::async_runtime::block_on(async {
                assert!(denied(
                    voice_start(
                        window.clone(),
                        app.state::<NativeState>(),
                        start_input(),
                        channel()
                    )
                    .await
                ));
                assert!(denied(voice_stop(window.clone(), None).await));
                assert!(denied(
                    voice_ptt(window.clone(), VoicePttInput { down: true }).await
                ));
                assert!(denied(
                    voice_decision_reply(window.clone(), tap("dec_000000000001", "yes")).await
                ));
                assert!(denied(voice_status(window.clone()).await));
            });
        }
    }

    fn tap(decision_id: &str, reply: &str) -> VoiceDecisionReplyInput {
        VoiceDecisionReplyInput {
            decision_id: decision_id.into(),
            reply: reply.into(),
        }
    }

    #[test]
    fn a_decision_tap_is_refused_unless_it_is_one_of_three_words_for_a_plain_id() {
        let app = app();
        let main = window(&app, "main", "tauri://localhost/");
        tauri::async_runtime::block_on(async {
            for reply in ["yes", "no", "cancel"] {
                assert!(
                    voice_decision_reply(main.clone(), tap("dec_000000000001", reply))
                        .await
                        .expect("tap")
                        .ok
                );
            }
            for (id, reply) in [
                ("dec_000000000001", "send it now"),
                ("dec_000000000001", "YES"),
                ("dec_000000000001", ""),
                ("", "yes"),
                ("dec 1", "yes"),
                ("dec_1\"}", "yes"),
            ] {
                assert_eq!(
                    voice_decision_reply(main.clone(), tap(id, reply))
                        .await
                        .unwrap_err()
                        .code,
                    "invalid-request"
                );
            }
            let long = "d".repeat(65);
            assert_eq!(
                voice_decision_reply(main.clone(), tap(&long, "yes"))
                    .await
                    .unwrap_err()
                    .code,
                "invalid-request"
            );
        });
    }

    #[test]
    fn the_local_main_window_may_ask_for_status_and_stop() {
        // Its stops and its status are process-wide: not while another test has a run.
        let _one = one_run_at_a_time();
        let app = app();
        let main = window(&app, "main", "tauri://localhost/");
        tauri::async_runtime::block_on(async {
            let status = voice_status(main.clone()).await.expect("status");
            assert!(!status.running);
            assert_eq!(status.state, "idle");
            // Stopping with nothing running is a no-op, not an error.
            assert!(voice_stop(main.clone(), None).await.expect("stop").ok);
            // A stop for a start token, and an empty input, are no-ops here too; a malformed token is refused.
            let token = |token: &str| {
                Some(VoiceStopInput {
                    token: Some(token.into()),
                })
            };
            assert!(
                voice_stop(main.clone(), token("a-1"))
                    .await
                    .expect("stop")
                    .ok
            );
            assert!(
                voice_stop(main.clone(), Some(VoiceStopInput { token: None }))
                    .await
                    .expect("stop")
                    .ok
            );
            for bad in ["", "a b", &"x".repeat(65)] {
                assert_eq!(
                    voice_stop(main.clone(), token(bad)).await.unwrap_err().code,
                    "invalid-request"
                );
            }
            assert!(
                voice_ptt(main, VoicePttInput { down: true })
                    .await
                    .expect("ptt")
                    .ok
            );
        });
    }

    #[test]
    fn start_rejects_bad_input_before_touching_the_platform() {
        let app = app();
        let main = window(&app, "main", "tauri://localhost/");
        let code = |input: VoiceStartInput| {
            tauri::async_runtime::block_on(voice_start(
                main.clone(),
                app.state::<NativeState>(),
                input,
                channel(),
            ))
            .map(|_| "ok")
            .map_err(|error| error.code)
            .unwrap_err()
        };
        assert_eq!(
            code(VoiceStartInput {
                mode: "shout".into(),
                ..start_input()
            }),
            "invalid-request"
        );
        assert_eq!(
            code(VoiceStartInput {
                session_id: "../x".into(),
                ..start_input()
            }),
            "invalid-path"
        );
        assert_eq!(
            code(VoiceStartInput {
                target: GatewayTarget {
                    origin: "http://example.com".into()
                },
                ..start_input()
            }),
            "insecure-origin"
        );
    }

    fn status(running: bool, stopping: bool) -> Arc<Mutex<Status>> {
        Arc::new(Mutex::new(Status {
            running,
            stopping,
            state: if running { "running" } else { "stopped" },
        }))
    }

    fn run(id: u64, status: Arc<Mutex<Status>>) -> (Active, mpsc::UnboundedReceiver<Input>) {
        let (control, inbox) = mpsc::unbounded_channel();
        let (capture, _) = mpsc::channel(1);
        (
            Active {
                id,
                token: None,
                control,
                capture,
                status,
            },
            inbox,
        )
    }

    fn slot_with(active: Active) -> Mutex<Option<Active>> {
        Mutex::new(Some(active))
    }

    fn stops() -> Stops {
        Stops::new()
    }

    /// A run (or start) carrying the start token `token`.
    fn token_run(
        id: u64,
        token: &str,
        status: Arc<Mutex<Status>>,
    ) -> (Active, mpsc::UnboundedReceiver<Input>) {
        let (mut active, inbox) = run(id, status);
        active.token = Some(token.to_owned());
        (active, inbox)
    }

    fn held_by(slot: &Mutex<Option<Active>>) -> Option<u64> {
        slot.lock().unwrap().as_ref().map(|a| a.id)
    }

    #[test]
    fn a_live_run_refuses_a_start_as_busy() {
        let slot = slot_with(run(1, status(true, false)).0);
        let refused = try_claim(&slot, run(2, status(true, false)).0)
            .err()
            .map(|e| e.0);
        assert_eq!(refused, Some(Refusal::Busy { active_run: 1 }));
        assert_eq!(held_by(&slot), Some(1));
    }

    #[test]
    fn a_run_that_is_ending_is_reported_as_ending_not_busy() {
        let slot = slot_with(run(1, status(true, true)).0);
        let refused = try_claim(&slot, run(2, status(true, false)).0)
            .err()
            .map(|e| e.0);
        assert_eq!(refused, Some(Refusal::Ending { active_run: 1 }));
    }

    #[test]
    fn a_finished_run_does_not_hold_the_slot() {
        let slot = slot_with(run(1, status(false, true)).0);
        assert!(try_claim(&slot, run(2, status(true, false)).0).is_ok());
        assert_eq!(held_by(&slot), Some(2));
        let empty = Mutex::new(None);
        assert!(try_claim(&empty, run(3, status(true, false)).0).is_ok());
    }

    #[test]
    fn a_stop_marks_the_run_as_ending_before_the_session_has_seen_it() {
        let live = status(true, false);
        let (active, mut inbox) = run(1, live.clone());
        let slot = slot_with(active);
        deliver(&slot, Input::Ptt { down: true });
        assert!(!live.lock().unwrap().stopping);
        deliver(
            &slot,
            Input::Stop {
                reason: "user".into(),
            },
        );
        assert!(live.lock().unwrap().stopping);
        assert!(matches!(inbox.try_recv(), Ok(Input::Ptt { .. })));
        assert!(matches!(inbox.try_recv(), Ok(Input::Stop { .. })));
    }

    #[test]
    fn a_stop_for_a_finished_run_marks_nothing() {
        let done = status(false, false);
        let slot = slot_with(run(1, done.clone()).0);
        deliver(
            &slot,
            Input::Stop {
                reason: "user".into(),
            },
        );
        assert!(!done.lock().unwrap().stopping);
    }

    #[test]
    fn a_start_waits_for_the_run_that_is_still_ending() {
        let ending = status(true, true);
        let slot = slot_with(run(1, ending.clone()).0);
        let release = ending.clone();
        let started = Instant::now();
        let outcome = tauri::async_runtime::block_on(async {
            // The teardown finishes a little later, as the audio session is released.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                release.lock().unwrap().running = false;
            });
            claim_slot(
                &slot,
                &stops(),
                0,
                run(2, status(true, false)).0,
                Duration::from_secs(5),
                "s1",
            )
            .await
        });
        assert!(outcome.is_ok(), "{:?}", outcome.err().map(|e| e.code));
        assert!(started.elapsed() >= Duration::from_millis(100));
        assert_eq!(held_by(&slot), Some(2));
    }

    #[test]
    fn a_start_into_another_chat_waits_the_same_way() {
        // The slot is one per app, not per chat: the chat a start is for changes nothing.
        let ending = status(true, true);
        let slot = slot_with(run(1, ending.clone()).0);
        let release = ending.clone();
        let outcome = tauri::async_runtime::block_on(async {
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                release.lock().unwrap().running = false;
            });
            claim_slot(
                &slot,
                &stops(),
                0,
                run(2, status(true, false)).0,
                Duration::from_secs(5),
                "another-chat",
            )
            .await
        });
        assert!(outcome.is_ok());
    }

    #[test]
    fn a_start_gives_up_with_voice_busy_when_the_teardown_never_ends() {
        let slot = slot_with(run(1, status(true, true)).0);
        let started = Instant::now();
        let outcome = tauri::async_runtime::block_on(claim_slot(
            &slot,
            &stops(),
            0,
            run(2, status(true, false)).0,
            Duration::from_millis(120),
            "s1",
        ));
        assert_eq!(outcome.unwrap_err().code, "voice-busy");
        assert!(started.elapsed() >= Duration::from_millis(100));
        assert_eq!(held_by(&slot), Some(1));
    }

    #[test]
    fn a_live_run_is_refused_at_once_without_waiting() {
        let slot = slot_with(run(1, status(true, false)).0);
        let started = Instant::now();
        let outcome = tauri::async_runtime::block_on(claim_slot(
            &slot,
            &stops(),
            0,
            run(2, status(true, false)).0,
            Duration::from_secs(30),
            "s1",
        ));
        assert_eq!(outcome.unwrap_err().code, "voice-busy");
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_stop_while_a_start_waits_cancels_the_start_instead_of_leaving_it_running() {
        // The old run is ending and a start is waiting for it. The person taps stop: that stop is aimed
        // at the run being started, which is not in the slot, so it must not be lost. The start gives
        // up rather than claim the slot once the old run has ended.
        let ending = status(true, true);
        let slot = slot_with(run(1, ending.clone()).0);
        let stops = stops();
        let began = stops.began();
        let outcome = std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(100));
                user_stop(&slot, &stops, None);
                std::thread::sleep(Duration::from_millis(200));
                ending.lock().unwrap().running = false;
            });
            tauri::async_runtime::block_on(claim_slot(
                &slot,
                &stops,
                began,
                run(2, status(true, false)).0,
                Duration::from_secs(3),
                "s1",
            ))
        });
        assert_eq!(outcome.unwrap_err().code, "voice-cancelled");
        assert_eq!(held_by(&slot), Some(1));
    }

    #[test]
    fn a_stop_that_came_before_the_start_began_waiting_does_not_cancel_it() {
        let ending = status(true, false);
        let slot = slot_with(run(1, ending.clone()).0);
        let stops = stops();
        user_stop(&slot, &stops, None);
        let began = stops.began();
        let release = ending.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            release.lock().unwrap().running = false;
        });
        let outcome = tauri::async_runtime::block_on(claim_slot(
            &slot,
            &stops,
            began,
            run(2, status(true, false)).0,
            Duration::from_secs(3),
            "s1",
        ));
        assert!(outcome.is_ok());
        assert_eq!(held_by(&slot), Some(2));
    }

    #[test]
    fn a_stop_from_the_platform_does_not_cancel_a_waiting_start() {
        // Notification, lock screen and audio focus stops end the run in the slot; they say nothing
        // about the start that is waiting for it, and the old run's own teardown may send one.
        let ending = status(true, true);
        let slot = slot_with(run(1, ending.clone()).0);
        let stops = stops();
        let began = stops.began();
        let outcome = std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(60));
                deliver(
                    &slot,
                    Input::Stop {
                        reason: "focus_lost".into(),
                    },
                );
                std::thread::sleep(Duration::from_millis(60));
                ending.lock().unwrap().running = false;
            });
            tauri::async_runtime::block_on(claim_slot(
                &slot,
                &stops,
                began,
                run(2, status(true, false)).0,
                Duration::from_secs(3),
                "s1",
            ))
        });
        assert!(outcome.is_ok());
        assert_eq!(held_by(&slot), Some(2));
    }

    #[test]
    fn a_stop_between_the_check_and_the_claim_gives_the_slot_back() {
        // The slot is free, so the claim succeeds at once; the stop lands after the cancel check and
        // before the claim, when it could not reach the run being started. The start must not keep it.
        let slot: Mutex<Option<Active>> = Mutex::new(None);
        let stops = stops();
        let began = stops.began();
        let outcome = tauri::async_runtime::block_on(claim_slot_between(
            &slot,
            &stops,
            began,
            run(2, status(true, false)).0,
            Duration::from_secs(1),
            "s1",
            || {
                stops.record(None);
            },
        ));
        assert_eq!(outcome.unwrap_err().code, "voice-cancelled");
        assert_eq!(held_by(&slot), None);
    }

    #[test]
    fn a_run_given_back_before_it_ran_is_ended_for_a_waiting_stop() {
        // A stop waits on the run's status; nothing else will clear it for a run that never reached
        // run_session, so giving the slot back must.
        let ours = status(true, false);
        let slot = slot_with(run(2, ours.clone()).0);
        mark_stopping(&ours);
        give_back(&slot, 2);
        assert_eq!(held_by(&slot), None);
        let ended = lock_status(&ours);
        assert!(!ended.running && !ended.stopping);
        assert_eq!(ended.state, "stopped");
    }

    #[test]
    fn giving_back_leaves_a_later_run_alone() {
        let later = status(true, false);
        let slot = slot_with(run(3, later.clone()).0);
        give_back(&slot, 2);
        assert_eq!(held_by(&slot), Some(3));
        assert!(lock_status(&later).running);
    }

    #[test]
    fn a_token_stop_cancels_its_own_start_while_it_waits_for_the_teardown() {
        // The run before is ending (it has its own token); a start for token "a" waits for it and the
        // stop for "a" comes: the start gives up, and the ending run is left as it was.
        let ending = status(true, true);
        let (old, mut old_inbox) = token_run(1, "old", ending.clone());
        let slot = slot_with(old);
        let stops = stops();
        let began = stops.began();
        let outcome = std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(100));
                // The ending run is not "a": nothing is delivered to it, so there is nothing to wait on.
                assert!(user_stop(&slot, &stops, Some("a")).is_none());
                std::thread::sleep(Duration::from_millis(200));
                ending.lock().unwrap().running = false;
            });
            tauri::async_runtime::block_on(claim_slot(
                &slot,
                &stops,
                began,
                token_run(2, "a", status(true, false)).0,
                Duration::from_secs(3),
                "s1",
            ))
        });
        assert_eq!(outcome.unwrap_err().code, "voice-cancelled");
        assert_eq!(held_by(&slot), Some(1));
        assert!(old_inbox.try_recv().is_err());
    }

    #[test]
    fn a_token_stop_for_another_controller_does_not_cancel_a_waiting_start() {
        // Controller A repeats its stop (its start was answered after its stop) while controller B's
        // start waits for the teardown. A's stop carries A's token, so B's start is untouched.
        let ending = status(true, true);
        let slot = slot_with(token_run(1, "old", ending.clone()).0);
        let stops = stops();
        let began = stops.began();
        let outcome = std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(60));
                user_stop(&slot, &stops, Some("a"));
                std::thread::sleep(Duration::from_millis(60));
                ending.lock().unwrap().running = false;
            });
            tauri::async_runtime::block_on(claim_slot(
                &slot,
                &stops,
                began,
                token_run(2, "b", status(true, false)).0,
                Duration::from_secs(3),
                "s2",
            ))
        });
        assert!(outcome.is_ok(), "{:?}", outcome.err().map(|e| e.code));
        assert_eq!(held_by(&slot), Some(2));
    }

    #[test]
    fn a_token_stop_stops_only_the_run_that_carries_it() {
        let live = status(true, false);
        let (active, mut inbox) = token_run(1, "a", live.clone());
        let slot = slot_with(active);
        let stops = stops();
        // Another controller's stop: the run goes on.
        assert!(user_stop(&slot, &stops, Some("b")).is_none());
        assert!(!lock_status(&live).stopping);
        assert!(inbox.try_recv().is_err());
        // Its own stop ends it, and hands back the status to wait on.
        let stopped = user_stop(&slot, &stops, Some("a")).expect("the run carries the token");
        assert!(Arc::ptr_eq(&stopped, &live));
        assert!(lock_status(&live).stopping);
        assert!(matches!(inbox.try_recv(), Ok(Input::Stop { .. })));
    }

    #[test]
    fn a_token_stop_after_the_start_claimed_the_slot_stops_that_run() {
        // The repeat stop of `native_stop_after_start`: the start has been answered, so its run is in the slot.
        let stops = stops();
        let began = stops.began();
        let slot: Mutex<Option<Active>> = Mutex::new(None);
        let live = status(true, false);
        let outcome = tauri::async_runtime::block_on(claim_slot(
            &slot,
            &stops,
            began,
            token_run(2, "a", live.clone()).0,
            Duration::from_secs(1),
            "s1",
        ));
        assert!(outcome.is_ok());
        assert!(user_stop(&slot, &stops, Some("a")).is_some());
        assert!(lock_status(&live).stopping);
    }

    #[test]
    fn a_token_stop_that_arrives_before_its_start_began_still_cancels_it() {
        // IPC reorder: the stop reaches Rust first, so there is no run to stop and no epoch to compare.
        let slot: Mutex<Option<Active>> = Mutex::new(None);
        let stops = stops();
        assert!(user_stop(&slot, &stops, Some("a")).is_none());
        let began = stops.began();
        let outcome = tauri::async_runtime::block_on(claim_slot(
            &slot,
            &stops,
            began,
            token_run(2, "a", status(true, false)).0,
            Duration::from_secs(1),
            "s1",
        ));
        assert_eq!(outcome.unwrap_err().code, "voice-cancelled");
        assert_eq!(held_by(&slot), None);
        // A start for another token is not affected by it.
        let other = tauri::async_runtime::block_on(claim_slot(
            &slot,
            &stops,
            began,
            token_run(3, "b", status(true, false)).0,
            Duration::from_secs(1),
            "s2",
        ));
        assert!(other.is_ok());
        assert_eq!(held_by(&slot), Some(3));
    }

    #[test]
    fn a_token_stop_between_the_check_and_the_claim_gives_the_slot_back() {
        let slot: Mutex<Option<Active>> = Mutex::new(None);
        let stops = stops();
        let began = stops.began();
        let outcome = tauri::async_runtime::block_on(claim_slot_between(
            &slot,
            &stops,
            began,
            token_run(2, "a", status(true, false)).0,
            Duration::from_secs(1),
            "s1",
            || stops.record(Some("a")),
        ));
        assert_eq!(outcome.unwrap_err().code, "voice-cancelled");
        assert_eq!(held_by(&slot), None);
    }

    #[test]
    fn a_stop_without_a_token_keeps_stopping_whatever_runs_and_cancelling_every_start() {
        // A web build that predates tokens: `voice_stop` stops the run in the slot, token or not, and
        // cancels every start that began before it (a start that carries a token included).
        let live = status(true, false);
        let (active, mut inbox) = token_run(1, "a", live.clone());
        let slot = slot_with(active);
        let stops = stops();
        let began = stops.began();
        assert!(user_stop(&slot, &stops, None).is_some());
        assert!(lock_status(&live).stopping);
        assert!(matches!(inbox.try_recv(), Ok(Input::Stop { .. })));
        let cancelled = tauri::async_runtime::block_on(claim_slot(
            &Mutex::new(None),
            &stops,
            began,
            token_run(2, "b", status(true, false)).0,
            Duration::from_secs(1),
            "s2",
        ));
        assert_eq!(cancelled.unwrap_err().code, "voice-cancelled");
        // And a stop without a token leaves a start that began after it alone, as before.
        let after = stops.began();
        let ok = tauri::async_runtime::block_on(claim_slot(
            &Mutex::new(None),
            &stops,
            after,
            run(3, status(true, false)).0,
            Duration::from_secs(1),
            "s3",
        ));
        assert!(ok.is_ok());
    }

    #[test]
    fn a_token_stop_does_not_move_the_epoch() {
        let stops = stops();
        let began = stops.began();
        stops.record(Some("a"));
        assert_eq!(stops.began(), began);
        assert!(!stops.cancelled(began, None));
        assert!(!stops.cancelled(began, Some("b")));
        assert!(stops.cancelled(began, Some("a")));
    }

    #[test]
    fn stopped_tokens_are_remembered_briefly_and_boundedly() {
        let stops = stops();
        let t0 = Instant::now();
        stops.record_at(Some("a"), t0);
        stops.record_at(Some("a"), t0);
        assert_eq!(stops.tokens.lock().unwrap().len(), 1);
        assert!(stops.cancelled_at(
            0,
            Some("a"),
            t0 + STOPPED_TOKEN_TTL - Duration::from_secs(1)
        ));
        assert!(!stops.cancelled_at(0, Some("a"), t0 + STOPPED_TOKEN_TTL));
        // The oldest go first once the limit is passed.
        for n in 0..=STOPPED_TOKENS_MAX {
            stops.record_at(Some(&format!("t{n}")), t0);
        }
        assert_eq!(stops.tokens.lock().unwrap().len(), STOPPED_TOKENS_MAX);
        assert!(!stops.cancelled_at(0, Some("t0"), t0));
        assert!(stops.cancelled_at(0, Some(&format!("t{STOPPED_TOKENS_MAX}")), t0));
    }

    #[test]
    fn a_start_token_is_a_short_safe_identifier() {
        assert_eq!(parse_token(None).unwrap(), None);
        assert_eq!(
            parse_token(Some("3f2a-9c_D".into())).unwrap().as_deref(),
            Some("3f2a-9c_D")
        );
        for bad in ["", "a b", "a\nb", "é", &"x".repeat(65)] {
            assert_eq!(
                parse_token(Some(bad.into())).unwrap_err().code,
                "invalid-request"
            );
        }
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    /// Platform audio that records what it is asked, and whose first command (or whose stop) can be held
    /// until released, like an audio API waiting on itself.
    struct HeldPlatform {
        calls: Mutex<Vec<String>>,
        hold_command: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        hold_stop: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    }

    impl HeldPlatform {
        fn build(command: bool, stop: bool) -> (Arc<Self>, std::sync::mpsc::Sender<()>) {
            let (release, held) = std::sync::mpsc::channel();
            let held = Some(held);
            let (hold_command, hold_stop) = match (command, stop) {
                (true, _) => (held, None),
                (_, true) => (None, held),
                _ => (None, None),
            };
            (
                Arc::new(Self {
                    calls: Mutex::new(Vec::new()),
                    hold_command: Mutex::new(hold_command),
                    hold_stop: Mutex::new(hold_stop),
                }),
                release,
            )
        }
        /// The first command blocks until released.
        fn new() -> (Arc<Self>, std::sync::mpsc::Sender<()>) {
            Self::build(true, false)
        }
        /// The stop blocks until released.
        fn holding_stop() -> (Arc<Self>, std::sync::mpsc::Sender<()>) {
            Self::build(false, true)
        }
        fn free() -> Arc<Self> {
            Self::build(false, false).0
        }
        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    fn wait_on(hold: &Mutex<Option<std::sync::mpsc::Receiver<()>>>) {
        let held = hold.lock().unwrap().take();
        if let Some(held) = held {
            let _ = held.recv();
        }
    }

    impl super::AudioPlatform for HeldPlatform {
        fn request_permissions(&self) -> Result<(), crate::commands::NativeError> {
            Ok(())
        }
        fn start(
            &self,
            _: hundredfold_voice_core::protocol::Mode,
        ) -> Result<(), crate::commands::NativeError> {
            Ok(())
        }
        fn command(&self, command: super::PlatformCommand) {
            wait_on(&self.hold_command);
            self.calls.lock().unwrap().push(format!("{command:?}"));
        }
        fn stop(&self) {
            wait_on(&self.hold_stop);
            self.calls.lock().unwrap().push("stop".into());
        }
    }

    /// Platform audio whose permission request fails the given way. Its audio must never be started.
    struct NoPermission(fn() -> Result<(), crate::commands::NativeError>);

    impl super::AudioPlatform for NoPermission {
        fn request_permissions(&self) -> Result<(), crate::commands::NativeError> {
            (self.0)()
        }
        fn start(
            &self,
            _: hundredfold_voice_core::protocol::Mode,
        ) -> Result<(), crate::commands::NativeError> {
            panic!("the audio was started without permission")
        }
        fn command(&self, _: super::PlatformCommand) {}
        fn stop(&self) {}
    }

    /// The code a paired `voice_start` answers when the permission request ends in `answer`.
    fn start_code_when_permission(
        answer: fn() -> Result<(), crate::commands::NativeError>,
    ) -> &'static str {
        let mut state = NativeState::new().expect("native state");
        let credentials = SessionCredentialStore::default();
        let origin = CanonicalOrigin::parse(&start_input().target.origin).expect("origin");
        credentials
            .put(
                &origin,
                &GatewayCredential {
                    cookie_header: "device=test".into(),
                    device_id: "test-device".into(),
                },
            )
            .expect("paired");
        state.credentials = Arc::new(credentials);
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app");
        app.manage(state);
        let main = window(&app, "main", "tauri://localhost/");
        tauri::async_runtime::block_on(super::start_on(
            move || Some(Arc::new(NoPermission(answer)) as Arc<dyn super::AudioPlatform>),
            main,
            app.state::<NativeState>(),
            start_input(),
            channel(),
        ))
        .expect_err("a start without permission fails")
        .code
    }

    #[test]
    fn a_start_answers_the_permission_requests_own_error() {
        use crate::commands::NativeError;
        let _one = one_run_at_a_time();
        let failed = start_code_when_permission(|| Err(NativeError::transport()));
        assert_eq!(failed, "transport-failed");
        let panicked = start_code_when_permission(|| panic!("the permission call panicked"));
        assert_eq!(panicked, "transport-failed");
        let gone = start_code_when_permission(|| Err(NativeError::unsupported()));
        assert_eq!(gone, "unsupported");
        // Each failed start gave the slot back, or the next would have answered `voice-busy`.
        let refused = start_code_when_permission(|| Err(NativeError::permission_denied()));
        assert_eq!(refused, "permission-denied");
    }

    #[test]
    fn only_a_refusal_is_reported_as_one() {
        let code = |granted| super::permission_answer(granted).map_err(|error| error.code);
        assert_eq!(code(Some(true)), Ok(()));
        assert_eq!(code(Some(false)), Err("permission-denied"));
        assert_eq!(code(None), Err("transport-failed"));
    }

    #[test]
    fn a_prompt_closed_with_no_answer_ends_the_wait_without_reporting_a_refusal() {
        use std::time::{Duration, Instant};
        let prompt = Arc::new(super::PermissionPrompt::new());
        let ask = |granted| {
            let answering = prompt.clone();
            prompt
                .ask(Duration::from_secs(60), move || {
                    std::thread::spawn(move || answering.answer(granted));
                    Ok(())
                })
                .map_err(|error| error.code)
        };
        let began = Instant::now();
        assert_eq!(ask(None), Err("transport-failed"));
        assert!(
            began.elapsed() < Duration::from_secs(30),
            "the answer ended the wait"
        );
        // The same prompt is asked again by the next start, with nothing left over from the last.
        assert_eq!(ask(Some(true)), Ok(()));
        assert_eq!(ask(Some(false)), Err("permission-denied"));
    }

    #[test]
    fn a_prompt_left_open_is_not_reported_as_a_refusal() {
        let prompt = super::PermissionPrompt::new();
        let code = prompt
            .ask(std::time::Duration::from_millis(10), || Ok(()))
            .map_err(|error| error.code);
        assert_eq!(code, Err("transport-failed"));
    }

    /// Tests that drive a whole run touch the process-wide stuck-platform flag: one at a time.
    static RUNS: Mutex<()> = Mutex::new(());

    fn one_run_at_a_time() -> std::sync::MutexGuard<'static, ()> {
        RUNS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[test]
    fn platform_calls_keep_their_order_and_the_stop_comes_last() {
        let platform = HeldPlatform::free();
        let thread = super::PlatformThread::spawn(1, platform.clone());
        thread.command(super::PlatformCommand::Flush);
        thread.command(super::PlatformCommand::Pause);
        let stopped = thread.stop();
        tauri::async_runtime::block_on(async { stopped.await.unwrap() });
        assert_eq!(platform.calls(), vec!["Flush", "Pause", "stop"]);
    }

    #[test]
    fn a_stuck_platform_call_holds_up_neither_the_caller_nor_the_end_of_the_run() {
        static STUCK: AtomicU64 = AtomicU64::new(0);
        let (platform, release) = HeldPlatform::new();
        let thread = super::PlatformThread::spawn(7, platform.clone());
        let asked = Instant::now();
        thread.command(super::PlatformCommand::Cue(None));
        thread.command(super::PlatformCommand::Flush);
        assert!(
            asked.elapsed() < Duration::from_millis(100),
            "commands do not wait on the platform"
        );
        let stopped = thread.stop();
        let released = tauri::async_runtime::block_on(super::await_platform_stop(
            7,
            stopped,
            Duration::from_millis(50),
            &STUCK,
        ));
        assert!(!released);
        assert_eq!(STUCK.load(Ordering::SeqCst), 7);
        assert_eq!(
            super::refuse_if_platform_stuck(&STUCK, "s")
                .unwrap_err()
                .code,
            "voice-audio-stuck"
        );
        // The stuck call returns at last: the stop it was holding up runs, and starts are allowed again.
        release.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while STUCK.load(Ordering::SeqCst) != 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(STUCK.load(Ordering::SeqCst), 0);
        assert!(super::refuse_if_platform_stuck(&STUCK, "s").is_ok());
        assert_eq!(platform.calls(), vec!["Cue(None)", "Flush", "stop"]);
    }

    #[test]
    fn a_platform_stop_that_returns_in_time_marks_nothing_stuck() {
        static STUCK: AtomicU64 = AtomicU64::new(0);
        let thread = super::PlatformThread::spawn(9, HeldPlatform::free());
        let released = tauri::async_runtime::block_on(super::await_platform_stop(
            9,
            thread.stop(),
            Duration::from_secs(2),
            &STUCK,
        ));
        assert!(released);
        assert_eq!(STUCK.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_run_that_never_asked_for_a_stop_still_releases_the_platform() {
        let platform = HeldPlatform::free();
        drop(super::PlatformThread::spawn(11, platform.clone()));
        let deadline = Instant::now() + Duration::from_secs(2);
        while platform.calls().is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(platform.calls(), vec!["stop"]);
    }

    const READY_KEEPALIVE_1S: &str = r#"{"type":"ready","protocol":1,"input":{"encoding":"pcm16","sampleRate":16000},"output":{"encoding":"pcm16","sampleRate":24000},"keepaliveMs":1000}"#;

    /// What the test gateway does with a new connection.
    #[derive(Clone, Copy)]
    enum Gateway {
        /// Opens it and answers `ready` at once.
        Answers,
        /// Says nothing at all.
        Silent,
        /// The pairing is gone: the connection cannot even be opened.
        Unpaired,
    }

    /// A run driven through its channels, with a fake gateway behind `reopen`.
    struct Run {
        control: mpsc::UnboundedSender<Input>,
        socket: mpsc::UnboundedSender<(u64, Input)>,
        /// Every frame written, with the connection it went to.
        written: Arc<Mutex<Vec<(u64, String)>>>,
        /// The connections `reopen` was asked for.
        opened: Arc<Mutex<Vec<u64>>>,
        status: Arc<Mutex<Status>>,
        platform: Arc<HeldPlatform>,
        /// What the run told the web, as JSON.
        web: Arc<Mutex<Vec<String>>>,
        _capture: mpsc::Sender<Vec<u8>>,
    }

    impl Run {
        fn written_to(&self, connection: u64) -> Vec<String> {
            self.written
                .lock()
                .unwrap()
                .iter()
                .filter(|(to, _)| *to == connection)
                .map(|(_, text)| text.clone())
                .collect()
        }
        fn opened(&self) -> Vec<u64> {
            self.opened.lock().unwrap().clone()
        }
        fn running(&self) -> bool {
            lock_status(&self.status).running
        }
    }

    fn connection_sink(
        connection: u64,
        written: Arc<Mutex<Vec<(u64, String)>>>,
    ) -> mpsc::UnboundedSender<crate::stream::OutgoingFrame> {
        use crate::stream::OutgoingFrame;
        let (sender, mut frames) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(async move {
            while let Some(frame) = frames.recv().await {
                let text = match frame {
                    OutgoingFrame::Text(text) => text,
                    OutgoingFrame::Binary(_) => "<binary>".into(),
                    OutgoingFrame::Close => "<close>".into(),
                    OutgoingFrame::Abandon => "<abandon>".into(),
                };
                written.lock().unwrap().push((connection, text));
            }
        });
        sender
    }

    /// Starts a run whose first connection opens and gets `ready` (keepalive every second).
    fn start_run(gateway: Gateway) -> Run {
        start_run_on(gateway, HeldPlatform::free())
    }

    fn start_run_on(gateway: Gateway, platform: Arc<HeldPlatform>) -> Run {
        let (control, control_rx) = mpsc::unbounded_channel();
        let (socket, socket_rx) = mpsc::unbounded_channel();
        let (capture, capture_rx) = mpsc::channel(8);
        let written = Arc::new(Mutex::new(Vec::new()));
        let opened = Arc::new(Mutex::new(Vec::new()));
        let status = Arc::new(Mutex::new(Status {
            running: true,
            stopping: false,
            state: "connecting",
        }));
        let reopen: super::Reopen = {
            let (written, opened, socket) = (written.clone(), opened.clone(), socket.clone());
            Box::new(move |connection| {
                opened.lock().unwrap().push(connection);
                if let Gateway::Unpaired = gateway {
                    return Err(crate::commands::NativeError::not_paired());
                }
                let sender = connection_sink(connection, written.clone());
                if let Gateway::Answers = gateway {
                    let _ = socket.send((connection, Input::SocketOpened));
                    let _ =
                        socket.send((connection, Input::GatewayText(READY_KEEPALIVE_1S.into())));
                }
                Ok(sender)
            })
        };
        let (started, _) = tokio::sync::oneshot::channel();
        let web = Arc::new(Mutex::new(Vec::new()));
        let told = web.clone();
        let web_channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                told.lock().unwrap().push(json);
            }
            Ok(())
        });
        tauri::async_runtime::spawn(super::run_session(
            1_000,
            hundredfold_voice_core::protocol::Mode::HandsFree,
            platform.clone(),
            connection_sink(0, written.clone()),
            reopen,
            control_rx,
            socket_rx,
            capture_rx,
            web_channel,
            status.clone(),
            started,
        ));
        socket.send((0, Input::SocketOpened)).unwrap();
        socket
            .send((0, Input::GatewayText(READY_KEEPALIVE_1S.into())))
            .unwrap();
        let run = Run {
            control,
            socket,
            written,
            opened,
            status,
            platform,
            web,
            _capture: capture,
        };
        wait_until("the first connection to be ready", || {
            lock_status(&run.status).state == "running"
        });
        // Frames are recorded by a task of their own: the hello may land after the state does.
        wait_until("the hello to be sent", || !run.written_to(0).is_empty());
        run
    }

    fn wait_until(what: &str, done: impl Fn() -> bool) {
        wait_up_to(Duration::from_secs(6), what, done)
    }

    fn wait_up_to(limit: Duration, what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + limit;
        while !done() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    const HELLO: &str = r#"{"type":"hello","protocol":1,"mode":"hands-free","client":"native"}"#;

    #[test]
    fn a_dropped_connection_is_reopened_and_resumed_and_the_dead_ones_late_close_is_ignored() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Answers);
        assert_eq!(run.written_to(0), vec![HELLO]);
        run.socket
            .send((
                0,
                Input::SocketClosed {
                    code: None,
                    reason: String::new(),
                },
            ))
            .unwrap();
        wait_until("the second connection to resume", || {
            run.written_to(1)
                .iter()
                .any(|frame| frame.starts_with(r#"{"type":"resume""#))
        });
        assert_eq!(run.opened(), vec![1]);
        assert_eq!(run.written_to(1)[0], HELLO);
        assert!(run.running());
        // The dead connection's socket task reports its end late: it must not cost the new one.
        run.socket
            .send((
                0,
                Input::SocketClosed {
                    code: None,
                    reason: String::new(),
                },
            ))
            .unwrap();
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(run.opened(), vec![1]);
        assert_eq!(lock_status(&run.status).state, "running");
        // And a stop still ends the run, on the new connection.
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
        wait_until("the run to end", || !run.running());
        // Frames are recorded by a task of their own: wait for them rather than read them at once.
        wait_until("the bye and close on the new connection", || {
            let last = run.written_to(1);
            last.contains(&r#"{"type":"bye"}"#.to_owned()) && last.contains(&"<close>".to_owned())
        });
        assert_eq!(
            run.platform.calls().last().map(String::as_str),
            Some("stop")
        );
    }

    #[test]
    fn a_connection_that_goes_silent_is_taken_for_dead_and_reopened() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Answers);
        // Keepalives every second: three missed and the connection is given up on, without any close.
        wait_until("a silent connection to be reopened", || {
            run.opened() == vec![1]
        });
        // Let go as a lost connection, not closed as a goodbye that would end the conversation on the gateway.
        wait_until("the old connection to be let go", || {
            run.written_to(0).contains(&"<abandon>".to_owned())
        });
        assert!(!run.written_to(0).contains(&"<close>".to_owned()));
        wait_until("the new connection to resume", || {
            run.written_to(1)
                .iter()
                .any(|frame| frame.starts_with(r#"{"type":"resume""#))
        });
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
        wait_until("the run to end", || !run.running());
    }

    #[test]
    fn a_reconnection_whose_socket_never_opens_gives_up_on_it_and_tries_again() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Silent);
        run.socket
            .send((
                0,
                Input::SocketClosed {
                    code: Some(1006),
                    reason: String::new(),
                },
            ))
            .unwrap();
        wait_until("a first reconnection attempt", || run.opened() == vec![1]);
        // That socket never opens and never fails (an unreachable gateway): the attempt's own connect timeout
        // ends it, it is let go, and the next attempt follows.
        wait_up_to(
            super::CONNECT_TIMEOUT + Duration::from_secs(5),
            "a second attempt",
            || run.opened() == vec![1, 2],
        );
        wait_until("the attempt to be let go", || {
            run.written_to(1).contains(&"<abandon>".to_owned())
        });
        assert!(run.running());
        assert_eq!(lock_status(&run.status).state, "connecting");
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
        wait_until("the run to end", || !run.running());
    }

    const READY_PING: &str = r#"{"type":"ready","protocol":1,"input":{"encoding":"pcm16","sampleRate":16000},"output":{"encoding":"pcm16","sampleRate":24000},"keepaliveMs":10000,"ping":true}"#;

    /// How many times the platform was asked to start a cue (the start cue counts: it sounds at the first
    /// `ready`). A test notes the count once the run is up and compares.
    fn cues_started(run: &Run) -> usize {
        run.platform
            .calls()
            .iter()
            .filter(|call| call.starts_with("Cue(Some"))
            .count()
    }

    /// The start cue has been handed to the platform; returns the count then.
    fn after_the_start_cue(run: &Run) -> usize {
        wait_until("the start cue", || cues_started(run) >= 1);
        cues_started(run)
    }

    #[test]
    fn a_reconnection_attempts_ready_is_due_ten_seconds_after_the_dial() {
        let now = tokio::time::Instant::now();
        let ten = Duration::from_millis(super::READY_TIMEOUT_MS);
        // The socket took four seconds to open: six seconds are left, not ten.
        assert_eq!(
            super::ready_due(Some(now - Duration::from_secs(4)), now),
            now + ten - Duration::from_secs(4)
        );
        // The first connection counts from when its socket opened.
        assert_eq!(super::ready_due(None, now), now + ten);
    }

    #[test]
    fn the_last_sound_is_held_before_the_platform_stops_unless_a_stop_was_asked_for() {
        let held = |asked: bool, hold: Option<Duration>| {
            let began = Instant::now();
            tauri::async_runtime::block_on(super::hold_for_the_last_sound(asked, hold));
            began.elapsed()
        };
        let hold = Some(Duration::from_millis(300));
        assert!(held(false, hold) >= Duration::from_millis(300));
        assert!(held(true, hold) < Duration::from_millis(100));
        assert!(held(false, None) < Duration::from_millis(100));
    }

    /// The attempt's `ready` is due ten seconds after the dial, not ten seconds after its socket opened
    /// (which here takes three).
    #[test]
    fn a_slow_to_open_attempts_ready_is_counted_from_the_dial() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Silent);
        run.socket
            .send((
                0,
                Input::SocketClosed {
                    code: Some(1006),
                    reason: String::new(),
                },
            ))
            .unwrap();
        wait_until("a reconnection attempt", || run.opened() == vec![1]);
        let dialled = Instant::now();
        std::thread::sleep(Duration::from_secs(3));
        run.socket.send((1, Input::SocketOpened)).unwrap();
        wait_up_to(Duration::from_secs(14), "the attempt to be let go", || {
            run.written_to(1).contains(&"<abandon>".to_owned())
        });
        let waited = dialled.elapsed();
        assert!(
            waited >= Duration::from_secs(9) && waited < Duration::from_millis(11_500),
            "gave up on the attempt after {waited:?}"
        );
        stop(&run);
        wait_until("the run to end", || !run.running());
    }

    #[test]
    fn a_ping_nothing_answers_takes_the_connection_for_lost_and_reopens_it() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Answers);
        let before = after_the_start_cue(&run);
        // The gateway says it answers pings.
        run.socket
            .send((0, Input::GatewayText(READY_PING.into())))
            .unwrap();
        // Control inputs are read before socket events: let the `ready` be handled before the hint arrives.
        std::thread::sleep(Duration::from_millis(200));
        run.control
            .send(Input::NetworkChanged { available: true })
            .unwrap();
        wait_until("the ping to be sent", || {
            run.written_to(0)
                .iter()
                .any(|t| t == r#"{"type":"ping","id":1}"#)
        });
        assert!(run.opened().is_empty());
        wait_up_to(
            Duration::from_millis(hundredfold_voice_core::session::PING_TIMEOUT_MS)
                + Duration::from_secs(3),
            "the connection to be reopened",
            || run.opened() == vec![1],
        );
        wait_until("the lost alert", || cues_started(&run) == before + 1);
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
        wait_until("the run to end", || !run.running());
    }

    #[test]
    fn a_ping_the_gateway_answers_in_time_keeps_the_connection() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Answers);
        let before = after_the_start_cue(&run);
        run.socket
            .send((0, Input::GatewayText(READY_PING.into())))
            .unwrap();
        // Control inputs are read before socket events: let the `ready` be handled before the hint arrives.
        std::thread::sleep(Duration::from_millis(200));
        run.control
            .send(Input::NetworkChanged { available: true })
            .unwrap();
        wait_until("the ping to be sent", || {
            run.written_to(0).iter().any(|t| t.contains("\"ping\""))
        });
        run.socket
            .send((0, Input::GatewayText(r#"{"type":"pong","id":1}"#.into())))
            .unwrap();
        // Well past the ping timeout: still the same connection.
        std::thread::sleep(
            Duration::from_millis(hundredfold_voice_core::session::PING_TIMEOUT_MS)
                + Duration::from_millis(800),
        );
        assert!(run.opened().is_empty());
        assert_eq!(lock_status(&run.status).state, "running");
        assert_eq!(
            cues_started(&run),
            before,
            "no alert for a connection that answered"
        );
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
        wait_until("the run to end", || !run.running());
    }

    #[test]
    fn the_network_going_reopens_the_connection_at_once() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Answers);
        let before = after_the_start_cue(&run);
        run.control
            .send(Input::NetworkChanged { available: false })
            .unwrap();
        wait_until("the connection to be reopened", || run.opened() == vec![1]);
        wait_until("the lost alert", || cues_started(&run) == before + 1);
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
        wait_until("the run to end", || !run.running());
    }

    #[test]
    fn a_reconnection_without_a_pairing_ends_the_run() {
        let _one = one_run_at_a_time();
        let run = start_run(Gateway::Unpaired);
        run.socket
            .send((
                0,
                Input::SocketClosed {
                    code: None,
                    reason: String::new(),
                },
            ))
            .unwrap();
        wait_until("the run to end", || !run.running());
        assert_eq!(run.opened(), vec![1]);
        assert_eq!(
            run.platform.calls().last().map(String::as_str),
            Some("stop")
        );
        // The web is told why: access lost, not a generic failure on this device.
        let told: Vec<serde_json::Value> = run
            .web
            .lock()
            .unwrap()
            .iter()
            .map(|json| serde_json::from_str(json).unwrap())
            .collect();
        assert!(
            told.contains(&serde_json::json!({
                "type": "native_state",
                "state": "stopped",
                "reason": "socket_closed",
                "code": 4401
            })),
            "{told:?}"
        );
    }

    fn stop(run: &Run) {
        run.control
            .send(Input::Stop {
                reason: "user".into(),
            })
            .unwrap();
    }

    #[test]
    fn a_stopped_run_keeps_the_slot_until_the_platform_has_let_the_audio_go() {
        let _one = one_run_at_a_time();
        let (platform, release) = HeldPlatform::holding_stop();
        let run = start_run_on(Gateway::Answers, platform.clone());
        stop(&run);
        wait_until("the session to stop", || {
            lock_status(&run.status).state == "stopped"
        });
        // The platform is still releasing the audio: a start now must wait, not claim the slot.
        std::thread::sleep(Duration::from_millis(300));
        let status = lock_status(&run.status);
        assert!(status.running && status.stopping);
        release.send(()).unwrap();
        wait_until("the run to end", || !run.running());
        assert_eq!(super::PLATFORM_STUCK.load(Ordering::SeqCst), 0);
        assert_eq!(platform.calls().last().map(String::as_str), Some("stop"));
    }

    #[test]
    fn a_platform_stop_that_never_returns_frees_the_slot_and_marks_the_audio_stuck() {
        let _one = one_run_at_a_time();
        let (platform, release) = HeldPlatform::holding_stop();
        let run = start_run_on(Gateway::Answers, platform);
        stop(&run);
        wait_up_to(
            super::PLATFORM_STOP_WAIT + Duration::from_secs(3),
            "the run to give the slot up",
            || !run.running(),
        );
        assert_ne!(super::PLATFORM_STUCK.load(Ordering::SeqCst), 0);
        assert_eq!(
            super::refuse_if_platform_stuck(&super::PLATFORM_STUCK, "s")
                .unwrap_err()
                .code,
            "voice-audio-stuck"
        );
        release.send(()).unwrap();
        wait_until("the stuck flag to clear", || {
            super::PLATFORM_STUCK.load(Ordering::SeqCst) == 0
        });
    }

    #[test]
    fn a_run_whose_audio_call_never_returns_ends_itself() {
        let _one = one_run_at_a_time();
        // The first platform call (configuring the onset detector on `ready`) never comes back.
        let (platform, release) = HeldPlatform::new();
        let run = start_run_on(Gateway::Answers, platform);
        wait_up_to(
            super::PLATFORM_CALL_STUCK + super::PLATFORM_STOP_WAIT + Duration::from_secs(4),
            "the run to end on its own",
            || !run.running(),
        );
        assert_eq!(lock_status(&run.status).state, "stopped");
        // Said goodbye on whichever connection it had by then (its keepalives stopped too, so it may
        // have reconnected first).
        wait_until("the bye", || {
            run.written
                .lock()
                .unwrap()
                .iter()
                .any(|(_, text)| text == r#"{"type":"bye"}"#)
        });
        // Its stop is queued behind the stuck call: starts are refused until the audio comes back.
        assert_ne!(super::PLATFORM_STUCK.load(Ordering::SeqCst), 0);
        release.send(()).unwrap();
        wait_until("the stuck flag to clear", || {
            super::PLATFORM_STUCK.load(Ordering::SeqCst) == 0
        });
    }

    #[test]
    fn desktop_has_no_native_voice() {
        let app = app();
        let main = window(&app, "main", "tauri://localhost/");
        let error = tauri::async_runtime::block_on(voice_start(
            main,
            app.state::<NativeState>(),
            start_input(),
            channel(),
        ))
        .unwrap_err();
        assert_eq!(error.code, "unsupported");
    }
}
