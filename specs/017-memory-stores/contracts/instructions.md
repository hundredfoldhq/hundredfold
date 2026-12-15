# Contract: what a session is told

## The Memory section

A required section of `buildContext`, after "Department scope", on every engine, when memory is on.
Built from the same resolver as `GET /scope`. Phase 1:

```text
## Memory
Long-term memory is kept by the gateway; use the `memory` tool.
- You write to **Support**, because this session works on SUP-12 on that board. To save something the whole company needs, write with store "company".
- You recall from Support and Company. No other store is available to you.
- Save one fact at a time, in your own words, with what a later reader needs. Never save secrets.
```

The reason by rule:

| rule | text |
|---|---|
| `scope` | because this session is scoped to that department |
| `todo` | because this session works on <Todo> on that board |
| `employee` | because that is your department |
| `default` | because this session has no Todo and no department |
| `mark` | because this session has received private content |

Where the write store is company, the sentence about store "company" is left out and recall is
"from Company". Where the engine has no hundredfold tools attached, the first line names the HTTP
API instead of the tool.

Phase 3 adds, each only when it is true:

```text
- You may read these private stores by naming them: Alex (personal). Reading one marks this session private for good.
- You act for Alex. To file something personal for them without reading their store, write with store "personal". It tells you only that it was stored.
- Once marked, this session may write only to that private store; shared notes, other boards, and messages to anyone who is not a member are refused.
```

The third line is left out when neither of the others applies. Nothing is said about private stores
that the session may not read: not that they exist, and not that any were left out.

Phase 5 adds `### Pinned` with the pinned entries of the stores recalled by default, newest first,
within 6,000 characters, then "N more pinned entries were left out; recall them." when any were.

## The change notice

Added to the turn's message by `promptForEngine`, after the sender's text, when the session's scope
differs from what it was last told (`session_memory_scope.told`). One paragraph, one line, starting
with a fixed label so a transcript sync removes it (as `withoutPauseNotice` does):

```text
[Memory changed] You now write to Support, because this session's Todo moved to that board. You recall from Support and Company.
```

```text
[Memory changed] This session has received private content from Alex (personal), so it is marked private for good. You now write only to that store. Shared notes, other boards, and messages to anyone who is not a member are refused.
```

A board is named only when the session may read it; otherwise "a private board".

- A slash command's turn carries no notice and does not use one up.
- `told` is updated when the turn that carried the notice settles without a failure, so a turn the
  engine never saw does not lose it.
- A fresh engine conversation gets the section and no notice.
- With memory off and spec 013's private boards in use, the second notice is still given, without
  its sentence about stores: it is 013's notice too (plan M5).
