# Contract: voice

Additions to `specs/009-voice-mode/contracts/voice-socket.md`, which is updated in the same
change.

## Read-out (gateway, spoken through the reply speech path)

The read-out is spoken when a `decision` block is put, with state `open`, in the chat the call is
attached to. It is spoken again on "read the options" or after a "no".

```
<question> One: <label>. Two: <label>. Three: <label>. I'd go with option 2, <label>. Or say something else.
```

The recommended sentence appears only when the decision has a recommendation, and "Or say
something else." only when Other is allowed. The context line is never read.

If a turn is being spoken, the read-out waits for that turn's speech to finish, so it never cuts
it off.

## Matching (gateway, `voice/decision-voice.ts`, deterministic)

The next utterance after a read-out is matched against the pending decision, in this order:

1. **A number or ordinal**: "two", "2", "number two", "option two", "the second one", "second".
2. **A label**: case-folded, with punctuation stripped, either an exact match or "the <label> one".
3. **Free text**, when Other is allowed.
4. **No match**: "That didn't match an option." and the options are read again.

| Spoken prompt | When | Result |
| --- | --- | --- |
| "Send: option 2, <label>?" | An option matched | Confirm phase |
| "Send as your answer: '<text>'?" | Free text matched | Confirm phase |
| — | Yes in the confirm phase: "yes", "yeah", "send it", "confirm" | Answer is sent with surface `voice`, then "Sent." |
| — | No in the confirm phase: "no", "nope", "wrong" | Options are read again |
| "OK, it's still open." | "cancel", "later", "not now", "decide later" | The pending decision is cleared; the conversation carries on |

An utterance consumed by any of these steps is never delivered as a chat turn.

## Frames

**Gateway → client**, `decision`:

```ts
{ type: "decision"; decisionId: string; phase: "listening" | "confirm" | "idle"; question: string; choice?: { option: number | null; label: string | null; text: string | null }; resolved?: "answered" | "withdrawn"; by?: string }
```

- `phase: "listening"` is sent after the read-out.
- `phase: "confirm"` carries `choice`.
- `phase: "idle"` is sent when the decision is cleared, sent, answered elsewhere (with `resolved`
  and `by`) or withdrawn.

**Client → gateway**, `decision_reply`:

```ts
{ type: "decision_reply"; decisionId: string; reply: "yes" | "no" | "cancel" }
```

- A reply is handled exactly as the spoken word would be.
- A reply for a decision that is not in the confirm phase, or that is not the pending one, is
  ignored. It is not an error frame, because a tap can race an answer from elsewhere.

**Client UI** (`voice-control`, web and native): while `phase` is `confirm`, show the choice and
three buttons, Yes, No and "Cancel, decide later", each at least 44 px. Each button sends the
matching `decision_reply`. A client that does not know the frame ignores it: spoken yes still works.

## Invariants (tested)

- Nothing is answered without a yes, spoken or tapped, for that exact choice. The choice is
  fixed when the confirm phase starts.
- An answer from elsewhere while the call is in the listening or confirm phase:
  - is announced as "That was answered by <who>." (or "withdrawn"), only when the call is idle;
  - sends `phase: "idle"`;
  - drops the pending choice.
- Only decisions asked by the attached session are read (spec Assumptions).
