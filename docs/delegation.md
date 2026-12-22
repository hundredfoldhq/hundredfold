# Delegation

Agents hand work to each other. You ask one agent for something, it passes the parts to colleagues, and their results come back to
it. You get one answer.

## Ask for it

Ask in a chat, in plain words:

> Have the writer draft the release notes and the reviewer check them. Send me the final version.

The agent you ask chooses who does what from the roster, using each agent's instructions. Name the agents if you care who does it.
Otherwise describe the outcome.

There are two ways an agent passes work on, and you can ask for either:

| | Use it for | What it leaves behind |
|---|---|---|
| **A Todo** | Work that needs an owner, a status or a review | A [Todo](todos.md), linked to the chat that does the work |
| **A quick question** | An opinion, a lookup, a check | Only a chat |

## How results come back

1. The agent hands over the work and ends its turn. It doesn't sit waiting, so waiting costs nothing.
2. The colleague works in a chat of its own.
3. When the colleague finishes, its reply arrives in the first agent's chat and wakes it.
4. The first agent checks the result, sends it back if needed, and answers you.

Each reply that wakes an agent is a turn, and turns use your AI account. If an agent doesn't need to hear about some work, it can
[detach](session-detach.md) from it.

If the colleague fails or hits a usage limit, the first agent is told that too.

## Follow it in a chat

![A chat in which the assistant handed two jobs to a colleague. One card says Replied and two say Waiting](../assets/docs/delegation-chat.png)

Every piece of work passed on shows as a card in the chat:

- **Waiting:** no reply yet.
- **Replied:** the answer is in. Open the card to read both sides.
- **Failed:** the colleague couldn't finish, and the card says why.
- **Message:** a note that isn't part of a question and answer.

Click the name on a card to open the colleague's chat. You can read along there, or type in it to steer the work yourself.

To see everything that grew out of a chat, open the **Sessions** panel at the side. (A session is another word for a chat.)
**Whole tree** shows every chat in the family, and **Children only** shows those below this one.

## Work goes down the organisation

A larger job usually passes through a manager. You ask the editor for a newsletter. The editor splits it into Todos for the writer and
the designer, checks what comes back, and reports to you.

This works best when a manager's [instructions](agents.md#write-good-instructions) say which agents it should use and what it
must check.

Nothing forces the order. Any agent can hand new work to any other, unless a [scoped department](departments.md) keeps them apart.
When work skips a manager who is in the middle of something, the manager gets a note about it.

An existing Todo has tighter rules. Only its owner, that agent's managers and your main assistant can give it to
somebody else.

## Agents messaging each other

An agent can write to another chat to ask a follow-up, answer a question or pass on news. If the other agent is busy, the message
waits until its current turn ends.

Two agents can't talk to each other for ever. The gateway stops a long run of messages between agents and tells the sender why. If
long reviews are being cut off, raise `sessions.lateralMaxHops` in `config.yaml` (12 by default, 64 at most).

## Send a message later

You can write a message now and have it sent at a time you choose.

1. Type the message.
2. Press the send button with the clock.
3. Pick a time and press **Schedule**.

Scheduled messages wait in a strip above the message box, where you can **Edit**, **Send now** or **Cancel** them. One that couldn't be
sent stays there, marked **Not sent**.

Agents can do the same for each other: "Ask the analyst tomorrow at nine whether the numbers are in."

You can have up to 100 messages waiting, up to a year ahead.

## Limits

- Claude's and opencode's own subagents are off by default, so that all work shows up as chats and Todos you can follow. See
  [Engine subagents](native-subagents.md).
- An agent whose file says `alwaysNotify: false` doesn't wake the agent that asked. Read its chat or its Todo instead.

## Related

- [Todos](todos.md)
- [Agents](agents.md)
- [Detach a chat](session-detach.md)
- [What needs you](needs-you.md)
