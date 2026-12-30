# Research A: how agent harnesses limit and steer heavy work

Base commit of this branch: `931d1bcf7`. Repo references are `path:line` on it (`pkg/` = `packages/hundredfold/`).
Outside sources were read on 2026-12-19. Nothing here was probed live (research only, no code or test runs);
claims I could not confirm from a primary source are marked **unverified**.

## 1. Prior art: who limits what

**Answer: no product limits heavy work on a shared host. They limit agents (how many), isolate them (container, VM,
worktree), or cap one command's wall time. None has a request/queue/grant for CPU-heavy commands.** The nearest ideas are
Gas Town's dispatch cap and Codex's per-session process cap.

| Product | Unit limited | Mechanism | Queues? | Enforced? |
|---|---|---|---|---|
| Claude Code | one foreground command; sandbox per command | `BASH_DEFAULT_TIMEOUT_MS` / `BASH_MAX_TIMEOUT_MS`; opt-in sandbox limits file writes and network only | no | timeout yes; **no CPU/mem budget** |
| Claude Code agent teams | teammates | none: "There's no hard limit on the number of teammates"; advice is 3-5 | no (shared task list, file-locked claim) | advisory |
| Codex CLI | processes per session | `MAX_UNIFIED_EXEC_PROCESSES = 64`; per-call yield and timeouts | no | yes, but a per-session count |
| Codex cloud | container per task | setup script, internet off by default; limits on CPU, concurrency, task time not stated | unverified | n/a |
| Cursor cloud agents | running agents | VM per agent with a "default VM profile with limited memory and CPU"; a forum thread reports 8 concurrent on Pro | unverified | plan cap, **unverified** |
| GitHub Copilot coding agent | one session | 59 minute maximum per session on Actions; concurrency "not addressed" | no | yes (time only) |
| OpenHands | sandbox (Docker container) | `max_num_sandboxes`; host networking allows one sandbox at a time | no | count only; CPU/mem "not covered" |
| OpenCode | one shell call | a `timeout` the model chooses; no ceiling of its own | no | timeout only |
| Gas Town | polecat dispatch | `scheduler.max_polecats`, "Config-driven capacity governor ... batching dispatch under configurable concurrency limits"; default no cap | **yes**, deferred dispatch | enforced by the daemon, counts agents not load |
| Conductor | workspace | own workspace, branch, files, terminal; no concurrency or resource limit found | no | nothing found |
| Vibe Kanban | workspace | branch, terminal, dev server; only port settings found | no | nothing found |
| Container Use | agent | "Each agent gets a fresh container in its own git branch"; no CPU/mem limit stated; project is archived | no | isolation only |

Sources:
- Claude Code: [Tools reference, timeout and output limits](https://code.claude.com/docs/en/tools-reference), [Bash sandboxing](https://code.claude.com/docs/en/sandboxing) ("Bash sandboxing isn't a security boundary"; it limits writes, network and reads), [Agent teams](https://code.claude.com/docs/en/agent-teams) (token cost scales with teammates; "Task claiming uses file locking").
- Codex: [`unified_exec/mod.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/unified_exec/mod.rs) (`MAX_UNIFIED_EXEC_PROCESSES: usize = 64`), [cloud environment](https://learn.chatgpt.com/docs/environments/cloud-environment) (page is marked legacy).
- Cursor: [Cloud Agents](https://cursor.com/docs/cloud-agent.md) per a web search summary; the 8-agent figure is only a [community forum post](https://forum.cursor.com/t/clarification-on-cloud-agent-limits-simultaneous-agents-vs-environments-repos/157584), about eight months old. **Unverified.** The docs URL redirected to an unrelated host, so I did not follow it.
- Copilot: [About the coding agent](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent).
- OpenHands: [Docker runtime](https://docs.openhands.dev/openhands/usage/runtimes/docker) (legacy page).
- Gas Town: [README](https://github.com/steveyegge/gastown): scheduler, `gt scheduler pause|resume`, Bors-style merge queue (Refinery). It mentions no slots, locks or CPU limits.
- Conductor: [docs](https://www.conductor.build/docs/); Vibe Kanban: [README](https://github.com/BloopAI/vibe-kanban); Container Use: [README](https://github.com/dagger/container-use).

Things worth taking from this:
- **A count of agents is not a count of load.** Gas Town's cap and OpenHands' `max_num_sandboxes` both limit how many
  agents exist, which is what Hundredfold's brief says not to do (sessions are mostly waiting on a model).
- **Isolation products give each agent its own box** (container, VM). That sidesteps sharing but costs a machine
  per agent; none of them can express "many agents share one box fairly".
- **Not found: any product with an explicit work grant, lease or slot for a command.** I searched for the word
  in each product's docs above; the only slot-like things are the ones in the table. Absence in docs is not proof
  of absence in code, so treat "nothing" as "nothing documented".
- **Wall-time caps are the one thing everyone has** (Claude Code 10 min foreground, Copilot 59 min, OpenCode a
  model-chosen timeout). A grant that waits in a queue must live outside these caps (section 3).

## 2. Getting agents to comply

**Answer, strongest first: a sandbox or cgroup the agent cannot step out of; then a pre-tool hook that rewrites the
command (works without the model's cooperation); then a hook that denies with a reason; then PATH shims; then a
skill; then a prompt line.** The model-facing mechanisms (prompt, skill) get compliance only as long as the model
keeps remembering them. Hooks act on the call itself. Every hook mechanism is a guardrail, not a boundary:
the vendors say so.

### 2.1 Ways to make an agent use a wrapper, compared

| Way | How strong | Fails when | Evidence |
|---|---|---|---|
| Line in the system prompt | weak: advice | long turns, compaction, a model that prefers a faster-looking command, subagents without the prompt | Hundredfold's own live runs on a cancelled-request notice: "It is advice to the model, not enforcement" (`docs/engines-opencode.md:463`) |
| Skill | weak to medium: loaded on demand | the model never opens it | [Claude Code docs](https://code.claude.com/docs/en/skills.md) describe skills as prompt-based workflows run through the `Skill` tool; no compliance data found. **Unverified** as an enforcement path |
| Pre-tool hook that **denies** | strong for a plain `Bash` call | model re-spells the command; fail-open on hook error (below) | see 2.2 |
| Pre-tool hook that **rewrites** to `<wrapper> -- <cmd>` | strongest short of a sandbox: no retry, no model choice | commands that do not pass through the hook (see "coverage gaps") | see 2.2 |
| PATH shims (`vitest`, `pnpm`, `cargo` earlier on PATH) | medium | absolute paths, `node_modules/.bin`, `pnpm exec`, `npx`, a script that calls another tool, engine that resets PATH. **Unverified** per engine | repo precedent: a per-session `bin` directory already goes on PATH for remote sessions (`pkg/src/engines/remote-stage.ts:933`); the child env keeps `PATH` and `SHELL` (`pkg/src/shared/child-env.ts:159`) |
| Shell wrapper (`SHELL` / `BASH_ENV`) | medium for shells that read it | non-interactive `sh -c`, tools that spawn `/bin/sh` directly, snapshot-based shells. **Unverified**; the Claude env-var page I read did not document `BASH_ENV`; it documents `CLAUDE_ENV_FILE` for persisting variables across Bash calls ([tools reference](https://code.claude.com/docs/en/tools-reference)) | |
| Sandbox / cgroup (kernel-enforced) | strongest | nothing the agent can do from inside, if every process lands in it | Claude's own sandbox is **not** this: it limits writes and network, "isn't a security boundary", and an agent can rerun a command outside it ([sandboxing](https://code.claude.com/docs/en/sandboxing)). The enforcing environment in the brief (systemd + cgroup v2) is a separate note |

How this applies to Hundredfold: it already launches engines with permissions bypassed (`pkg/src/engines/codex.ts:429`
`--dangerously-bypass-approvals-and-sandbox`; `pkg/src/engines/grok.ts:61` `--always-approve`;
`pkg/src/engines/antigravity.ts:60` `--dangerously-skip-permissions`). So no engine-side sandbox stands in the way, and
none helps. Control has to come from a hook, a wrapper on PATH or a cgroup that Hundredfold places the process in.

### 2.2 Per engine: can a pre-tool hook or plugin block or rewrite a shell command?

| Engine | Block? | Rewrite? | What the model sees | Fails open? | Hundredfold uses it today? |
|---|---|---|---|---|---|
| Claude Code | yes: JSON `permissionDecision: "deny"` or exit 2 | yes: `updatedInput` (replaces the whole input object; with `allow`) | deny: the reason is shown to Claude; exit 2: hook stderr (`PreToolUse:Bash hook error: [...]: <message>`) | yes on a crash or timeout, unless `onFailure: "block"` (v2.1.295+) | **yes**: block only |
| Codex | yes: same JSON, or exit 2 + stderr | yes: `permissionDecision: "allow"` + `updatedInput.command` | **unspecified** in docs; `additionalContext` is model-visible | yes on error, timeout, malformed or unsupported output | **no** hooks wired (no match in `pkg/src/engines/codex*.ts`) |
| OpenCode 1.x and 2.x | yes: plugin `tool.execute.before` throws | yes: mutate `output.args` | the thrown message; Hundredfold's docs say "the model is told the reason and the turn carries on" | Hundredfold's plugin fails closed on load error | **yes**: policy plugin and timeout plugin |
| Pi | yes: `tool_call` handler returns `{ block: true, reason }` | yes: mutate `event.input` in place, no re-validation | **unspecified** in docs | n/a | extension mechanism used for MCP wiring only |
| Grok, Antigravity, Hermes, Muse Code | **unverified** | **unverified** | **unverified** | | approvals auto-answered (see below) |

Sources and detail:
- **Claude Code.** [Hooks reference](https://code.claude.com/docs/en/hooks) (deny JSON, exit 2, `Exit code 0 with no output means the hook has no decision`; `"On PreToolUse, a timed-out ... hook doesn't block the tool call"`; `onFailure: "block"` makes a crash, missing script or timeout block; command hooks default to 600 s), and the PreToolUse decision-control section ([hooks.md](https://code.claude.com/docs/en/hooks.md): `updatedInput` "Replaces the entire input object, so include unchanged fields alongside modified ones"; Bash fields `command`, `description`, `timeout`, `run_in_background`; precedence `deny > defer > ask > allow`). Hundredfold's gateway answers a refused command with HTTP 451 (`pkg/src/gateway/hook-endpoint.ts:107`), which the relay turns into exit 2 (`pkg/assets/hook-relay.mjs:57-59,71-74`), and registers its relay as the first PreToolUse hook (`pkg/src/shared/claude-settings.ts:124`). **So the gateway already sees every Bash call of every Claude session before it runs**, and can deny. It does not yet rewrite; a rewrite needs the relay to print `hookSpecificOutput` JSON instead of only exiting. The relay fails open on its own errors (`pkg/assets/hook-relay.mjs:5,78`: "Most relay failures exit 0"), which matters if a grant is meant to be mandatory.
- **Codex.** [Hooks](https://learn.chatgpt.com/docs/hooks): matcher `Bash` also covers unified exec (`exec_command`); "Treat tool hooks as a useful guardrail, not a complete enforcement boundary"; "Some specialized tool paths can opt out of the default hook path"; `write_stdin` "doesn't re-run PreToolUse when it sends input to or polls a command that already passed the hook"; non-managed hooks must be reviewed and trusted before they run (a trust prompt a headless gateway has to satisfy: **unverified** how); default hook timeout 600 s; cloud orchestration: "A PreToolUse error, timeout, or malformed response can let the tool run".
- **OpenCode.** Hook signature `"tool.execute.before"(input: { tool, sessionID, callID }, output: { args })` and `"shell.env"(input: { cwd, sessionID?, callID? }, output: { env })` in [`packages/plugin/src/index.ts` at v1.19.0](https://github.com/anomalyco/opencode/blob/v1.19.0/packages/plugin/src/index.ts). Hundredfold's working plugins: `pkg/assets/opencode/command-policy/v1.js` (throws to block; fails closed) and `pkg/assets/opencode/command-timeout/v1.js` (rewrites `output.args.timeout`), both listed in the staged config (`pkg/src/engines/opencode-command-policy.ts:52-55`). 2.x loads plugins as packages, not modules (`pkg/src/engines/opencode-command-timeout.ts:20-26`; `docs/engines-opencode.md:66-72`), so any new plugin needs a v1 and a v2 form. The `shell.env` hook is the clean place to inject per-call environment (budget variables, section 4) without touching the command. **Unverified** on the 2.x API.
- **Pi.** [Extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md): `tool_call` can return `{ block: true, reason?, terminate? }`; `event.input` "is mutable"; "No re-validation is performed after your mutation"; bash input is `{ command: string; timeout?: number }`. The docs do not say what text the model receives for a block. Hundredfold already generates a Pi extension file per session (`pkg/src/engines/pi-mcp.ts:40-58`, flag `--extension` at `pkg/src/engines/pi.ts:101`), so a `tool_call` handler can ride in the same file.
- **Grok, Antigravity, Hermes, Muse Code.** I found no hook or plugin API in the repo's use of them. Hermes and Muse Code ask the gateway to approve tool calls over their own protocols, and the gateway answers allow: Hermes `session/request_permission` is auto-approved (`pkg/src/engines/hermes-acp.ts:77-79`); Muse Code `approval/request` is decided with the allowing choice (`pkg/src/engines/musecode-approvals.ts:11-25`). Whether a deny with a reason reaches the model, and whether the request names the shell command, is **unverified**; that would be the route for these two. Grok and Antigravity have none found: for them only a PATH shim or the cgroup applies. **Unverified.**

### 2.3 Coverage gaps a hook will not close

- A command the model starts through a **different tool** (Claude `Monitor` runs a command in the background and streams
  it; the sandbox page lists it as a third command-running tool beside Bash and PowerShell). A `Bash` matcher does not
  see it. `pkg/src/engines/background-tasks.ts:32-34,51-56` already parses Monitor launches.
- A **subagent's** commands. The gateway's own code notes that a background subagent's tool hooks carry `agent_id`
  (`pkg/src/engines/claude-interactive.ts:949`), so they do reach the hook and can be attributed; whether every
  subagent kind does is **unverified**.
- Work launched **by a command that already passed**: a `make` or `pnpm test` that fans out into workers. A hook sees
  the outer command only. That is why section 4 matters: the grant must also tell the inner tools their budget.
- A model that **reads the deny reason and re-spells the command** (`bash -c '...'`, `env X=1 ...`). Hundredfold's own
  command policy documents the same limit for text matching (`docs/engines-opencode.md:160`). A rewrite is immune to
  this; a deny is not.

## 3. Waiting

**Answer: foreground shell calls last 2 to 10 minutes by default in Claude Code, 10 s to 30 s before they yield in
Codex, 2 minutes in OpenCode, and are unbounded in Pi. A grant that may queue for longer must not be a blocking
call. Three native patterns exist: Claude's background command, Codex's yield-and-poll session id, and a ticket the
agent returns with.**

### 3.1 Limits per engine

| Engine | Default foreground | Maximum | When it expires | Background / wake |
|---|---|---|---|---|
| Claude Code | 120 s | 600 s (`BASH_MAX_TIMEOUT_MS`; effective ceiling is the larger of default and max) | **moves the command to the background**, not kills it: `Command did not complete within its 120s timeout and was moved to the background`, with a task id and an output file path | `run_in_background: true`; background commands in an unattended session (`-p`, SDK, CI, cloud) get 30 min, max 2 h; a local terminal session has no limit |
| Codex | `exec_command` yields after 10 000 ms (effective 250-30 000) with a session id if still running | no kill; the process lives until it ends (64 per session) | `write_stdin` with empty chars **polls**, waiting 5 000-300 000 ms; background terminal timeout default 300 000 ms (`DEFAULT_MAX_BACKGROUND_TERMINAL_TIMEOUT_MS`) | yes, native |
| OpenCode 1.x | 2 min | any `timeout` the model passes; Hundredfold caps it at 30 min | killed; the model is told `Command exceeded timeout of ... ms` | 1.x none known; 2.x background commands have no timeout |
| OpenCode 2.x | 120 s | `0` means none | as above | background commands |
| Pi | none ("no default timeout") | 2 147 483 s | killed with `timeout:<seconds>` | none found |
| Grok, Antigravity, Hermes, Muse Code | **unverified** | | | |

Sources:
- Claude Code: [tools reference, timeout and background commands](https://code.claude.com/docs/en/tools-reference), [env vars](https://code.claude.com/docs/en/env-vars) (`BASH_DEFAULT_TIMEOUT_MS` 120000, `BASH_MAX_TIMEOUT_MS` 600000; v2.1.285+). A requested `timeout` above the maximum is reduced to it, not rejected ([hooks reference](https://code.claude.com/docs/en/hooks.md)). Hundredfold passes both variables through to the engine (`pkg/src/shared/child-env.ts:172`).
- Codex: [`shell_spec.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/handlers/shell_spec.rs) ("Wait before yielding output. Defaults to 10000 ms; effective range is 250-30000 ms"; "empty polls wait 5000-300000 ms by default"), [`unified_exec/mod.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/unified_exec/mod.rs) (constants above), [`exec.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/exec.rs) (`DEFAULT_EXEC_COMMAND_TIMEOUT_MS = 10_000` for the older non-unified path; exit code 124 on timeout).
- OpenCode: `docs/engines-opencode.md:124-139` (verified there on 1.19.0 and 2.0.29), `pkg/src/engines/opencode-command-timeout.ts:29`. I did not find the 1.x `bash` tool source to check this independently.
- Pi: [`bash.ts`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/bash.ts) (`Timeout in seconds (optional, no default timeout)`).

Gateway-side clocks that also run while a call waits:
- Claude turn stall backstop: 15 min elapsed **and** 5 min quiet (`pkg/src/engines/claude-interactive.ts:1214-1225`).
  A single call that blocks silently for more than five minutes of a 15-minute turn can be read as a stall.
  **Unverified** whether a pending tool call exempts the turn.
- Hook timeout: 600 s default in both Claude Code and Codex; a hook that blocks to wait for a grant would sit inside
  this, and on timeout PreToolUse fails open (section 2.2). So **a PreToolUse hook must not be the thing that
  waits**; it should return quickly.
- Turn ceilings of 14 days (`pkg/src/engines/codex.ts:25`, `opencode.ts:55`) are not a concern.

### 3.2 Patterns for waiting longer than a call

1. **Ticket and come back (works on every engine).** The request command returns at once with a ticket id and
   its place in the queue (exit 0, short text). The agent keeps doing non-heavy work, then runs `grant wait <id>`
   with a timeout shorter than its engine's limit (for example 90 s on Claude Code, 25 s on Codex), which exits with
   a distinct code meaning "still queued", and calls it again. Cost: one cheap tool call per poll. Risk: the model
   loops or forgets; the instruction line should say "ask once, poll until it prints GRANTED".
2. **Run the wrapped command in the background and be woken.** Claude Code: the wrapper is `run_in_background: true`,
   and the grant queue sits inside the wrapper, so the model's call returns at once and the command starts when the grant
   arrives. Hundredfold already tracks Claude background tasks as a session wait (`pkg/src/engines/background-tasks.ts:1-60`,
   `task-notifications.ts`), so the session is not read as idle or stuck. Codex gives the same via the yield-and-poll
   session id. A hook rewrite can add `run_in_background: true` itself (Claude: it is one of the `updatedInput`
   fields; the CLI evaluates "a Bash command's auto-background eligibility against the input your hook returns").
   OpenCode 2.x has background commands; 1.x none known; Pi none found.
3. **Wait by being moved to the background.** For Claude Code a wrapper that waits for a grant simply blocks; at 120 s
   (default) the CLI moves it to the background and tells the model, which then waits for the completion notice.
   No token cost, but it is the engine's default behaviour, not a contract (**unverified** that the completion notice
   is reliably delivered; the repo's background-task tracking suggests it is: `pkg/src/engines/background-tasks.ts`).
   A `cd` inside a moved command is lost (documented), so the wrapper must not change directory.
4. **Hold the whole turn.** Not recommended: Hundredfold sessions are "never held back"; and a held turn collides with the stall
   and hook clocks above.

Hard constraints from the above: the queue wait must live in a process that survives the call (a gateway-side queue plus
a thin CLI), the CLI must exit within the shortest limit when it is the foreground, and Pi's lack of a default timeout
means a stuck wrapper there never ends on its own, so the wrapper needs its own deadline.

## 4. Telling agents their budget

**Answer: yes for most, through different knobs. There is no single environment variable. The only shared standard is
the GNU make jobserver, honoured by make, cargo and a few others. Test runners and bundlers want a worker count as a
flag or a config key; a few have an environment variable.** A grant can set what has one, and must pass flags for the rest.

| Tool | Exact knob | Env var? | Default | Source |
|---|---|---|---|---|
| vitest | `--maxWorkers=4` or `test.maxWorkers` (number or `50%`) | none documented ("can't confirm `VITEST_MAX_WORKERS`") | CPU based, not stated on that page | [config/maxworkers](https://vitest.dev/config/maxworkers) |
| jest | `--maxWorkers=4` / `-w 4` / `50%`; `--runInBand` / `-i` | none | cores minus 1 (single run), half the cores (watch) | [CLI](https://jestjs.io/docs/cli) |
| pytest-xdist | `-n 4`, `-n auto` (physical), `-n logical`, `--maxprocesses=N` | `PYTEST_XDIST_AUTO_NUM_WORKERS` changes what `auto` and `logical` resolve to | none without `-n` | [distribution](https://pytest-xdist.readthedocs.io/en/stable/distribution.html) |
| turbo | `--concurrency=4` or `50%` | none documented on the reference page | 10 | [turbo run](https://turborepo.dev/docs/reference/run) |
| nx | `--parallel=N`; `parallel` in `nx.json` | none documented there; default **unverified** | **unverified** | [nx.json](https://nx.dev/docs/reference/nx-json) |
| cargo | `-j N` / `--jobs N`; `build.jobs`; negative values mean CPUs plus N | `CARGO_BUILD_JOBS` (overrides config, `--jobs` overrides it) | number of logical CPUs | [config](https://doc.rust-lang.org/cargo/reference/config.html) |
| make | `-jN`; slots shared with sub-makes through the jobserver | `MAKEFLAGS` carries the jobserver | 1 | [GNU make, job slots](https://www.gnu.org/software/make/manual/html_node/Job-Slots.html) (fetch failed; **unverified** here, standard behaviour) |
| go | `-p N` (programs such as build commands or test binaries run in parallel); `go test -parallel` is per package | `GOMAXPROCS` is named as the default for `-p`; its own docs page was not read | GOMAXPROCS | [cmd/go](https://pkg.go.dev/cmd/go) |
| tsc | `--checkers N`, `--builders N` (with `--build`), `--singleThreaded` | none | **unverified** | [compiler options](https://www.typescriptlang.org/docs/handbook/compiler-options.html) |
| gradle | `org.gradle.workers.max=N` in `gradle.properties` | `--max-workers` flag **unverified** here | number of CPU processors; tasks run one at a time unless `--parallel` / `org.gradle.parallel=true` | [build environment](https://docs.gradle.org/current/userguide/build_environment.html), [performance](https://docs.gradle.org/current/userguide/performance.html) |
| playwright | `--workers 4` / `workers` in config | none documented ("`TEST_WORKER_INDEX`" is an index, not a count); percentage not shown | **unverified** | [parallel](https://playwright.dev/docs/test-parallel) |

What this means for a grant:
- **Environment variables carry for pytest-xdist and cargo only.** Everything else needs a flag or a config key,
  so the wrapper must be able to rewrite the command or add flags, or the repository's own scripts must read
  one Hundredfold variable (for example `HUNDREDFOLD_GRANT_CPUS`) and pass it on, as people already do by hand
  (`--maxWorkers=4`, `-j4`, `nice -n 10`).
- **The jobserver is the one cooperative protocol** (make, cargo). It cannot be a general answer: jest, vitest, tsc,
  go and playwright do not read it.
- **A kernel limit makes the budget true whether or not the tool reads it.** A tool that spawns CPU-count workers
  inside a 4-CPU cgroup will run 4 CPUs' worth slowly; it will not exceed it. Many tools size themselves from the
  visible CPU count, not the cgroup quota (**unverified** per tool), so the grant should also set the variables
  above where they exist, to avoid oversubscribing inside its own limit.
- Count is not the only axis: memory (a `tsc` or webpack run) is not covered by any of these knobs.

## What this means for the design

- **Start from the hook the gateway already has.** Claude Code's PreToolUse relay already sends every Bash call to the
  gateway and can deny it (`hook-endpoint.ts:107`, `hook-relay.mjs:57`). Adding a *rewrite* (`updatedInput`) to
  `<grant-cli> run -- <cmd>` gives enforcement without the model's cooperation. Reason: a deny trains the model to
  re-spell; a rewrite cannot be re-spelled.
- **Treat the hook as a guardrail, never the boundary.** Claude Code, Codex and Pi all fail open on hook errors, and the
  vendors say hooks are not a complete boundary. Where enforcement is required, the cgroup (a separate note) must be the
  enforcer; the hook only routes work into it. Reason: stated fail-open behaviour; Monitor, subagents and fan-out are
  gaps.
- **Do not make a hook wait for a grant.** Both Claude Code and Codex default hook timeouts to 600 s and fail open on
  timeout. Return at once with a ticket, or rewrite to a wrapper that queues itself.
- **Make the request a ticket, not a blocking call.** A "request" that returns a ticket and a "wait" that returns within
  25 to 90 s works on all engines, is the only option for Pi (no background mode found), and avoids the 120 s to
  600 s foreground limits and the 15 min turn-stall clock.
- **Prefer background for Claude Code and Codex.** Claude's `run_in_background` and Codex's yield-and-poll let the
  queue wait cost no tokens, and Hundredfold already records Claude background tasks as waits
  (`background-tasks.ts`). Reason: no polling loop for the model to forget.
- **Ship per-engine adapters of different strength, and say which is which on the Work page.** Claude Code (rewrite),
  OpenCode (plugin: `tool.execute.before` plus `shell.env`, needing a v1 and a v2 form) and Pi (`tool_call` in the
  generated extension) can enforce; Codex can once hooks are wired and trusted; Hermes and Muse Code can only deny
  through their approval requests (unverified); Grok and Antigravity can only be advised or shimmed. Record the
  adapter in each grant so "enforced" and "cooperative" are visible. Reason: the evidence differs by engine.
- **Keep the prompt line and the skill as the fallback layer, not the mechanism.** They are advice (the repo's own
  finding), but they are the only layer that reaches an engine with no hook and the cooperative environment.
- **Pass the budget in two ways.** Set `CARGO_BUILD_JOBS`, `PYTEST_XDIST_AUTO_NUM_WORKERS` and the make jobserver
  from the grant; and expose one Hundredfold variable (CPU and memory) that repo scripts and the wrapper turn into
  `--maxWorkers`, `--concurrency`, `-p`, `--workers`, `--checkers`. Reason: only two common tools read an environment
  variable; the jobserver covers only make and cargo.
- **Do not limit agents or sessions.** The prior art that does (Gas Town's cap, OpenHands' sandbox count) limits the thing
  that is mostly idle. Reason: matches the brief; no evidence found of a product limiting commands.
- **Verify the unverified before building.** Cheap probes to run when code is allowed: (a) does a Claude Code PATH shim
  survive its shell snapshot; (b) does a Codex hook trust prompt block a headless `codex exec`; (c) is a Muse Code or
  Hermes deny reason visible to the model; (d) does a pending Claude tool call exempt the 15-minute stall check;
  (e) does a cgroup-limited `vitest` size its workers from the quota. Reason: each decides which adapter is enforced.
