# Contract: what a session is told

## The Memory section

A required section of `buildContext`, after "Department scope", on every engine, when memory is on.
Built from the same resolver as `GET /scope`. A held session gets none. Phase 1:

```text
## Memory
Long-term memory is kept by the gateway; use the `memory` tool.
- You write to **Support**, because this session started on SUP-12 on that board. To save something the whole company needs, write with store "company".
- You recall from Support and Company. No other store is available to you.
- Save one fact at a time, in your own words, with what a later reader needs. Never save secrets.
```

The reason by rule:

| rule | text |
|---|---|
| `scope` | because this session is scoped to that department |
| `todo` | because this session started on <Todo> on that board |
| `employee` | because that is your department |
| `default` | because this session has no Todo and no department |
| `mark` | because this session works with private content |

A store the session may not read is called "a private store", and its line is then: "Your writes go to
a private store you cannot read; you are told only that they were stored. You recall from <its recall
list, for example Support and Company>."
Where the session's own store is private and it is not marked yet, the second line reads: "Writes
there are stored without showing you what it holds. To read it, name it; that marks this session
private for good."

Where the write store is company, the sentence about store "company" is left out and recall is
"from Company". Where the engine has no hundredfold tools attached, the first line names the HTTP
API instead of the tool.

Phase 3 adds, each only when it is true:

```text
- You may read these private stores by naming them: Alex (personal). Reading one marks this session private for good: only that board's members can open it.
- You act for Alex. To file something personal for them without reading their store, write with store "personal". It tells you only that it was stored.
- Once marked, this session can save memory only to that private store.
```

A marked session's write line ends "because this session works with private content". One that is no member of its
write store is told "a private store" and never its name, and one with no write store is told "This session carries
private content of more than one board, so it has nowhere to write." A session that started on a Todo of a
dedicated department it is no member of (FR-005c) gets one line in place of the list: "Memory is not available to this session, because it works on a Todo of a dedicated department that is not its own."

The third line is left out when neither of the others applies. Nothing is said about private stores
that the session may not read: not that they exist, and not that any were left out.

Phase 5 adds `### Pinned` with the pinned entries of the stores recalled by default, newest first,
within 6,000 characters, then "N more pinned entries were left out; recall them." when any were.

## The change notice

Added to the turn's message by `promptForEngine`, after the sender's text, when the session's scope
differs from what it was last told (`session_memory_scope.told`): for example, a board it depends on
turning private or open again, its Todo moving onto or off a private board, the session being marked,
memory off and on again, its employee changing department, or a department being made dedicated. A
Todo that moves between boards that are not private never changes the store. One paragraph, one line,
starting with a fixed label so a transcript sync removes it (as `withoutPauseNotice` does):

```text
[Memory changed] You now write to Support, because that is your department. You recall from Support and Company.
```

A session whose Todo's department was made dedicated is given the line of its section after the label. A marked
session is told:

```text
[Memory changed] You now write to a private store, because this session works with private content. You recall from Support and Company.
```

The private lines of the section, and this wording of the notice for a member, are still to come:

```text
[Memory changed] This session has received private content from Alex (personal), so it is marked private for good. You can now save memory only to that store.
```

A board is named only when the session may read it; otherwise "a private board".

- A slash command's turn carries no notice and does not use one up. Neither does a message steered
  into a running turn.
- A usage-limit retry and a fallback hop carry the notice their turn carried, or one that became due
  while they waited, once. A hop that resumes a substitute's own conversation gets the notice when
  that conversation was last told something else, so `told` is kept per engine conversation.
- `told` is updated when the turn that carried the notice settles without a failure, so a turn the
  engine never saw does not lose it.
- A compaction may leave out what the conversation was told. After one the gateway ran, or was asked for,
  the next turn tells it again. After one Claude Code ran by itself, its `SessionStart` hook is answered
  with the line, beside the board reminder. A compaction another engine runs by itself is not known of.
- A conversation that a command moves to a new id (`/clear`) begins empty, so its next turn tells it.
- A fresh engine conversation gets the section and no notice.
- With memory off there is no notice, as before the feature.
- A resumed conversation with nothing recorded for it (the session is from before the feature, memory was off, or the turn
  that told it failed) has the notice end with how to reach memory: the `memory` tool and, for a session whose tools don't
  include it (its process was started while memory was off), the HTTP API; the HTTP API alone where no hundredfold tools are
  attached. It stays on the one line. The reason in a notice is the section's, by rule.
- A scheduler run, which has only the calendar's tools, is told nothing.
- A board's name goes into a prompt, so there it is kept to one line of at most 32 characters, without markup, a cut one
  ending in "…". The API gives it whole. Other text an agent reads keeps it whole but on one line.
- A conversation that last heard memory was not available is told how to reach it in the notice that gives it back.
- A retry, or a fallback link, that takes up the conversation the turn itself started carries no notice unless the scope
  changed meanwhile: the section told it.
- A session that starts marked (dispatched on a private board's Todo, or a person's own agent) is told in
  its section and gets no notice.
