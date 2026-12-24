# Heartbeats

A heartbeat is a reminder that a chat sets for itself. An agent waiting for a long build or a slow reply can wake itself every ten
minutes to check, instead of stopping and being forgotten.

Use a heartbeat to follow up on work a chat is already doing. For work that starts fresh each time, use a [cron job](cron.md).

## Ask for one

Ask in the chat. Say how often, what to check, and when to stop:

> Check the deployment every 10 minutes and tell me when it finishes. Give up after two hours.

The agent sets the heartbeat. Each time it is due, the agent's own reminder arrives in the chat, marked with ⏰, and it takes a turn.

Every one of those turns uses the model, so ask for the longest interval that still helps. An agent can also set a heartbeat
without being asked.

## See what is set

Ask the agent to list its heartbeats. If the chat also has work running in the background, select the status line by the message box.
Its **Waiting on** list shows each reminder, how often it repeats and when it is next due.

## How a heartbeat stops

- The agent stops it, which is what you want when the work is done. Ask it to if it hasn't.
- It reaches the number of times or the end time it was given.
- You delete the chat.

Stopping a chat holds its heartbeats. They carry on if you start the chat again, so ask the agent to stop them if you want them
gone for good.

Give a heartbeat an end. One set with no limit repeats until something above stops it.

## Reminders Hundredfold sets

When an agent hands work to others, Hundredfold sets an hourly reminder on its chat to check on them. It goes away when that work
has finished.

## Limits

- The shortest interval is one minute.
- A chat can hold five heartbeats at once.
- An agent can set them only for its own chat.
- If a chat can't run, for example at a usage limit, missed reminders don't pile up. One is waiting when it can.
- An agent needs the [company tools](mcp.md) to set one.

## Related

- [Cron jobs](cron.md)
- [Delegation](delegation.md)
- [What the chat dots mean](session-statuses.md)
