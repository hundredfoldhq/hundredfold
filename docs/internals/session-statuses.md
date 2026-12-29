# Session statuses

Contributor notes. For how to use this, see [What the chat dots mean](../session-statuses.md).

Every session has one stored `status` — `Session["status"]` in `packages/hundredfold/src/shared/types.ts` — with five values: `idle`, `running`, `error`, `waiting` and `interrupted`. The session list, the session API, the MCP session tools and the web UI report it, with one exception: a retry against a limit that is still up is stored `running` but reported `waiting` until it shows output (see below).

## The five statuses

| Status | What it means | Who sets it | In the web UI |
|---|---|---|---|
| `running` | A turn is in flight. | The turn path when it starts a turn, including a usage-limit retry (reported as `waiting` until the retry streams output, see below). | Blue pulsing dot (a pane tab's working dot is green). |
| `waiting` | Paused: not working, not failed, and not waiting for a person. | The usage-limit wait (`sessions/rate-limit-handler.ts`) or the remote-host gate (`sessions/turn/remote-ready.ts`). | Amber still dot. |
| `error` | The last attempt failed. | The turn path when an engine fails. | Red dot for 24 hours after the last activity, then none. |
| `idle` | Nothing is in flight. | The turn path when a turn settles. | No status dot (an unread idle chat shows the neutral unread dot). |
| `interrupted` | A turn was stopped rather than finished. | Stop, reset, and the restart that interrupted a turn. | No status dot. |

## Stopping a session

A stop (`POST /api/sessions/:id/stop`, the `stop_session` tool) holds a session stopped until its owner or the operator messages it, whatever its status was. A running turn is cut short and the session reads `interrupted`; a session stopped while idle keeps `idle`. Either way it reports `stopped: true`.

It also ends the session's Claude Code process, idle or not. That process stays up between turns, and a background command or Monitor that reports in it opens a turn no message asked for. Those tasks are told to end with it, which takes a moment, longer on a busy host: the reply lists them as `endingBackgroundTasks`, and the session's next turn is told about them.

Two things can outlive a stop:

- **A command the session detached from its shell** (`nohup`, `setsid`). The engine does not track it, so the reply cannot name it. It cannot wake the session, but check for one before reusing its worktree.
- **A turn the operator typed into the terminal.** A stop does not cut it off, so its process stays up: the reply says `processLeftRunning: true` and lists the tasks in it as `runningBackgroundTasks`. Stop the session again once that turn ends. With no message waiting behind it, a typed turn that has shown nothing for 30 seconds no longer counts and the process ends.

## Waiting

A session is `waiting` for one of two reasons.

- **A usage limit.** The engine reported a limit and no fallback chain entry could serve the turn, so the session sleeps until the limit's reset time and retries on its own engine. When the limit names no reset time it retries on a back-off instead. `lastError` reads like `Claude usage limit — resumes <ISO time>` or `Claude usage limit — waiting for reset`; when the chain ran out it names the own target (`claude · work · opus usage limit, resumes Sat, 24 Oct, 16:00`, the time in the gateway's local time), and a stand-in that was skipped adds `; <reason>`. While it waits, `lastActivity` is refreshed every 60 seconds, so the session never reads as abandoned. See [fallback chains](fallback-chains.md).
- **A remote host that is not ready.** A remote agent's turn waits for the host to wake, or for its instance-home mount to appear, and `lastError` says which: `<host> is offline — waking it`, `<host> is offline — waiting for it`, or `<host> is up — waiting for the instance-home mount`. See [remote execution](remote-execution.md#when-the-host-is-off).

The chat sidebar, the chat title bar, the mobile session rows, the pane tabs and the search results paint the wait as an amber, still dot — not the blue of a working session and not the red of a failure. The sidebar, title bar and mobile rows put `lastError`, and with it the resume time, in the dot's tooltip; a pane tab's tooltip is just the word "waiting". On a Todo's page the session list, the session tree and the status chip show the session as waiting in amber rather than working in blue.

`waiting` never means "waiting for a person": a turn that needs an answer ends and the session goes `idle`. This status is only the machine-side wait, which is why a new message, a stop or the limit passing are all it takes to end one.

### A retry that has shown no output is still a wait

Each time the wait is up the gateway retries the turn on the limited engine. While the limit is still up that retry can hang for many minutes before it fails, so its stored status is `running` (stopping the session must still reach the engine) but the session is *reported* as `waiting` — by the API, the MCP tools and the UI alike — until the retry streams its first text or tool output. Only then does it read `running`, and clients are told when it flips. A retry that thinks for a while before its first text or tool call, or that only reports status, stays `waiting` for that stretch. If the retry fails with the limit still in place the session goes back to a plain `waiting`.

### How the wait ends

- **The limit lifts.** The retry runs; the session keeps reading `waiting` until that retry streams its first text or tool output, then it reads `running`.
- **A substitute's window ends.** A session parked on a stand-in Claude account goes back to its own account and engine at the window's end (`sessions/rate-limit-handback.ts`).
- **A new message arrives.** Sending a message is an explicit "retry now": the session goes to `idle`, which unwinds the wait, and the message runs at once. Child-completion notifications do not do this.
- **The remote host comes up.** The turn starts and the session reads `running` again (`sessions/turn/remote-ready.ts`). If the host does not come up in time, that turn fails.
- **The session is stopped.** Stop ends the wait and leaves the session `interrupted`, recoverable; a follow-up message resumes it.
- **The wait gives up.** A limit that never names a reset is retried at most 12 times, and a wait on the session's own target has a deadline (30 minutes after a stated reset, six hours when none is stated). When either runs out the turn settles as failed (`error`).

### It is not a stall and not a failure

`waiting` is live. These readers count it as in flight, so a paused session is never taken for a stalled, dead or failed one:

- the quiet-Todo nudge (`work-items/quiet-watch.ts`);
- the Todo reconciler, which leaves a Todo with a waiting session in `executing` (`work-items/reconcile.ts`);
- the open-delegation check behind child-settle wake-ups (`work-items/open-delegations.ts`);
- the board walk and the Todo Dispatcher.

### Reading it over the API

`GET /api/sessions` (the recent-per-group list; add `?limit=0` for every session) and `GET /api/sessions/:id` (one session) both return `status` and `lastError` on each row:

```json
{ "id": "…", "status": "waiting", "lastError": "Claude usage limit — resumes 2026-10-24T16:00:00.000Z" }
```

A usage-limit wait refreshes `lastActivity` every 60 seconds, which is how the row stays visibly alive in a list sorted by activity.

### Reading it over MCP

- `search_sessions { "status": "waiting" }` lists the sessions paused on a wait; `status` takes any of the five values. It returns the compact row (id, title, employee, engine, status, lastActivity, parent session), so read the reason with `read_session`.
- `read_session { "sessionId": "…" }` returns `status`, `lastError` and a next-step `hint` — for a waiting session, "Waiting on limit. Next: no action."
- `list_sessions` returns `status` on each row but takes no status filter.
