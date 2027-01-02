# Cron jobs

A cron job sends a prompt to an agent on a schedule: a digest every morning, a dependency check every Monday. Each run is an
ordinary chat you can open and read afterwards.

Use a cron job for work that belongs to the company and repeats. For work that belongs in your own week, such as a report
you write on Fridays, use a [repeating Todo](calendar-repeating.md) instead. If an agent needs to check on something it is
already working on, it can set itself a [heartbeat](heartbeats.md).

## Create a job

Ask an agent in a chat. Say what to do, when, and who should do it:

> Every weekday at 9, have the research lead summarise yesterday's Todos in five lines and post it to #updates in Slack.

The agent writes the job, and it appears on the **Cron** page straight away. There is no form for making one.

You can also write it yourself in `~/.hundredfold/cron/jobs.json`, which holds a list of jobs. The gateway picks up the change
when you save the file.

```json
[
  {
    "id": "morning-digest",
    "name": "Morning digest",
    "enabled": true,
    "schedule": "0 9 * * 1-5",
    "timezone": "Europe/London",
    "employee": "research-lead",
    "prompt": "Summarise yesterday's Todos in five lines.",
    "delivery": { "connector": "slack", "channel": "#updates" }
  }
]
```

| Field | What it does |
|---|---|
| `id` | A short name for the file and for commands. Each job needs its own |
| `name` | The name shown on the Cron page |
| `enabled` | `false` pauses the job and keeps it |
| `schedule` | Five-field cron syntax: minute, hour, day of month, month, day of week |
| `timezone` | A zone name such as `Europe/London`. Without one, the host's time zone applies |
| `employee` | The agent that does the work. Without one, it goes to your main assistant |
| `engine`, `model`, `effortLevel` | Override the agent's own settings for this job |
| `prompt` | What to send |
| `delivery` | Where to post the reply: the name of a [connector](connectors.md) and a channel. Without it, the reply stays in the run's chat |
| `todo` | `false` stops the job making a Todo for each run |
| `runIfMissed` | `true` runs the job late when a scheduled time is missed. Off by default. See [Missed times](#missed-times) |
| `runEveryMissed` | With `runIfMissed`: `true` runs every missed time, one after another, instead of the newest alone |
| `missedMaxAgeDays` | With `runIfMissed`: a missed time older than this many days is not run. A whole number from 1 to 366, 31 by default |

If you leave out `delivery`, the job uses `cron.defaultDelivery` from `config.yaml` when that is set.

## Manage your jobs

Open **Cron**. The **Jobs** tab lists every job by agent, with its next run. The **Week** tab lays the runs out over the week.

- Use the switch beside a job to pause it or turn it back on.
- Open a job to see its schedule, its next run and its run history. Select a run to open its chat.
- On a job's page, turn on **Run late if a scheduled time is missed** for work that must not be skipped. Two more settings then
  appear: **Run every missed time, one at a time**, and how old a missed time may be.
- Press **Run now** to run it immediately. The schedule does not change.
- To change the prompt or the schedule, ask an agent or edit the file.

From a connected chat app, `/cron list`, `/cron run <name>`, `/cron enable <name>` and `/cron disable <name>` do the same.

## Missed times

A time can be missed because the gateway was stopped, restarting or upgrading, or the host was asleep or off. By default the job
waits for its next time. With `runIfMissed` on, it runs late, as soon as the scheduler can run it, and the run history marks that
run as a catch-up with the time it was for.

- However many times were missed, the job runs once, for the newest, unless `runEveryMissed` is on.
- A missed time older than 31 days is not run. Set `missedMaxAgeDays` to change that for a job. Raising it does not bring back a
  time that was already too old.
- A run that started is not repeated, even if it failed. If a restart cuts it off, the gateway resumes its chat instead.
- A restart resumes up to 10 chats, cron runs and others together. A run beyond that is neither resumed nor run again. The same
  goes for any run when `gateway.resumeInterruptedSessions` is `false`.
- A new, re-enabled or rescheduled job does not make up earlier times. A disabled job never catches up.
- If you edit `jobs.json` while the gateway is stopped, it sees only the file as it is at the next start. A job you turned off and on
  again in between still catches up.
- **Run now** does not count as the scheduled run.
- With a `timezone`, a time skipped by the clocks going forward is not run, and a time repeated when they go back runs once.

### Run every missed time

With `runEveryMissed` also on, each missed time gets its own run, oldest first, until the job has caught up.

- Only one scheduled run of the job goes at a time. A time that comes due while a run is still going waits for it, on an ordinary
  day too.
- The next run starts when the one before it ends. After a run that failed, it starts within a minute, for the next time: the
  failed one is not tried again.
- The age limit still applies, so a long backlog of slow runs can lose its oldest times.
- There is no limit on the number of runs other than the age limit. A job that runs every minute can queue 1,440 for each day
  missed, each with its own chat, Todo and reply.
- To drop what is left, turn the job off or change its schedule. Turning only `runEveryMissed` off makes up what is left with one
  run, for the newest.

## Todos for each run

A job makes a [Todo](todos.md) each time it runs, and the Todo closes itself when the run succeeds. For a chore nobody needs to
track, open the job and turn off **Keep a Todo for each run**. The run history and the chats stay.

No job keeps a Todo while the default department for new Todos is [dedicated](departments.md), because a job can't work on
that department's Todos. It still runs.

## Hear about failures

Name a connector and a channel in `config.yaml`, and the gateway posts there when a run fails:

```yaml
cron:
  alertConnector: slack
  alertChannel: "#alerts"
  alertThresholdMs: 300000   # also warn when a run takes longer than 5 minutes
```

The warning about slow runs is sent only when `alertThresholdMs` is set.

## The jobs that come with Hundredfold

**Board walk** runs every hour and starts work that is ready. See [Auto-Dispatch](auto-dispatch.md). To stop it, turn the job off.
If you delete it, it does not come back.

**Calendar scheduler** is listed from the start, switched off. It switches on the first time somebody turns on their calendar. See
[The scheduler](calendar-scheduler.md).

## Limits

- A run that was due while the gateway was stopped is not made up later, unless the job has [`runIfMissed`](#missed-times) on.
- A cron job cannot use an agent that belongs to a [personal board](private-boards.md). Use a repeating Todo on that board.
- It also cannot use an agent in a [scoped department](departments.md).

## Related

- [Repeating Todos](calendar-repeating.md)
- [Heartbeats](heartbeats.md)
- [Connectors](connectors.md)
- [Alerts](alerts.md)
