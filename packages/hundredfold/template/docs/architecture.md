# Architecture

{{portalName}} runs as a single Node.js process acting as a gateway between external connectors and AI engines.

## Components

```
┌─────────────────────────────────────────────────┐
│              {{portalName}} Gateway                │
│                                                  │
│  ┌───────────┐  ┌────────────┐  ┌────────────┐  │
│  │ HTTP Server│  │ WebSocket  │  │   Cron     │  │
│  │ REST + UI  │  │  Server    │  │ Scheduler  │  │
│  └─────┬─────┘  └─────┬──────┘  └─────┬──────┘  │
│        │               │               │         │
│  ┌─────┴───────────────┴───────────────┴──────┐  │
│  │            Session Manager                  │  │
│  │  Routes messages, manages engine lifecycle  │  │
│  └─────────────────┬──────────────────────────┘  │
│                    │                              │
│  ┌─────────────────┴──────────────────────────┐  │
│  │              Engine Adapters                │  │
│  └────────────────────────────────────────────┘  │
│                                                  │
│  ┌────────────┐  ┌────────────┐  ┌───────────┐  │
│  │ Connector  │  │   File     │  │  SQLite   │  │
│  │  System    │  │  Watcher   │  │  Registry │  │
│  └────────────┘  └────────────┘  └───────────┘  │
└─────────────────────────────────────────────────┘
```

### HTTP Server
REST API for session management, configuration, and health checks. Also serves the static web UI.

### WebSocket Server
Pushes live events (session updates, engine output, cron results) to connected clients.

### Session Manager
Central router. Receives messages from connectors, resolves the target agent and engine, creates or reuses sessions, and delivers responses back through the originating connector.

### Engine Abstraction
Uniform adapters support the canonical engines: claude, codex, antigravity, grok, pi, hermes, opencode, musecode. Each adapter owns its engine-specific session and tool integration while the gateway keeps routing uniform.

### Accounts
An account is an engine plus the login it runs as. Claude has one per login: the gateway's own profile (`claude`), each local named profile (`claude:<key>`) and each remote host's login (`claude@<user>@<host>`). Every other engine has one. Usage limits, engine health, the usage history, the rate-limit backoff, fallback chains (`engines.<engine>.fallback`, and `engines.claude.accounts.<name>.fallback` for a declared Claude account), the Engines page and the board walk all work per account, so one account at its limit holds back only its own sessions. With a single Claude account all of this reads exactly as one engine did. See `docs/org.md`, "Claude accounts".

### Connector System
Modular adapters that implement a standard interface. Each connector translates between its platform's message format and {{portalName}}'s internal message format. See `connectors.md`.

### Cron Scheduler
Uses `node-cron` to run scheduled AI jobs. Watches `cron/jobs.json` for hot-reload. See `cron.md`.

### File Watcher
Polls `config.yaml` and `cron/jobs.json` by path and uses `chokidar` to watch the directories in `~/.hundredfold/`, then triggers the appropriate reloads:
- `config.yaml` changes → re-read the configuration in memory (see `self-modification.md` for what a reload does not apply)
- `cron/jobs.json` changes → reschedule cron jobs
- `org/` changes → rebuild agent registry
- `skills/` (top level only) → a skill folder added or removed re-syncs the `.claude/skills/` and `.agents/skills/` links and notifies clients
- `apps/` → rebuild the custom apps that changed

### SQLite Session Registry
Stores session metadata (id, engine, agent, connector source, timestamps) in `sessions/registry.db`.

### Restart record
A gateway restart interrupts every running session. The outgoing gateway marks each one `interrupted`, and the next boot nudges each of them to continue (up to a cap, staggered) unless `gateway.resumeInterruptedSessions: false`. Two kinds of session that were not running are nudged too, each with its own message, because the restart killed what they were waiting on:

- **The session that asked for the restart** (`hundredfold restart` from a session sends `X-Hundredfold-Session-Id`, including from a script it launched). The next boot posts "Gateway restarted successfully." in it and nudges it — requesters go first, ahead of the cap. It is held to the notice alone if it has already been nudged back from two of its own restarts in the last 30 minutes (the restart-loop guard: a redeploy after a failed verify is still nudged, a third restart in a row is not), or if its request is more than 30 minutes old (a restart that never ran — such an acknowledgement is ignored at shutdown too). A requester that a pending queue item re-drives resumes through that item instead.
- **An idle session still waiting on background work** (`idle` only; a session paused on a rate limit is mid-turn) — a background Bash task the engine has not seen finish, or a background agent with a request in flight. Its engine process dies with the gateway, so the task's completion notification never arrives.

Both halves are written to `sessions/restart-interrupted.jsonl`, one JSON line per session per event, so the set survives the boot that consumes the marks:

- `{"event":"interrupted", "cause":"shutdown"|"stale-on-boot", "resume":"restart-resume"|"restart-notice", ...}` — written by the gateway that found the session running, idle but waiting (`detail` says on what), or waiting on its own restart request, with its `bootId`, the session id, agent, engine, Todo and title. `shutdown` is the outgoing gateway recording it (it leaves a receipt in the registry's `meta` table); `stale-on-boot` is the next boot finding a row still `running` that the old gateway did not record — no receipt, i.e. the old process was killed or crashed, or (with a receipt) a conversational turn that started during the shutdown drain.
- `{"event":"resume", "outcome":"nudged"|"queue-replay"|"deferred"|"disabled"|"no-attempt-token"|"already-nudged"|"already-delivered"|"loop-guard"|"stale", ...}` — written by the new gateway for every conversational session it took over, with its own `bootId`. A `nudged` line's `detail` carries the delivery id, followed by `(requested)` or `(background)` when the session was not caught mid-turn.

`grep <session id> sessions/restart-interrupted.jsonl` answers "was this session running at the restart, and what happened to it". `restart-resume` and `restart-notice` entries get a `resume` line; one with no `resume` line, or with an outcome other than `nudged` or `queue-replay`, was left for the operator. The file rotates once to `.1` at 1 MiB.

### Background tasks lost outside a restart
A claude session's Claude Code process can also end while the gateway keeps running: it exits or crashes, the idle PTY cap evicts it, or a turn respawns it on another model, effort or Claude profile. Any background Bash task, Monitor or background sub-agent it launched is no longer tracked (it is stopped with the process, or left running after a crash), and its completion notification never arrives, so nothing would re-invoke the model. The gateway sends the session one continue turn (a `[Gateway]` notification in its transcript) naming each lost task id and what it was running, and clears those tasks from the session's "waiting on" list. The nudge goes through the delivery outbox keyed on the lost task ids, so one loss is nudged once, and a session is nudged at most once in 30 minutes: a later loss inside that window is only logged. Without that bound, sessions that keep background tasks running and outnumber the idle PTY cap would evict and nudge each other for ever. It is not sent when the session was stopped on purpose (stop, reset, delete, an interrupting message, an engine switch, a terminal restart), when the gateway is shutting down (the restart record covers that), for an archived session or a board walk turn, or when `gateway.resumeInterruptedSessions: false`; the gateway log names the lost tasks either way. The idle PTY cap evicts a PTY with live background tasks only after every other idle PTY.

## Data Flow

1. Connector receives an external message (e.g., Slack message)
2. Connector normalizes the message and calls session manager
3. Session manager resolves the target agent and engine
4. Session manager creates or reuses a session for the source reference
5. The selected engine adapter processes the message
6. Engine streams or returns the result
7. Session manager delivers the result back through the originating connector
8. WebSocket server broadcasts the event to any connected web UI clients
