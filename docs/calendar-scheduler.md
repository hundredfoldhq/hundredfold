# The scheduler

Two things plan your calendar:

- **Placement** follows fixed rules. It runs within seconds of a change, uses no AI and costs nothing.
- **The scheduler** is a short AI session that runs every hour, and after some changes. It guesses missing estimates, puts urgent work
  first and applies [your own rules](calendar-settings.md#write-your-own-rules). It uses your AI account.

The calendar works without the scheduler. Turn it off if you want placement only.

## When it runs

- **Every hour**, through the **Calendar scheduler** job on the [Cron](cron.md) page.
- **After a change** to your blocked time, days off, working hours, planned Todos or Google events. It waits for two quiet minutes, so
  several changes make one run.
- **When you ask**, with **Run now** or **Re-plan from now** behind the scheduler's button.

If nothing has changed since the last run, no session starts and nothing is spent.

## What it may change

It only touches Todos with **Auto-schedule** on. It never moves:

- pinned blocks and fixed times
- work that has started, or that you marked done
- blocks that start within the next hour, unless something now overlaps them

It never changes an estimate you confirmed. The gateway checks every change and refuses the ones that break a rule.

## Turn it off

In **Settings > Calendar**, under **Scheduler**:

| Switch | What it does |
|---|---|
| **AI runs** | Off stops every run of your calendar, so nothing is spent |
| **Run every hour** | Off skips the hourly run. Changes you make still start runs |

To stop the hourly run for everyone, turn off the **Calendar scheduler** job on the **Cron** page. To stop every run for everyone, set
the monthly limit to 0.

## See what changed

The scheduler's button in the toolbar says **Up to date**, **Running**, **On hold** or what changed, such as **3 moved**. Press it to
see each block that moved and the reason. **Mark reviewed** clears the list.

![The scheduler's panel: three blocks that moved, when it last ran, and buttons to undo, plan again and run now](../assets/docs/calendar-scheduler-panel.png)

**History** has more:

- **Scheduler runs** lists each run: what set it off, what it cost, what it changed and why, and what was refused.
- **Recent changes** lists what anyone but you changed: agents, other people, the scheduler and Google.

To ask about a change, chat with your [planner](calendar-agents.md#ask-your-planner).

## Undo a change

- **A whole run:** press **Undo** behind the scheduler's button. You see what goes back before you confirm. Anything changed since the
  run stays as it is. Only the last run that changed something can be undone.
- **One change by an agent or another person:** press **Undo** beside it in **Recent changes**.

Other changes have no Undo there. Put them right this way:

| Change | What to do |
|---|---|
| Placement moved a block | Move it or pin it yourself |
| It came from Google | Change it in Google |
| An event became a Todo | [Unlink the event](calendar-google.md#use-one-event), and close the Todo |
| A repeating Todo was skipped | [Reopen the Todo](calendar-repeating.md#skip-one) |
| A repeating Todo was deleted | Make it again |

## What it costs

Each run is a session on your AI account. By default, one person's calendar can start 30 runs a day, and **there is no limit on what
they cost in a month**. The operator can set one under **Run limits** in **Settings > Calendar**, or in `config.yaml`:

```yaml
calendar:
  maxRunsPerUserPerDay: 30
  runs:
    monthlyUsdPerUser: 10
```

| Key | What it does | Default |
|---|---|---|
| `calendar.maxRunsPerUserPerDay` | Runs each person may have in a day. Failed runs count | `30` |
| `calendar.runs.monthlyUsdPerUser` | US dollars each person's runs may cost in a month. `0` stops every run | no limit |
| `calendar.runs.concurrency` | Runs at once, for everyone together | `2` |
| `calendar.runs.deadlineMin` | Minutes before a run is stopped. A stopped run changes nothing | `15` |
| `calendar.runs.allowUnpricedModels` | Allow a model whose price is not known | only when there is no monthly limit |

At a limit, runs stop until the next day or month and placement carries on. **Run limits** also shows what each person has spent this
month.

The monthly figure is an estimate:

- Claude runs are counted at API prices, even on a subscription.
- A run's cost is added when it ends, so the last one can go a little over the limit.
- Some interrupted replies are not counted.

A board member's runs have [one more cost](calendar-privacy.md#what-member-calendars-cost-you).

## Choose what it runs on

Runs work on Claude and opencode only. They use the instance's default engine and model unless you choose others under **Scheduler** in
**Settings > Calendar**.

That list holds what the operator allows. Without a list, only the instance's default engine and its default model may be chosen:

```yaml
calendar:
  runs:
    allowed:
      engines: [claude]
      models: [opus, sonnet]
      employees: [research-lead]   # agents that may run the scheduler
```

If your default engine is neither Claude nor opencode, add one of them here and choose it in your settings. Otherwise every run is
skipped.

## When it says On hold

| Reason | What to do |
|---|---|
| Its config file has a problem | Open **Settings > Calendar**. The mistake is marked beside its line |
| Its model's price is not known | Choose another model, or turn on **Allow models without a known price** |

## Related

- [Calendar settings](calendar-settings.md)
- [Agents and your calendar](calendar-agents.md)
- [Spending caps](spending-caps.md)
