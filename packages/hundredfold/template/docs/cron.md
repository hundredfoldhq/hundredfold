# Cron

Cron jobs are simple scheduled prompts stored in `$HUNDREDFOLD_HOME/cron/jobs.json`. The gateway validates and hot-reloads the array. Use `skills/cron-manager/SKILL.md` for creation, mutation, validation, delivery, and run-history procedure.

## Job contract

```typescript
interface CronJob {
  id: string;
  name: string;
  enabled: boolean;
  schedule: string;
  timezone?: string;
  engine?: string;
  model?: string;
  effortLevel?: string;
  employee?: string;
  todo?: boolean;
  runIfMissed?: boolean;
  runEveryMissed?: boolean;
  missedMaxAgeDays?: number;
  prompt: string;
  delivery?: { connector: string; channel: string };
  action?: "board-walk" | "calendar";
}
```

`delivery.connector` is a connector instance id, for example `slack` or `slack-support`.

`todo` says whether each run keeps a Todo. A job with a prompt makes a Todo every time it runs, closed by itself when the run succeeds; leaving `todo` out, or `true`, keeps that. `"todo": false` makes none, which suits a chore nobody needs a Todo for: the run history and the chat of each run remain. A job that has no `todo` is unchanged by this field, and so is every job that was already there. A `todo` that is neither `true` nor `false` (written by hand, say `"false"`) is refused when saved through the API, and in the file it skips that one job, with the reason in the log and in the Cron list; the other jobs are not held up.

A cron job cannot run as a person's own agent (one in a personal department): its prompt is in this file, which every agent can read, and its Todo is the company's. Saving one through the API is refused with `409 personal_employee`, and a job in the file that names one does not run. To repeat work for a person's own agent, use a repeating Todo in their personal department, which starts them as theirs.

`runIfMissed` runs a job late when a scheduled time was missed (gateway stopped, restarting or upgrading; host asleep or off). It is off by default; without it the job waits for its next time. Offer it when a user says a job must not be skipped. However many times were missed, the job runs once, for the newest. With `runEveryMissed` also on, each missed time is run instead, oldest first: only one scheduled run of the job goes at a time, the next starts when it ends (within a minute after a failure, and the failed time is not retried), and turning the job off or changing its schedule drops the rest (turning only `runEveryMissed` off makes them up with one run). Nothing but the age limit bounds the number of runs: a job that runs every minute can queue 1,440 for each day missed. A time older than `missedMaxAgeDays` (a whole number from 1 to 366, 31 when left out) is not run, and raising it does not bring back a time that was already too old. A run that started is not repeated, even if it failed. A restart resumes up to 10 of the chats it cut off, cron runs and others together; a run beyond that, or any run with `gateway.resumeInterruptedSessions: false`, is neither resumed nor run again. A new, re-enabled or rescheduled job does not make up earlier times, a disabled job never catches up, and **Run now** does not count as the scheduled run. With a `timezone`, a time skipped by the clocks going forward is not run, and a time repeated when they go back runs once. A catch-up run in the history has `catchUp: { scheduledFor, missed }`.

The Cron list also shows the repeating Todos that start an agent (`GET /api/cron/series`, and in the result of `list_cron_jobs`), each with its next time. They are the calendar's, not jobs, and are not changed here: each opens its own editor. A reader is listed only the ones it may read, so a person's own repeating Todos are theirs alone, and one in a private department is listed to that department's members.

`action` makes the job run a built-in gateway action instead of a prompt. The shipped `board-walk` job (`"action": "board-walk"`) is when the board walk runs: run it now, reschedule it or disable it like any job; its rules stay in `board-walk.md`. An action job has an empty `prompt`, mints no Todo per fire, and records each fire in its run history. Each action runs from one job only. The other built-in job, `calendar` (`"action": "calendar"`), is the calendar's hourly scheduler. Deleting the `board-walk` job is permanent (it is not re-created), so disable it to stop the walk.

Both actions read their job's runner fields. The board walk's `employee`, `engine`, `model` and `effortLevel`, where set, override the same keys in `board-walk.md` (which supplies them otherwise); unset on both, the defaults are `employee: assistant`, `engine: claude`, `model: sonnet`. The walk's turn can only run on an engine whose tools the gateway can clamp to the walk's own (`claude` or `opencode`), so its `engine`/`model` are validated on save like a session's pair. The calendar job's `engine`, `model` and `effortLevel`, where set, override everybody's own scheduler settings; its `employee` is not read. `delivery` is not used by an action job.

`schedule` uses standard five-field cron syntax. `timezone` is an IANA timezone; when omitted, the system timezone applies. Engine values are claude, codex, antigravity, grok, pi, hermes, opencode, musecode. A model override must be supported by its engine.

## Delivery ownership

Analytical, reporting, or decision-informing output should target the COO. The COO delegates specialist work, reviews it, and produces the final deliverable. Direct agent delivery is reserved for simple output that does not need review.

Use the cron read tools for current definitions and run evidence. Local run logs are implementation detail, not the normal operating surface.
