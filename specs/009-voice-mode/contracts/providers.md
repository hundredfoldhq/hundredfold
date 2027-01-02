# Contract: speech providers and the engine capability

## `voice/provider.ts`

```ts
export interface VoiceProviderStatus { available: boolean; reason?: string }

export interface SttStreamOptions { language: string; sampleRate: number; signal: AbortSignal }

export type SttEvent =
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | { type: "error"; message: string };

/** One utterance. At most one `final` or one `error`, then nothing. */
export interface SttStream {
  write(pcm: Buffer): void;
  end(): void;
  abort(): void;
  on(handler: (event: SttEvent) => void): void;
}

export interface SttProvider {
  readonly id: string;
  readonly partials: boolean;
  open(options: SttStreamOptions): SttStream;
  status(): VoiceProviderStatus;
  close?(): void;
}

export interface TtsSynthesisOptions { voice?: string; speed?: number; language: string; tone?: Tone; signal: AbortSignal }

export interface TtsProvider {
  readonly id: string;
  readonly sampleRate: number;
  readonly defaultVoice: string | null;
  /** One sentence in, PCM16LE mono chunks out. */
  synthesize(text: string, options: TtsSynthesisOptions): AsyncIterable<Buffer>;
  status(): VoiceProviderStatus;
  close?(): void;
}

/** VAD is the gateway's; the local sidecar provides it, others reuse the local one if
 *  installed, else an energy VAD in-process (documented as less accurate). */
export interface VadStream {
  write(pcm: Buffer): void;
  on(handler: (event: { kind: "start" | "end"; atMs: number }) => void): void;
  close(): void;
}
```

| Provider | STT | TTS | Partials |
|---|---|---|---|
| `local` | sidecar `stt.partial` (every 400 ms, skip if busy) / `stt.final` | sidecar `tts` | yes |
| `openai` | Realtime transcription session over WebSocket (the producer checks the current API shape and cites the doc and date in the PR) | not offered: see "OpenAI speaking, retired" below | yes |
| `openai-compatible` | `POST {baseUrl}/v1/audio/transcriptions` (multipart WAV, batch; asks `verbose_json` and reads `segments[].avg_logprob` and `no_speech_prob` into the final's `quality`, falling back to `json` for a server that answers 4xx other than 401, 403 or 429 to it, and asking for plain `json` from then on only after a 400, 415 or 422) | `POST {baseUrl}/v1/audio/speech` asking `pcm`, falling back to `wav` (unwrapped); MP3-only refused | no |
| `ming` | not offered | the `openai-compatible` request, to `voice.ming.baseUrl` with `voice.ming.voice` and no key; served by `ming_server.py` | no |

### OpenAI speaking, retired

OpenAI shuts down the models behind `/v1/audio/speech` on 6 January 2027, so `openai` is
not a speaking provider. A config that still names it for `tts`, or an
`openai-compatible` `tts.baseUrl` at `api.openai.com` (regional hosts included), still
loads and listens: speaking is off, the reason is logged, and it is in
`GET /api/voice/config` (`tts.off`) and the `ready` frame (`tts.off`). No other provider
is substituted and the file is not rewritten. `PUT /api/config` refuses to newly set
`voice.tts.provider: openai`.

Every network call honours its `AbortSignal`. Keys come from `resolveEnvVar` at
construction and live only in the provider's closure.

## `SoftInterruptibleEngine` (in `shared/types.ts`)

```ts
export interface ForegroundWork {
  tool: string; startedAt: number; description: string | null;
  /** A soft interrupt now would background this call rather than abort it (per call). */
  backgroundable: boolean;
}
export interface BackgroundedWork { taskId: string; description: string | null }
export type SoftInterruptOutcome =
  | { ended: true; backgrounded: BackgroundedWork[] }
  | { ended: false; reason: "no_turn" | "unsupported" };

export interface SoftInterruptibleEngine extends Engine {
  /** True when a soft interrupt moves running foreground work to the background. */
  readonly softInterruptPreservesForegroundWork: boolean;
  foregroundWork(sessionId: string): ForegroundWork | null;
  /** End the running turn, keep the process. Never rejects. */
  softInterrupt(sessionId: string, reason: string): Promise<SoftInterruptOutcome>;
}
export function isSoftInterruptibleEngine(engine: Engine): engine is SoftInterruptibleEngine;
```

Implementer: `InteractiveClaudeEngine`: Ctrl+B when a foreground Bash is running, then Esc;
never kill or release (verified live, research R8).
Claude ignores Ctrl+B until a Bash has run about 4 s, so the engine repeats it every
700 ms for up to 6 s, waiting for the `PostToolUse` that carries `backgroundTaskId`. **If
no acknowledgement arrives, it does not press Esc** (Esc would SIGTERM the command). It
returns `{ ended: false, reason: "unsupported" }` and leaves the turn running, and the
hub falls back to `steer_with_holding`. A soft interrupt can therefore take up to about
6 s. The hub keeps the holding line and the UI's `working` state up while it waits. `preserves = true`; `backgroundable`
is true only for a running Bash. Consumer: the voice hub's barge-in policy.

`foregroundWork` is also needed for the steer branch's holding-line rule. OpenCode 2.x
exposes it as a plain method on its engine, without the soft interrupt.

## Barge-in policy (`voice/barge-in-policy.ts`, pure)

Input: `{ turnRunning, longWork: ForegroundWork | null, ageMs, threshold, soft: boolean,
steerable }`, where "preserving" below means `soft && longWork.backgroundable`. Output: one of `new_turn`, `wait_then_decide(ms)`,
`soft_then_turn`, `steer`, `steer_with_holding`, `queue_with_holding`, `interrupt_now`.

| turnRunning | foreground work | age vs threshold | soft (preserves) | steerable | → |
|---|---|---|---|---|---|
| no | — | — | — | — | `new_turn` |
| yes | yes | younger | — | — | `wait_then_decide(threshold − age)`, then re-evaluate |
| yes | none | — | yes (any) | — | `soft_then_turn` |
| yes | long | — | yes and `longWork.backgroundable` | — | `soft_then_turn` |
| yes | long | — | no, or the call is not backgroundable | yes | `steer_with_holding` |
| yes | long | — | no | no | `queue_with_holding` |
| yes | none | — | no | yes | `steer` |
| yes | none | — | no | no | `interrupt_now` (existing `delivery: "now"`) |

**Unknown foreground work counts as long.** An engine that does not implement
`foregroundWork` (codex, pi, grok, hermes, musecode, antigravity, opencode 1.x) cannot say
what is running. While its turn runs, the hub treats it as long, non-backgroundable work
(`longWork = {tool: "unknown", backgroundable: false}`, age past the threshold), so it
gets `steer_with_holding` or `queue_with_holding`, never `interrupt_now`. `interrupt_now`
is only for an engine that reports `foregroundWork() === null`.

If `soft_then_turn`'s soft interrupt returns `ended: false`, the hub re-runs the decision
with `soft` treated as false (so steer or queue, with the holding line).

A message that would be steered is queued instead while something said earlier still waits for a turn of its own
(queued because the turn could not take it then, or handed over and given back), so the engine never reads the
later words first.

Invariant: no output calls `kill` while long work is running. No soft interrupt aborts running foreground work.
