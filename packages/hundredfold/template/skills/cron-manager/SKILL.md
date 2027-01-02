---
name: cron-manager
description: Create, edit, delete, enable, disable, and inspect scheduled cron jobs
---

# Cron Manager Skill

Use this skill for scheduled prompts. Jobs live in `$HUNDREDFOLD_HOME/cron/jobs.json`; `$HUNDREDFOLD_HOME` defaults to `~/.hundredfold`. The gateway validates and hot-reloads this array.

Use `list_cron_jobs` for current definitions and `get_cron_run_history` for execution evidence. Mutations currently use a narrow filesystem edit: preserve unrelated jobs, validate the complete JSON array, and let the watcher reload it.

## Job shape

```json
{
  "id": "unique-id",
  "name": "weekday-summary",
  "enabled": true,
  "schedule": "0 9 * * 1-5",
  "timezone": "UTC",
  "engine": "claude",
  "model": "sonnet",
  "employee": "coo-name",
  "prompt": "Review the latest activity and return a concise summary.",
  "delivery": { "connector": "slack", "channel": "#updates" }
}
```

- `id` and `name` must be unique; use a stable id.
- `schedule` is a five-field cron expression; `timezone` is an IANA timezone.
- `engine` is one of claude, codex, antigravity, grok, pi, hermes, opencode, musecode.
- `model` is optional and must be supported by the selected engine.
- `employee` and `delivery` are optional; `prompt` is required, except on an `action` job.
- `todo` is optional. A job with a prompt makes a Todo for each run; `"todo": false` makes none (the run history and the chat remain), which suits a chore nobody needs a Todo for. Only `true` or `false` are valid. Never name a person's own agent on a job: it is refused (`409 personal_employee`); use a repeating Todo in their personal department.
- `runIfMissed` is optional and off by default. `true` runs the job late when a scheduled time was missed (gateway stopped or upgrading, host asleep or off). Offer it when the user says a job must not be skipped. It runs once for the newest missed time. A run that started is not repeated, even if it failed. A restart resumes up to 10 of the chats it cut off, cron runs and others together; a run beyond that, or any run with `gateway.resumeInterruptedSessions: false`, is neither resumed nor run again. A new, re-enabled or rescheduled job does not make up earlier times, a disabled job never catches up, and **Run now** does not count as the scheduled run. With a `timezone`, a time skipped by the clocks going forward is not run, and one repeated when they go back runs once.
- `runEveryMissed: true` (with `runIfMissed`) runs each missed time instead, oldest first, one run at a time, including times that come due while a run is still going. Offer it when every occurrence matters, and say that a long backlog is many runs (up to 1,440 for each day missed, for a job that runs every minute); turning the job off drops what is left.
- `missedMaxAgeDays` (with `runIfMissed`) is how old a missed time may be and still run: a whole number from 1 to 366, 31 when left out.

## Built-in action jobs

A job with `"action": "board-walk"` runs the board walk in the gateway instead of sending a prompt. Every installation ships one, `board-walk`, which is when the walk runs; its rules stay in `$HUNDREDFOLD_HOME/board-walk.md`. Its `prompt` is empty. It reads its runner fields: `engine`, `model`, `employee` and `effortLevel`, where set, override the same keys in `board-walk.md` and are validated on save — the engine must be one whose tools the gateway can clamp to the walk's own (`claude` or `opencode`), and a `model` must belong to its engine (plus `claude`'s and `codex`'s own configured model). `delivery` is not used. The other built-in job, `"action": "calendar"`, reads `engine`, `model` and `effortLevel` but not `employee`.

- Run it now, change its `schedule` or `timezone`, or toggle `enabled` like any job. The timezone is also the zone the walk reads "local time" in.
- To stop the walk, disable the job. Deleting it is permanent: the gateway does not re-create it, and the walk then runs only when started by hand.
- Never add a second job with the same `action`, or change a job's `action`: the gateway refuses both, and skips a hand-edited duplicate.

## Operations

- Create: collect the schedule, timezone, prompt, engine/model, agent, and delivery; explain that omitted delivery means logged output only; default new jobs to enabled.
- Edit or toggle: identify one job by id or unique name, change only requested fields, and report the new state.
- Delete: show the matched job and get confirmation before removal.
- List or diagnose: prefer the read tools; include schedule, timezone, engine, agent, delivery, latest status, and relevant error evidence.

Validate cron syntax, timezone, engine/model compatibility, connector target, agent existence, unique ids/names, and JSON before saving. If the file is malformed, stop and report the repair needed; never silently replace it with an empty array.

## Delivery ownership

Analytical, reporting, or decision-informing jobs with delivery should target the COO. The COO delegates, reviews, filters noise, and produces the final deliverable. Direct agent delivery is reserved for simple, no-review output such as a health signal.

After any mutation, re-read with `list_cron_jobs` and report what changed. Use `get_cron_run_history` when the user asks whether the job actually ran.
