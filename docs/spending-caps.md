# Spending caps

A spending cap stops an agent from starting new work once it has cost a set amount in a calendar month. Use one for an agent
that works unattended.

A cap can count only what has a known price. Treat it as a brake, not a guarantee: your bill can be higher.

## Cap an agent

There is no screen for this. In `config.yaml`, give the agent's `name` and an amount in US dollars:

```yaml
budgets:
  employees:
    research-lead: 25
    writer: 10.50
```

An agent that isn't listed has no cap. Neither does one set to `0`.

The month starts on the 1st, in the gateway's time zone. All the agent's chats count, including ones you have since deleted.

## What happens at the cap

The agent's next message gets this answer instead of a reply:

> Budget limit exceeded for agent "research-lead". Session blocked.

This applies wherever the message came from: you, a Todo, a cron job or another agent. A reply that is already running
finishes, so the month can end a little over the cap.

To let the agent carry on, raise the amount or remove the line. Otherwise it can work again on the 1st.

## What does not count

- **Replies with no known cost.** This happens when an engine reports no cost and its model has no known price, or when a
  [remote machine](remote-execution.md) could not be read after the reply. The gateway's log warns once a month for each capped
  agent this happens to.
- **What you pay by subscription.** Claude is counted at API prices, whatever you pay, so the cap is an estimate.

To see what an agent has cost, choose it in the **Agent** filter on [Statistics](statistics.md).

## Limit what other people spend

These limits apply to people who share your instance. They are separate from the caps on your own agents.

### Board members' agents

A board member's own agents don't run until an owner allows them. Go to **Settings > People** and press **Agents**
beside the person. Enter a **Monthly limit, in dollars**, choose the engines and models they may use, and press **Allow their
agents**.

- Their chats, their Todo work and their scheduler runs count together.
- `0` stops them.
- Only models with a known price can be chosen.
- If a reply still comes back with no known cost, all their agents stop until the next month, or until an owner saves the limit
  again.

See [Private boards](private-boards.md).

### Calendar scheduler runs

The calendar's [scheduler](calendar-scheduler.md) can have a monthly limit for each person:

```yaml
calendar:
  runs:
    monthlyUsdPerUser: 10
```

There is no limit until you set one. You can also set it in **Settings > Calendar**, under **Run limits**.

## Related

- [Statistics](statistics.md)
- [Usage limits](usage-limits.md)
- [Private boards](private-boards.md)
- [Configuration](configuration.md)
