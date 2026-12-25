# Auto-Dispatch

Auto-Dispatch looks at your board every hour. It works out which Todos are ready, and starts some of them when your AI account
has usage left that would otherwise expire unused.

It is on by default. Each hourly check that finds open Todos uses one turn of your AI account, on Claude's Sonnet model unless you
change it. When there are no open Todos, it uses nothing.

The hourly check is called the **board walk** in the app.

## What it does

On each check it reads the open Todos one at a time and can:

- **start** a Todo in **To do** that is ready, which hands it to its agent as **Dispatch** would;
- **release** a blocked Todo whose wait is over, by moving it back to **To do**;
- **park** a Todo that says "not before the 10th" until that date;
- **flag** a stuck Todo with a comment, once.

It leaves a comment on every Todo it releases, parks or flags, giving the reason.

It never touches:

- Todos on [private boards](private-boards.md);
- Todos assigned to you, apart from flagging one that is stuck;
- Todos with **Auto-dispatch** off, or whose start date hasn't come. It never starts these.

## When it starts work

The rules that come with Hundredfold are careful. In short:

| Situation | Starts work when |
|---|---|
| Overnight, 01:00 to 06:00 | Under 85% of your Claude limits is used and one of them resets soon |
| Daytime, and you are away | Under 50% of the five-hour limit and 75% of the weekly one is used, and one resets soon |
| You are working | Under 20% of the five-hour limit and 60% of the weekly one is used, and one is about to reset |

Not every Claude plan has a five-hour limit. On one that has only weekly limits, the five-hour figures don't apply: work starts
only as the weekly limit is about to reset, and the counts below are per five hours.

It starts at most one Todo in each check on each account, highest priority first, and none while that account is already
working on something. In each five-hour window it starts at most three on an account overnight, two in the daytime, and one while
you are working. If it can't read your usage, it starts nothing, apart from an occasional single start on an extra
Claude account that has no reading.

These rules measure Claude's limits. If you don't use Claude, rewrite them, or turn Auto-Dispatch off.

## See what it did

Open **Auto-Dispatch**. The page shows when the last check ran and when the next one is due, what it started, and what it thinks needs a
person. **Recent ticks** lists the latest checks, with every Todo they touched and why. Below that is a graph of your
Claude usage.

If a Todo wasn't started and you expected it to be, the reason is in the latest entry there.

## Write your own rules

The rules are a file in plain English, `~/.hundredfold/board-walk.md`. Edit it and the next check follows it. Upgrades never
overwrite it.

It has a section for each thing it does: **Gates**, **Release**, **Park plain date gates**, **Flag stuck Todos**, **Comments** and **Dispatch**.
Change the wording, or add to **Your own rules** at the end:

```markdown
## Your own rules

- Never start anything between 09:00 and 17:00 on weekdays.
- Todos labelled "website" can start at any time.
- Leave Todos in the Research department for me to start.
```

If you delete a section, the built-in version of it applies again. To stop a behaviour, use a switch.

### Settings at the top of the file

```yaml
---
employee: assistant
engine: claude
model: sonnet
effortLevel: ""
actions:
  release: true
  park: true
  flagStuck: true
  dispatch: true
  comment: true
---
```

| Key | What it does |
|---|---|
| `employee` | The agent that runs the check |
| `engine` | `claude` or `opencode`. No other engine can run it |
| `model`, `effortLevel` | The model and effort for the check |
| `actions` | Set one to `false` and the gateway refuses it, whatever the rules say |

A model reads your written rules, so treat them as instructions. The `actions` switches are certain.

If the file has a mistake in it, nothing runs. The Auto-Dispatch page says what is wrong.

## Turn it off

- **For one Todo:** turn off **Auto-dispatch** on its page, or right-click its card and choose **Turn auto-dispatch off**.
- **Only the starting of work:** set `dispatch: false` under `actions`. It still releases, parks and flags.
- **Completely:** open **Cron** and switch off the **Board walk** job.

If you delete the job, it doesn't come back.

To check less often, change the job's `schedule` in `~/.hundredfold/cron/jobs.json`. For example, `0 */4 * * *` is every four
hours. See [Cron jobs](cron.md).

## Related

- [Todos](todos.md#start-an-agent-on-it)
- [Usage limits](usage-limits.md)
- [Stalled work](stalled-work.md)
- For contributors: [how it works](internals/auto-dispatch.md)
