# Account boost

A boost sends every new chat to one Claude account for a few hours. Use it when an account is about to reset and still has
allowance that you would otherwise lose.

Your fallback chains and agents stay as they are, and apply again when the boost ends. A boost works for Claude accounts on the
gateway's own machine. You need at least one [named account](accounts.md) for it to be useful.

## Start a boost

1. Open **Settings > Engines** and scroll to **Engine Fallbacks**, or open the **Engines** page.
2. Find the account. Its card shows how much of its allowance is left and when it resets.
3. Press **Boost**.
4. Choose when it ends: when the account's usage window resets, or **another time**.
5. Press **Start boost**.

A banner on both pages says which account is boosted and until when. Only one account can be boosted at a time. To change it,
press **Boost this one instead** on another card.

To end it early, press **Stop boost**.

## What moves and what doesn't

These start on the boosted account while the boost is on:

- new chats, including those that agents start for each other
- work started from a Todo
- cron jobs
- conversations from Slack, Telegram and other [connectors](connectors.md)

An agent that normally runs on another engine moves to Claude too.

These do not move:

- chats that already exist
- a chat where you chose the engine, model or account yourself
- an agent on [another machine](remote-execution.md)
- an agent with `cliFlags` written for another engine

If the boosted account reaches its limit, the banner says **Boost paused** and new chats start where they normally would. A
chat already on that account follows its [fallback chain](fallback-chains.md).

## Limits

- An account that is at its limit can't be boosted.
- If no reset time is known yet, you have to choose an end time.
- opencode accounts, and Claude accounts on another machine, can't be boosted.

## Related

- [Accounts](accounts.md)
- [Usage limits](usage-limits.md)
- [Fallback chains](fallback-chains.md)
