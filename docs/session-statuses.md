# What the chat dots mean

The dot on a chat in the sidebar tells you whether the agent is working, waiting, finished or stuck. Rest the pointer on it to
read the reason.

| Dot | What it means | What to do |
|---|---|---|
| Blue, pulsing | The agent is working | Nothing |
| Blue, still | Your message is waiting for something you typed in the [CLI view](cli-terminal.md) to finish | Nothing |
| Orange, pulsing | The agent has replied, but background work or another agent it asked is still going | Nothing |
| Orange, still | The agent is working but has shown nothing for 90 seconds or more. The tooltip says for how long | Look at the chat. Stop it if it is stuck |
| Yellow, still | The chat is [waiting](#when-a-chat-is-waiting) for a usage limit or another machine | Nothing. It carries on by itself |
| Red | The last message failed within the past day | Open the chat, read the error, and send the message again |
| Grey | There is a reply you haven't read | Read it |
| None | Nothing is happening and you have read everything | |

## When a chat is waiting

A waiting chat has not failed, and it is not waiting for you. An agent that needs your answer finishes its reply first, and
shows up in [Attention](needs-you.md) if it asked for a decision.

A chat waits for one of two things:

- **A usage limit.** Every place it could run is at its limit. The tooltip says when it resumes, such as "claude · sonnet usage
  limit, resumes Tue 22 Dec, 10:44". It tries again at that time. To have somewhere else to go, set a
  [fallback chain](fallback-chains.md).
- **Another machine.** The agent runs on a [remote host](remote-execution.md) that is asleep or still starting. If the host
  doesn't come up in time, the message fails and says so.

To try again at once, send a message.

If the limit is still in place, the chat goes back to waiting. If the engine gives no reset time, the chat tries again at
intervals and gives up in the end, and then it shows as failed.

## Stop a chat

While the agent is working, the send button becomes a stop button if the message box is empty. Press it, or right-click the
chat in the sidebar and select **Stop session**.

A waiting chat has **Stop session** in the same menu. Stopping it ends the wait, so it does not try again, and drops the messages
queued for it.

- The reply is cut short. What the agent had already done stays done.
- Background commands that the agent started end with it.
- The chat stays stopped until you send it a message, or the agent that started it does.
- Your conversation is kept. Send a message to carry on.

Two things can survive a stop. A command that the agent detached from its shell, for example with `nohup`, keeps running. So
does something you typed yourself in the CLI view.

If the gateway restarts while agents are working, it picks up to ten of their chats up again by itself. Send a message to any
other chat that was cut off.

## Related

- [Chats](chats.md)
- [Stalled work](stalled-work.md)
- [Fallback chains](fallback-chains.md)
- For contributors: [how it works](internals/session-statuses.md)
