# Contract: `/ws/voice/:sessionId`

Implemented as TypeScript types in `packages/gateway-events/src/voice-protocol.ts`,
shared by the gateway, the web client and (by mirror) the native client.

## Starting on a new chat

The socket needs a session, so a client on a new chat creates one first: `POST /api/sessions` with `{ "speech": true }` and no `prompt`
(operator only; every other caller keeps the `400`). The row is created idle, with no message and no turn, and then
`GET /ws/voice/:sessionId` attaches as below. The first final transcript is delivered as the session's first message through the ordinary
delivery path and names the session as a typed first message does. When the attachment ends (bye, close, detach, resume window, `?end=suspended`, takeover by
nothing) and the session still has no message, the gateway deletes it and emits `session:deleted`. A takeover by the same principal does not.

## Upgrade

`GET /ws/voice/:sessionId` with `Upgrade: websocket`.

| Condition | Result |
|---|---|
| voice absent or disabled | socket destroyed (no route), as for an unknown path |
| voice switched off after the upgrade was accepted | `detached {reason: "disabled"}`, then closed `1000` with reason `disabled` |
| no credential at all | 403 with a neutral "Authentication is required." |
| operator: `verifyGatewayAuth`, or a same-origin browser when auth is not required (the `/ws/pty` rule) | accepted |
| member cookie: `memberMayUpgrade` allows `/ws/voice/:id` **and** the member may send messages to the session | accepted, joins the member socket sweep |
| cross-origin browser | 403 (`rejectCrossOriginUpgrade`) |
| scoped caller outside reach (`sessionIsWithinReach`) | 403 |
| session missing, deleted, or a terminal | 404 |
| a different principal holds the session's attachment | accepted then closed `4409` with reason `in_use` |
| `limits.maxConcurrentAttachments` reached | accepted then closed `4429` with reason `limit`, unless an attachment is suspended (its client dropped): the longest-suspended is ended to make room |
| `?end=suspended` on an accepted upgrade | never attaches and takes no slot: closed `1000` with reason `bye` at once, nothing sent. If the same principal's attachment on the session is suspended with no socket attached, it ends first, as a `bye` ends it (what it held is dropped, an empty spoken start is discarded). An attachment with a socket, live or still being picked up before its `hello`, and another principal's, are left alone |
| `?resume=1` on an accepted upgrade | the client lost its connection and is back. The same principal's attachment on the session is resumed (adopted, as after a dropped socket) even if its old socket is still open here: that socket is taken for dead, suspended as a lost connection is (what it had been sent and not reported played is kept as missed) and closed `1000` `replaced`; its own close, when it comes, changes nothing. Otherwise the same as an upgrade without it |

### Ending a paused conversation

A client may close with `4000` (reason `paused`) when the user pauses voice mode: not an ending code, so the attachment is suspended
for the resume window and holds the replies that finish meanwhile, and a later socket picks it up with `resume` as after a device suspension.
A client that then ends voice mode from the pause has no socket to say `bye` on. It opens `GET /ws/voice/:sessionId?end=suspended` instead,
which ends the conversation only if nobody has picked it up: another tab or device of the same principal that started voice mode on the chat
meanwhile carries on. Same auth, origin and session checks as any upgrade. Additive: no protocol version bump.

### Coming back after a lost connection

A client often notices a dead connection before the gateway does (the keepalives stop arriving while the gateway's
socket still looks open). It lets the old socket go with `4001` (reason `reconnecting`), which is not an ending code,
and opens `GET /ws/voice/:sessionId?resume=1`, says `hello`, then `resume`. The gateway answers with `missed` and speaks
what the client did not hear: replies that finished while it was away, and the unheard part of one that had been sent
into the dead connection. Any lost connection (no close frame, `1006`, `4001`, a live socket taken for dead by
`?resume=1`) keeps that unheard part; a pause (`4000`) does not, since the user chose to stop listening. Additive: no
protocol version bump.

### Network changes: detecting a loss and reconnecting on its own

A client that has had `ready` on a connection and loses it without an ending (no close frame, `1001`, `1006`,
`1011`-`1014`, its keepalive watchdog, or a failed `ping`) does not end voice mode: it gets the connection back
by itself, with no tap, as above (`4001` on the old socket if it will still take it, then `?resume=1`, `hello`,
`resume` with `suspendedMs` = how long it was gone).

- **Detecting.** The keepalive watchdog (2.5 intervals on the web, 3 natively) catches any silent connection.
  Sooner when the device says its network changed: a lost network (the browser's `offline`, the platform's
  "network lost") is a lost connection at once; a new or changed network (`online`, `navigator.connection`
  `change`, the platform's "network available") with the socket still looking open sends `ping {id}` when
  `ready.ping` is true, and nothing at all arriving within `VOICE_PING_TIMEOUT_MS` (3 s) is a lost connection.
- **Retrying.** Attempts wait `VOICE_RECONNECT_BACKOFF_MS` (250 ms, 1, 2, 4, 8, then every 10 s); a network
  coming back skips the wait. An attempt fails when its socket closes before `ready` or `ready` has not
  arrived `VOICE_READY_TIMEOUT_MS` after the attempt began (counted from the dial, so a socket that never
  opens cannot hold an attempt). A deliberate ending on an attempt (`1000`, `1005`, any `44xx`, a `detached`
  frame) ends voice mode with its own reason, as on any connection. `VOICE_RECONNECT_GIVE_UP_MS` (120 s) after
  the loss the client gives up and ends voice mode, saying so on screen and with the gave-up chime.
- **Around the gap.** On the loss the client drops what it was playing (the gateway keeps what was not
  reported played, and speaks it after `resume`, once) and sends no microphone audio until the new `ready`. An
  utterance the gateway had not yet heard the end of when the connection went is discarded, never sent to the
  engine; if the client was hearing the user at the loss (`vad.speaking`, a partial, push-to-talk held), it says
  on screen that what they were saying was not sent.
- **Gateway side.** The gateway sends a ws protocol ping every `keepaliveMs` and takes a socket that has answered
  none for three intervals for dead (checked on the ping tick, so 30 to 40 s after the last thing it heard at
  the default 10 s): it is ended as a lost connection (suspended, keeping what was unheard),
  so a client that never comes back starts the resume window rather than holding a live attachment. A client
  that comes back first, with `?resume=1`, takes over its own live attachment as above, never `4409`.
- Never on a stop the user asked for, a pause (`4000`), a take-over, or a hang-up.

## Audio

- **Up**: binary frames of PCM16LE mono at 16 kHz, 20 ms (640 bytes) each, max 4096
  bytes per frame. Hands-free: sent continuously while voice mode is on. Push-to-talk:
  sent only between `ptt_down` and `ptt_up`.
- **Down**: binary frames `[u8 kind=1][u8 0][u16 seq LE][u32 segmentId LE][PCM16LE mono
  @ 24 kHz]`, max 16 KB of PCM per frame.

## Frames, client → gateway (JSON)

| `type` | Fields | Meaning |
|---|---|---|
| `hello` | `protocol: 1`, `mode`, `client: "web" \| "native"` | first frame; anything before it is a `bad_frame` |
| `ptt_down` / `ptt_up` | | push-to-talk boundaries |
| `barge_in` | `segmentId: number \| null`, `playedMs` | the client's onset detector fired over playback; playback already stopped |
| `played` | `segmentId` | a segment finished playing in full |
| `playback_issue` | `kind: "stalled" \| "restarted" \| "failed" \| "recovered"`, `segmentId: number \| null`, `stalledMs`, `pendingMs`, `detail` | queued audio is not coming out of the client's output (`stalled`), the client restarted its output (`restarted`) or gave up (`failed`), or playback moved again (`recovered`). Only for the log, so a reply that was not heard can be explained: `detail` is a short `key=value` line (output state, route, underruns), never reply text. Additive: a gateway that predates it ignores the frame, and the gateway never answers it |
| `resume` | `suspendedMs` | the client is back after a device suspension (FR-033) |
| `bye` | | end voice mode |
| `ping` | `id: number` | is this connection alive? Only to a gateway whose `ready` had `ping: true`; answered at once with `pong`. Additive: no protocol version bump |
| `decision_reply` | `decisionId: string`, `reply: "yes" \| "no" \| "cancel"` | a tap on Yes, No or "Cancel, decide later" while a spoken decision awaits its confirmation (`decision` with `phase: "confirm"`); handled exactly as the spoken word. A reply for a decision that is not in the confirm phase, or is not the pending one, is ignored and never answered with an error frame: a tap can race an answer from elsewhere. Additive: a gateway that predates it ignores the frame (see `specs/012-decision-prompts/contracts/voice.md`) |

## Frames, gateway → client (JSON)

| `type` | Fields | Meaning |
|---|---|---|
| `ready` | `protocol`, `sessionId`, `input {encoding, sampleRate}`, `output {encoding, sampleRate}`, `stt {provider, partials}`, `tts {provider, voice, off?}`, `onset {threshold, minSpeechMs}`, `cues? {enabled, volume}`, `backgrounding: "native" \| "steer" \| "none"`, `limits {maxUtteranceSeconds}`, `keepaliveMs?: number`, `ping?: true` | after `hello`; `keepaliveMs` is the interval of `keepalive` frames (10 s today), absent from older gateways; `ping` says the gateway answers `ping`; `tts.off` is why nothing will be spoken on this call (the call listens and replies stay as text; no segments, audio, `decision` or `missed` frames are sent, a decision is answered on its card, and there is no barge-in) |
| `vad` | `speaking: boolean` | the gateway's VAD state (UI only) |
| `transcript` | `utteranceId`, `text`, `final` | partial or final |
| `stop_playback` | `reason: "speech" \| "new_reply"` | stop playing and drop what is buffered: the gateway's VAD heard speech over playback before the client's onset did (`speech`), or a newer reply is about to be spoken and the older one, or a tool call's description still playing, is abandoned (`new_reply`). After a `new_reply` stop the next segments are meant to be heard at once: a client that drops audio for a short window after a stop (the native client's interruption guard) must not apply that window to `new_reply` |
| `turn` | `state`, `tool?` | `idle` / `thinking` / `working` / `speaking` |
| `segment_start` | `segmentId`, `messageId`, `text` | before that segment's audio. A tool call's description is read out as a segment of its own (`messageId` null, no `holding` frame), sent only once every earlier segment has been reported `played`, was cut, or was dropped by the client itself (a `barge_in` with barge-in off) |
| `segment_end` | `segmentId` | after its last audio frame |
| `holding` | `text` | a holding line is being spoken (also sent as a segment) |
| `background` | `taskId`, `description` | long work moved to the background |
| `missed` | `messageIds: string[]` | replies that finished while the client was suspended; their speech follows |
| `metrics` | `utteranceId`, `sttMs`, `ttfaMs \| null` | per exchange |
| `error` | `code`, `message`, `utteranceId?` | `bad_frame`, `utterance_too_long`, `stt_failed`, `tts_failed`, `dispatch_failed`, `speech_unavailable`, `internal` |
| `keepalive` | | every `ready.keepaliveMs` while attached; no state, only proof of life (browsers cannot see ws pings). A client that saw `keepaliveMs` may treat the connection as lost after 2.5 intervals with no message of any kind. Additive: no protocol version bump |
| `decision` | `decisionId`, `phase: "listening" \| "confirm" \| "idle"`, `question`, `choice? {option: number \| null, label: string \| null, text: string \| null}`, `resolved?: "answered" \| "withdrawn"`, `by?: string` | a decision the attached session asked is being answered by voice (operator calls only; see `specs/012-decision-prompts/contracts/voice.md`). `listening`: the options were read out and the next utterance is taken as the answer; `confirm`: `choice` awaits a yes, a no or a cancel, spoken or tapped, and a client shows Yes, No and "Cancel, decide later" (each at least 44 px); `idle`: nothing is pending (sent, cancelled, answered elsewhere or withdrawn; `resolved` and `by`, `operator` or a member's name, say which when it was resolved). Sent again to a client that comes back while a decision is pending. Additive: a client that does not know the frame ignores it, and the spoken words still work |
| `detached` | `reason` | `taken_over`, `session_gone`, `disabled`, `access_lost`, `shutdown`, `ended` (the assistant hung up at the user's request, after its goodbye was heard; the close that follows is `1000`) |

## Close codes

`1000` normal (`bye`, and reason `unavailable` after an `error` with code `speech_unavailable`: a provider is down, so the attachment is refused at `hello`), `1001` shutdown, `4401` access lost, `4404` session gone, `4409`
in use by another principal, `4429` attachment limit, `4400` protocol error.

A close the gateway sees as `1000`, `1001`, `1005` (no status), `1009` (oversize frame) or any `44xx` above ends the attachment. Any other close without a `bye` (a dropped connection, `1006`, or a user pause, `4000`) suspends it for the resume window.

## Invariants (tested)

- No frame, error message or close reason ever contains a provider key or base-URL
  credentials (SC-007).
- A `final` with words produces exactly one user message.
- Words reach the session in the order they were spoken, whatever order recognition finishes in: a later
  `final` with words waits until every earlier utterance has its final, has failed or was discarded, across a
  suspend and resume too. An empty or failed one waits for no recognition. Words still waiting their turn when
  the call ends are queued to the session (at a shutdown, for after the restart), unless it was stopped or access
  to it was lost.
- After `barge_in`, no audio frame for an already-queued segment of the interrupted
  reply is sent.
- The gateway never calls an engine's `kill` while that engine reports long foreground
  work.
- Nothing is answered as a decision without a yes, spoken or tapped, for the choice the confirmation named; an
  utterance a pending decision takes is never also a message to the session.

## Sound cues

`ready.cues` carries `voice.cues` (`enabled`, default true; `volume` 0 to 1, default 0.3). It is
optional: a client that gets none (an older gateway) uses those defaults. The cue a client plays is a
function of frames it already receives, so there is no cue frame:

| Cue | While |
|---|---|
| none | not running, the user heard (`vad.speaking`, a non-final `transcript`, push-to-talk held), speech audible (a segment announced by `segment_start` and not yet played out), or `turn` is `idle` or `speaking` |
| `thinking` | `turn.state` is `thinking`, or `working` after a `background` frame arrived during that `working` state |
| `tool` | `turn.state` is `working` and no `background` frame arrived during it |

A new `turn` frame clears the "moved to the background" mark.

**Connection alerts.** Three one-shot sounds tell the user about the connection itself. They are not loops,
they are played on the cue path beside (not instead of) the loops, never through the speech player, and once
each: never per retry attempt, never on a stop the user asked for, a pause, a take-over or a hang-up.

| Alert | When | Recipe (same envelope as the cues) |
|---|---|---|
| `lost` | once, the moment a running connection is taken for lost and the client starts getting it back | two falling notes: 988 Hz at 30 ms for 140 ms, 659 Hz at 210 ms for 180 ms (390 ms) |
| `reconnected` | once, on the `ready` that ends the outage | three rising notes: 659 Hz at 30 ms, 880 Hz at 140 ms (80 ms each), 1319 Hz at 250 ms for 110 ms (360 ms) |
| `gave_up` | once, when the client stops trying | two low, long falling notes: 440 Hz at 30 ms for 200 ms, 330 Hz at 290 ms for 320 ms (610 ms) |

They are distinct from the start cue (three equal 1760 Hz beeps) and the soft thinking and tool loops. They
play even when `cues.enabled` is false, at `max(cues.volume, 0.3)`: the cue settings quiet the ambient progress
sounds, and a silent lost connection is the failure these alerts exist to prevent. Alerts never overlap or cut
each other: an alert asked for while another is sounding starts when that one ends (a reconnect inside the
first 250 ms retry plays `lost` whole, then `reconnected`). Microphone audio stays held back until
`reconnected` has finished, including any wait behind `lost`, and for the start cue's tail after it, as for
the start cue. The sounds themselves are synthesised
by the client (web: `packages/web/src/lib/voice/cues.ts`, native: `voice-core/src/cues.rs`), at a
peak of `0.16 * volume` of full scale (`CUE_PEAK`), and never go through the speech player.
