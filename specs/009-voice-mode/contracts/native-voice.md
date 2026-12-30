# Contract: native voice client (Tauri mobile shell)

Used only when the web app runs inside the Hundredfold mobile app. In a browser the web
client handles audio itself.

## Commands (web → Rust), confined to the local `main` window like the other four

| Command | Input | Result |
|---|---|---|
| `voice_start` | `{ target, sessionId, mode, token? }` | `{ ok }`, or an error code: `permission-denied`, `not-paired`, `unsupported`, `voice-busy`, `voice-cancelled`, `voice-audio-stuck`, `invalid-path`, `invalid-request`, `transport-failed` (`permission-denied` means the microphone was refused; a permission request that fails, is interrupted, or that nothing answers within Android's two-minute wait, has its own code) |
| `voice_stop` | `{ token? }`, or nothing | `{ ok }` (`invalid-request` for a malformed token) |
| `voice_ptt` | `{ down: boolean }` | `{ ok }` |
| `voice_decision_reply` | `{ decisionId: string, reply: "yes" \| "no" \| "cancel" }` | `{ ok }` (`invalid-request` for any other word or an id that is not 1-64 letters, digits, `-` or `_`) |
| `voice_pause` | — | `{ ok }` |
| `voice_resume` | — | `{ ok }` |
| `voice_status` | — | `{ running, state }` |

`voice_decision_reply` is a tap on the decision confirmation's Yes, No or Cancel: the Rust core sends a
`decision_reply` frame (see `voice-socket.md`) on the live connection and nothing else. It is dropped, not held, when
there is no live connection (before `ready`, or while one is being got back: the gateway tells the page where the
decision stands again once it is back), and it never changes the audio or the run. Its web entry,
`voiceDecisionReply`, is absent on a shell that predates it; the page then shows the words to say instead of buttons.

`voice_start` opens `/ws/voice/:sessionId` through the existing `stream` machinery (same
pairing credential, same origin rules), sends `hello {client: "native"}`, and starts
native capture and playback. From then on audio never passes through JavaScript.

There is one voice run at a time. A `voice_start` while a run is live is refused with
`voice-busy` at once. A run that is already ending (a stop was asked for, and the socket,
the audio engine and the audio session are still being released) is waited for, up to
eight seconds, so a start straight after a stop, in the same chat or another, succeeds
instead of racing the teardown; only a teardown that outlasts the wait is refused. The
web client also holds its own start back until the `voice_stop` it sent has answered.
A `voice_stop` command that arrives while a `voice_start` is waiting for the ending run cancels that
start, answered `voice-cancelled`, which the web side does not show as an error. Stops from the
platform (notification, lock screen, audio focus) end the run in the slot and do not cancel a waiting
start. A `voice_stop` during the permission prompt cancels the start the same way, whatever the person
answers the prompt. Once the start is past that, a stop ends the run it is bringing up, and the start
may answer `transport-failed`; the web side shows no error for a start that has been stopped or
replaced by a newer start, whatever it answers. The web side also repeats its stop if a start was
answered after it.

### Start tokens

The web side mints a `token` for each run and sends it in `voice_start` and in every `voice_stop` meant for
that run, the repeat stop included: 1 to 64 characters of letters, digits, `-` and `_` (anything else is
`invalid-request`). The shell keeps it with the run.

- A `voice_stop` **with** a token cancels only the start carrying that token (waiting for the ending run,
  or in the permission prompt) and stops the run in the slot only if that run carries it too. Another
  control's start, or its run, is left alone, so one chat's repeat stop cannot cancel another chat's start.
- The shell remembers a stopped token for five minutes (the 64 most recent), so a `voice_stop` that reaches
  it before its `voice_start` has looked still cancels that start (`voice-cancelled`); the two IPC calls
  can arrive in either order.
- A `voice_stop` **without** a token (a web build that predates tokens) behaves as it always did: it stops
  whatever runs, and cancels every start that began before it, a token-bearing one included. Stops from the
  platform carry no token and never cancel a start.
- A token stop never ends a run it did not start: when the run in the slot carries another token (or none),
  it is a no-op answered `ok`. The web side therefore repeats a stop with the run's own token whenever a
  start is answered after its stop, even if a newer start has begun since. A page reload that leaves a
  run behind cannot stop it with a token either (the new page's tokens match nothing); only a token-less
  stop or a platform stop ends it.
- A `voice_start` without a token is accepted, and is cancelled only by a token-less stop.
- A shell that predates tokens ignores the field and the argument, so a newer web build still works there.

The platform's audio calls (Swift, Kotlin) run on a thread of their own for each run, never on the
session loop, so a call that never returns cannot stop the socket, the gateway's frames or a stop from
being handled. A run whose platform stop has not returned within three seconds still ends and gives
the slot up; until that stop returns, a `voice_start` is refused at once with `voice-audio-stuck`
(only restarting the app clears it), not left to wait and answer `voice-busy`.

## Losing the connection

A run does not end when its connection is lost. A socket that closes without a close frame, with
`1001` (the gateway is going away) or with a server error (`1006`, `1011` to `1014`), or that brings
nothing at all (not even the gateway's `keepalive`) for three of `ready.keepaliveMs`, is let go
(closed `4001` `reconnecting`, not an ending code) and opened again as `/ws/voice/:sessionId?resume=1`
(see voice-socket.md), after 0.25, 1, 2, 4 and 8 seconds and then every 10 seconds; an attempt whose
socket has not opened within ten seconds, or whose `ready` has not come ten seconds after it was dialled (counted
from the dial, not from the socket opening), counts as failed. Meanwhile the run reports
`native_state {state: "connecting", reason: "reconnecting"}`, keeps the platform audio running,
drops what the old connection was playing and sends nothing up. The new connection says `hello`
as usual; on its `ready` the run sends `resume {suspendedMs}` so the gateway, which kept the
conversation for the client, plays the replies it missed, and reports `running` again (no start
beeps). Events from an earlier connection are ignored. The run gives up two minutes after the
connection was lost, dropping any attempt still under way, and ends `stopped` with `socket_closed`. A deliberate ending is never retried:
a `1000` close (a bye, a take-over by another device), the `44xx` codes, or a lost pairing.

Network changes and chimes (the native half of voice-socket.md, "Network changes" and "Connection alerts").

- *Hints.* The platform reports the device's default network (Android: a `ConnectivityManager` default-network
  callback, registered with the voice service and unregistered with it, so it needs `ACCESS_NETWORK_STATE`; iOS:
  an `NWPathMonitor`, started and cancelled with the audio session) as `NetworkChanged {available}`. The first
  callback after registering only says which network is there and is not reported; a hand-over (the new network
  up before the old one is lost) is not a loss. *Lost* while running is a lost connection at once. *Available*
  while reconnecting, with no socket open yet, skips the wait (the attempt is made now; at most one skip a
  second, so a flapping network does not restart the attempt every callback); an attempt whose socket is already
  open is left to its `ready`. *Available* while running, with `ready.ping` true, sends `ping {id}` (ids from 1,
  one outstanding at a time); a message of any kind from the gateway answers it, and nothing at all within 3 s
  (`VOICE_PING_TIMEOUT_MS`) is a lost connection (`cause=ping`). A gateway whose `ready` has no `ping` is never
  sent one: the keepalive watchdog is all there is.
- *Chimes.* `lost` sounds once at the moment a running connection is taken for lost (not per attempt),
  `reconnected` once on the `ready` that ends the outage, `gave_up` once when the two minutes run out. Each is
  a looped-buffer one-shot on the cue channel (beside the loops, never through the speech player, so it cannot
  arm the barge-in detector): the loop is the notes followed by silence out to 2 s, and the session stops it
  `length + START_CUE_LATENCY_MS` (300 ms) after asking, so it never repeats. They play whatever `cues.enabled`
  says, at `max(cues.volume, 0.3)`. The microphone stays held back while `reconnected` sounds and for
  the start cue's tail (`START_CUE_TAIL_MS`) after the chime has ended (its length plus the same
  `START_CUE_LATENCY_MS` of start latency, as for the start cue). A pause cuts a sounding alert and drops one still
  waiting, and a resume does not play it again; a newer alert replaces one still waiting. A connection that comes back while the `lost` alert still sounds (within its 390 ms
  and the start latency) does not cut it: `reconnected` follows it, and the microphone waits for that one. `gave_up` ends the run at once as far as the control goes (`stopped`,
  `socket_closed`), but the platform is released only after the chime has played: `StopPlatformAfter` holds the
  host's platform stop for 610 ms + 300 ms (the platform stop cuts the cue track on both Android and iOS). While
  a call or the listener's pause holds the audio, no alert sounds (and the platform stops at once on give-up).
  A stop from the app, the notification, a call that ends the run, a take-over, a deliberate close or a hang-up
  makes none, and cuts one that is sounding.
- *What was not sent.* When the loss comes while the user is being heard (the gateway's `vad` says speaking, a
  live partial transcript, or push-to-talk is held) the `connecting` / `reconnecting` state carries
  `"unsent": true`; the web shows that what they were saying was not sent. The flag is absent otherwise.

Pauses and reconnecting. A pause (a call, or the listener's from the headset, the lock screen or the in-app
control) is the listener's, not the socket's, so it holds across a lost connection and a reconnection, and
one that begins or ends while the connection is being got back counts too. While reconnecting the run keeps
reporting `connecting` (`reconnecting`) and sends nothing up, whatever a pause would have said or sent. On the
new connection's `ready` it reports `paused` (with its reason) if a pause is still on, and then sends no
`resume`: the one `resume` is sent when the last pause ends, with the time since the first pause began (or, if
none is on, since the connection was lost). The listener's ten-minute hold keeps counting through a
reconnection and ends the run the same way.

Stops and slots. A `voice_stop` (with or without a token), a platform stop, or the give-up after two minutes of
reconnecting ends the run like any other; the run keeps the voice slot until its platform stop has returned, or
three seconds (see above), so a start waiting on it (and cancellable by its own token) is not refused as busy
while the stop is still running.

## Events (Rust → web), on a Tauri channel

The gateway's JSON frames are forwarded as-is (`ready`, `transcript`, `turn`,
`segment_start`, `metrics`, `background`, `error`, `detached`...), so the web UI renders
voice the same way in both modes. Binary audio is not forwarded.

One extra, shell-only object on the same channel reports the native session's own state,
so the web learns when voice was stopped from the lock screen or notification, or paused
by a system interruption:

```json
{ "type": "native_state", "state": "connecting" | "running" | "paused" | "stopped", "reason": "user" | "notification" | "interruption" | "error" | "socket_closed" | "reconnecting", "code": 4409, "unsent": true }
```

`reason` is optional. `code` is present only with `reason: "socket_closed"` and carries the
WebSocket close code, so the web can say why: `4409` voice in use by someone else, `4429`
attachment limit, `4401` access lost, `4404` session gone (see voice-socket.md). `unsent` is present (true) only
with `connecting` / `reconnecting`, when the user was being heard at the loss. A `stopped` / `socket_closed` with no
`code` while the web is showing a reconnection is the run giving up, and the web says it could not reconnect. Error codes
follow the shell's existing kebab-case convention for native errors. A gateway never emits `native_state`, so it lives in the web's
shell types, not in `voice-protocol.ts`.

## Credentials on Android

The shell's keyring backend is Apple-only, and Android has no OS-backed credential store
in the shell today. For non-Apple targets the shell keeps the pairing credential in a
process-lifetime, in-memory store. It is never written to disk, the user pairs again
after the app restarts, and the README says plainly that this is not secure storage.
Persistent Android Keystore storage is a separate security change and not part of this
feature.

## Native audio (per platform)

| | iOS (Swift) | Android (Kotlin) |
|---|---|---|
| Session | `AVAudioSession` `.playAndRecord`, mode `.voiceChat` (echo cancellation), `UIBackgroundModes: audio` | foreground service, type `microphone`, ongoing notification |
| Capture | `AVAudioEngine` input → 16 kHz PCM16 | `AudioRecord`, source `VOICE_COMMUNICATION`, `AcousticEchoCanceler` |
| Playback | `AVAudioPlayerNode` queue, flushable | `AudioTrack` streaming, flushable |
| Sound cue | `AVAudioPlayerNode` of its own, looped; never in the speech queue | `AudioTrack` of its own (static, looped) on the capture's audio session; never in the speech queue |
| Onset detector | RMS over 20 ms frames, `minSpeechMs` hold (same parameters as `ready.onset`) | same |
| Lock-screen control | Now Playing info ("Voice mode on"), remote `pause` → user pause, `play` → user resume, `togglePlayPause` → toggle, `stop` → `voice_stop` | notification action "Stop" → `voice_stop` |
| Permissions | `NSMicrophoneUsageDescription` | `RECORD_AUDIO`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE`, `POST_NOTIFICATIONS` (asked for, not required: without it the service runs and Android hides its notification) |

The listener's own pause is separate from an interruption. On iOS 17+ the app runs in
`.playAndRecord` / `.voiceChat`, which the system treats as a call, so an AirPods stem press is the
call-mute gesture: the system mutes the input and posts
`AVAudioApplication.inputMuteStateChangeNotification`. Muted maps to `Input::UserPause` and unmuted to
`Input::UserResume` (`hf_voice_on_user_pause` / `hf_voice_on_user_resume`); the lock screen's pause and
play, and the web control's `voice_pause` / `voice_resume`, send the same two inputs, and the platform
keeps the system's input mute in step with the session's state (`PlatformCommand::UserPaused`). A user
pause holds playback (not flushed, so speech carries on where it stopped), sends no capture, releases a
held push-to-talk button and makes no cue; it is reported as `native_state {state: "paused", reason:
"user"}`, and a resume tells the gateway `resume {suspendedMs}`. A user pause and an interruption are
independent: the end of a call does not resume a user pause, and a resume during a call waits for the
call to end (while both hold, the state says `interruption`). A user pause that lasts 10 minutes ends
voice mode (`native_state {state: "stopped", reason: "user"}`); the browser client's pause instead asks for a tap after ten minutes.
While paused (either pause) the onset detector is not consulted: the platform does not listen for
speech over the held sentence, and the core ignores an onset it still reports.
Duplicate pauses and resumes do nothing.

A transient interruption (a phone call, Siri, a short focus loss) pauses capture and
playback, reported as `native_state {state: "paused", reason: "interruption"}`, and resumes
when the system ends it. If the system ends it without allowing a resume (iOS without
`.shouldResume`, or a failed reactivation), or another app takes audio focus permanently
(Android `AUDIOFOCUS_LOSS`), the session ends cleanly (`bye`, close 1000) and reports
`native_state {state: "stopped", reason: "interruption"}`, not `error`. A route change
(headphones, Bluetooth) keeps the session going; when it changes the input format, the
client rebuilds its capture path for the new format.

While voice runs, the session outlives the UI: on Android, BACK at the app root moves the
task to the background instead of finishing the activity. Removing the task from recents
ends the session cleanly (`bye`, close 1000).

## Playback that does not start

The client knows what it has queued and where the output's playback head is. Audio queued while the head
does not move is a reply that is never heard, and the ledger would otherwise show it as playing until the
user talks over it (a barge-in with `playedMs` 0). The Android build watches for this (`PlaybackWatchdog`):
after 0.6 s it pauses and plays the output again (queued audio kept), after 1.5 s it restarts the output the
way a flush does and queues the unplayed audio again from the head, and after 3 s it gives up and only waits
for the head to move. Each step, and the recovery, is sent as a `playback_issue` frame (voice-socket.md) and
logged with the output's state and route; the track is also started again if a reply is queued while the
system left it in another state. A restart can repeat up to one buffer of audio that had begun to play.
The iOS build has the same watchdog (`PlaybackWatchdog` in `VoiceLogic.swift`, ticked every 100 ms by
`VoiceController`): the head is the frames the player node has reported played, a restart stops and plays the
node again and schedules the buffers it had not yet played, and a buffer scheduled while the engine runs but the
node is not playing starts the node first. A step only runs while the session still wants audio (not stopped,
interrupted or paused) and the engine runs (playing a node on a stopped engine raises an exception; the route-change and
interruption handlers own restarting the engine, so with it stopped the stall is only reported), and the step reports through `hf_voice_on_playback_issue`. The iOS code is written to this
contract and cannot be built here: it needs a Mac with Xcode to build and run.

## Sound cues

Rust decides (`voice-core/src/cues.rs`, `session.rs`) from the forwarded gateway frames (see voice-socket.md,
"Sound cues") and hands the platform one PCM16LE mono 24 kHz loop at a time (`SetCue`); an empty loop stops it.
The platform loops it on a channel of its own. The speech ledger, the onset detector and the `played` reports
never see a cue, so a cue cannot be taken for speech playing or for a barge-in. A pause for an interruption stops
the cue, and the end of the interruption asks for it again if it is still wanted. The Android build is
tested; the iOS code is written to this contract and needs a Mac with Xcode to build.
