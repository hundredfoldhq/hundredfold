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

## Details the build settled

These fill gaps the contract leaves open; none changes a frame or a spoken line above.

- **Who hears it.** Only an operator's call reads and takes decisions. A member's call never does (a chat decision is
  the operator's alone).
- **When the read-out is spoken.** A decision put while the session's turn is running is read once that turn has ended and
  its own speech is queued, so the read-out follows the turn and never cuts it. A client that is away hears it when it
  comes back. `phase: "listening"` is sent as the read-out is queued, not after it has played, so an answer spoken over
  the read-out (a barge-in) is already matched.
- **A decision already open when the call starts.** Answering a question that is waiting is the main use, so when the
  client says hello the call reads the attached session's open decision exactly as one asked during the call: after
  `ready`, after any turn that is running, then `listening`. One answered or withdrawn before its read-out plays is
  never read, and a client that resumes is not read the same decision twice. There is no other opening line.
- **After a cancel.** The decision stays open in the chat and the call carries on as ordinary conversation, so the next
  utterance is a chat turn. "Read the options" brings it back to `listening`; nothing else does.
- **At the confirmation.** Only a whole phrase counts: the yes, no and cancel words above. Anything else is not an answer:
  the call says "Say yes to send it, no to hear the options again, or cancel." and the choice stays as it was. A
  different option named now does not change the choice; say no, then name it.
- **Control words and hang-up phrases are never an answer.** While a decision is listening, whether or not Other is
  allowed: a bare yes, no, "send it" and the like name nothing to send, so the call says "Say 1, 2 or 3 to choose, say
  something else, or cancel." and keeps listening; "cancel" still leaves it open (dormant). A hang-up phrase ("goodbye",
  "bye", "hang up", "end the call", alone or together) is not taken by the decision at all, listening or confirming: it
  is an ordinary utterance to the session, so the call ends as it does with no decision (the assistant's
  `end_voice_call`). Only whole phrases count: "goodbye cruel tuesday" and "yes but only on tuesday" are the operator's
  own words, and a label that reads the same as one of these still wins.
- **Matching.** An option named by number is also matched when the words around it vary ("I'll go with option two",
  "the second one", "option one please"); a label wins over the cancel words, and two options whose labels read the same
  cannot be matched by name.
- **What an answer from the call sends.** A yes records the answer through the same service a click uses (surface
  `voice`, by the operator), says "Sent." and sends `idle` with `choice`, `resolved: "answered"` and `by: "operator"`.
  If the service refuses because the decision was resolved first, the call says who got there first (or that it was
  withdrawn); if the asking session is gone it says so and leaves the decision open.
- **Reconnecting.** A client that comes back while a decision is in the `listening` or `confirm` phase is sent the frame
  again.
- **The mobile shell.** It forwards the `decision` frame to the web layer untouched and ignores it natively. A tap on
  Yes, No or Cancel goes through the `voice_decision_reply` command (`specs/009-voice-mode/contracts/native-voice.md`),
  which sends the `decision_reply` frame on the live connection and nothing else. A shell without the command shows the
  choice and the words to say instead of buttons, and the spoken yes, no and cancel work everywhere.
