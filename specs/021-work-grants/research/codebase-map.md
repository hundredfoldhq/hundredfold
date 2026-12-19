# Work grants: a map of the code a grant layer would join

Research note D. Every `path:line` is on the base commit of this branch (the tip of `spec/work-grants`), under
`packages/hundredfold/src/` unless it starts with `packages/` or `docs/`. I read the code and ran no tests. I ran no probes
either: every finding is a read of the source, so there is no command output below. No outside software is claimed, except
one item marked **unverified**.

## 1. Where processes start

**Short answer.** Every agent engine starts one process (or one tree) *per Hundredfold session*, so a per-session tie is
possible for all of them. The ties are weaker than they look in two places: a remote tree is not a child of the gateway,
and some descendants leave the tree. I found no engine where one server process runs shell commands for several
sessions. That contradicts the brief's premise about OpenCode's shared server (see the OpenCode row).

| Path | Start | Process tree tied to one session? |
|---|---|---|
| Claude, local | `pty.spawn(claude…)` `engines/claude-interactive.ts:3791` | Yes: one PTY per session, pid in the handle. Claude runs each background command in a session of its own, so a walk down parent pids loses them. `engines/pty-force-kill.ts:30-34`; the walk is `descendantsOfOwnChild`, `:22-27`. |
| Claude, remote | `pty.spawn(ssh …)` `engines/claude-interactive.ts:3728`, argv from `buildSshSpawnArgs` `engines/remote-stage.ts:1783` | Local pid is the ssh client. The agent runs on the host under sshd, not under the gateway. The remote shell writes its own pid and start time to a file before `exec` (`engines/remote-stage.ts:1803-1806`), so a remote pid per session exists. |
| Claude, stop helper | `claude stop <id>` over ssh or local `engines/claude-interactive.ts:2709` | Short-lived helper, not a session. |
| OpenCode `run` | one `spawn` per turn `engines/opencode.ts:550` | Yes, one child per turn. |
| OpenCode server mode | `spawn(opencode serve)` `engines/opencode-server.ts:860`; remote through ssh `:916` | **One server per Hundredfold session, not per host** (`:68-70`: the server carries one session's MCP identity). Detached into its own process group so a stop reaches its tools (`:865`). It runs tools for that session's subagents, which is still one session. |
| Codex | `spawn` per turn `engines/codex.ts:574`; PTY variant `engines/codex-interactive.ts:571` | Yes. |
| Grok | `engines/grok.ts:514`, PTY `engines/grok-interactive.ts:424` | Yes. |
| Hermes | one `hermes acp` per session, kept in a map keyed by session `engines/hermes-acp.ts:40`, spawn at `:48`; PTY `engines/hermes-interactive.ts:128` | Yes. |
| Musecode | `engines/musecode-process.ts:49`, PTY `engines/musecode-interactive.ts:210` | Not read in depth; same shape. |
| Pi | local or over ssh `engines/pi.ts:385` | Yes, per run. |
| Remote engines | only `claude`, `pi`, `opencode`, `musecode` `shared/models.ts:102` | A grant layer has to cover these four over ssh. |
| Operator terminal | `spawnPty` `terminals/shell-engine.ts:165`; ssh argv `terminalCommand` `:49` | A shell per terminal id. Not an agent session, but it runs heavy commands the operator types. |
| Board-hook command | `spawn("/bin/sh","-c",…)` `board-hooks/command-action.ts:92`, detached, no timeout (`:81-85`) | **No session.** A child of the gateway. |
| Cron | cron jobs start ordinary sessions through the session manager `cron/runner.ts:58`; built-in actions run inside the gateway `cron/runner.ts:63` | Sessions: yes. Built-ins: no process at all. |

Gaps that bear on the design:

- **One server process, many sessions: not found.** The only process shared by sessions is the gateway. Per-session limits
  would fail for the gateway's own board-hook commands (`command-action.ts:92`) and nothing else I found.
- **ssh opens a fresh connection per control call.** `controlSshOpts` `engines/remote-stage.ts:89-95` has no
  `ControlMaster`. There is no long-lived channel to a host between turns.
- **Docker is outside every tree.** A container started by an agent's command is a child of the container daemon, not of the
  agent. I cannot confirm this from this repository, so it is **unverified**; a cgroup layer has to be tested against it
  (the brief already requires Docker coverage).
- **The gateway records pids.** `gateway.json` has `ptyPids` (`gateway/gateway-info.ts:11`), kept up to date through
  `updateGatewayPtyPids` (`:101`). It lists PTY pids, not a session-to-pid map.
- **Idle warm processes exist.** A PTY outlives its turn; the idle cap is per host, `ptyIdleCapForHost`
  `engines/pty-lifecycle.ts:31` and `ptyHostKey` `:24`. A grant is per command, so an idle PTY is not a grant.

## 2. What a command run by an agent knows

**Short answer.** A shell command run by a local Claude session gets `HUNDREDFOLD_SESSION_ID`, the gateway URL and the
gateway bearer token from its environment. A scoped department gets the same three. A remote session gets them from a 0600
file. The session capability, the proof of identity, never reaches the shell. And the `hundredfold` CLI on a remote host
cannot call the gateway today.

**Local, unscoped.** The PTY environment is the gateway's own environment, minus a deny list, plus the session id:
`buildPtyEnv` `engines/claude-interactive.ts:3389`, with `HUNDREDFOLD_SESSION_ID` at `:3413`. The gateway exports
`HUNDREDFOLD_GATEWAY_TOKEN` onto its own `process.env` at boot, so every engine child inherits the bearer
(`mcp/env-scrub.ts:12-14`). Third-party MCP servers are the exception: they are wrapped so the token is dropped
(`mcp/env-scrub.ts:16-30`). A shell command is not wrapped.

**Local, scoped department.** Scoped sessions keep only an allow-list (`shared/child-env.ts:157-176`). The list names `HOME`,
`PATH`, proxies, Claude variables and the Hundredfold names for home, instance, `GATEWAY_URL` and `GATEWAY_TOKEN` (`:176`).
So the token survives scoping. The department name is added on top (`gateway/department-scope/session-env.ts:10`) and the
scoped switch is applied at `engines/claude-interactive.ts:3394`.

**Remote.** The ssh client's own environment reaches nothing on the host (comment `engines/claude-interactive.ts:3572-3577`).
Instead the remote command line carries `HUNDREDFOLD_HOME` (the session's staged home), `HUNDREDFOLD_SESSION_ID` and engine
switches (`buildRemoteEnv` `engines/claude-interactive.ts:3578-3600`). The URL and token travel in a 0600 file sourced
before `exec` (`buildSessionEnvFile` `engines/remote-stage.ts:1502-1511`; staged at `:1360`; sourced at `:1799`). The URL
names the reverse-tunnel port, not the gateway's own (`:1502-1504`). Staging comment: a remote command line is visible in
that host's process table, so the token is kept off it (`:1470-1472`).

**The identity gap.** The session id in the environment is descriptive only. The proof is `HUNDREDFOLD_SESSION_CAPABILITY`
(`mcp/identity.ts:67`), which rides on the MCP server's own environment and in a staged `mcp.json`
(`engines/remote-stage.ts:1479-1484`). It is not in `buildPtyEnv`. A request with the bearer token and no tool-call marker
takes the operator path, which is unrestricted (`mcp/identity.ts:52-60`). So a CLI that authenticates with the environment
token would act as the operator and merely *claim* a session id. A grant request authorised on that id is spoofable by any
session, and by any scoped session too, since scoped sessions keep the token.

**Can the CLI call the gateway from a remote host today? No.** Three reasons:

1. The remote host has the same `hundredfold` version installed, enforced at spawn (`assertRemoteVersion`
   `engines/remote-stage.ts:420-428`). The binary is there.
2. CLI commands that call the gateway resolve the endpoint with `resolveLocalGatewayConnection`
   (`cli/restart-request.ts:13-19`, `cli/pair.ts:57-60`). It takes the port from `config.yaml` or an env override and uses
   `gateway.json` for the token only: "its host, port, pid, and URL are ephemeral runtime metadata and never override the
   configured endpoint" (`gateway/local-gateway-connection.ts:10-17`, `:30-34`). The remote session home holds
   `gateway.json` with the tunnel port and no `config.yaml`, so the CLI falls back to port 7777 (`:18-22`).
3. No CLI file reads `HUNDREDFOLD_GATEWAY_URL` (grep over `cli/*.ts`; the only env read of the token is
   `cli/doctor-opencode-fallback.ts:46`). `restart-request.ts` also checks the listener with `portOwnedByThisInstance`
   (`:30`, defined `gateway/lifecycle.ts:286`), a local process lookup that cannot work across a tunnel.

**Nearest CLI to model `hundredfold grant …` on.** There is no command that does exactly this. Closest, by shape:

- `hundredfold pair` and `restart` are the commands that POST to the running gateway with the bearer token
  (`cli/pair.ts:57-80`, `cli/restart-request.ts:13-55`). Copy their transport and fix the endpoint resolution.
- `hundredfold remote status|wake` is the closest in *registration and wording*: a `program.command("remote")` group with
  subcommands, lazy `import()` of the handler (`bin/hundredfold.ts:218-237`, handler `cli/remote.ts:151`). But it reads
  config and uses ssh directly, not the gateway.
- `hundredfold limits` (`bin/hundredfold.ts:158`, `cli/limits.ts:1-70`) shows the `--json` convention.

The MCP route is the existing authenticated path for a session: session tools carry id and capability headers on every
call (`mcp/identity.ts:41-47`). A grant tool in the MCP belt would be authorised properly; a CLI would not be without new
plumbing.

## 3. A skill and a prompt line only when a feature is on

**Short answer.** No shipped skill is gated on config today. Two precedents exist for gating on a feature: the MCP tool
belt (calendar) and the prompt builder's conditional sections. Both are easy to extend. Skills need a small new rule.

**Skills: sync and exposure.**

- Shipped skills live in `packages/hundredfold/template/skills/` (14 directories, including `calendar`).
- On every boot, `syncTemplateSkills` copies all of them into the instance `skills/` and removes retired ones
  (`migrations/sync-template-skills.ts:62-71`; boot hook `migrations/sync-on-boot.ts:11`). The only input it derives from
  config is the portal name (`shared/template-materialization.ts:21-29`); `{{portalName}}`-style text substitution is all the
  template engine does (`:31-37`). There is no conditional block syntax.
- `.claude/skills` and `.agents/skills` are symlinks to `skills/`, created at setup (`cli/setup.ts:659-681`) and kept in
  step by `syncSkillSymlinks` (`gateway/watcher.ts:40-90`).
- The calendar skill ships always, although the calendar tool is gated: `calendar` is in `template/skills/` and
  `mcp/server.ts:137` adds the tool only when `calendarOn` (`shared/calendar-config.ts:34`).

So a skill gated on config needs a rule: either skip it in the sync when the feature is off (and remove a stale copy, as
retired skills are removed), or ship it always and make its first line say "only if the Work page is on". The first is
cleaner. The second is what the calendar did.

**Scoped departments.** A scoped session sees only the skills its department allows, as copies in its stage directory
(`gateway/department-stage/file-set.ts:81-83`, stage dir `.claude/skills`, `:42`). The prompt tells it which
(`sessions/context/department-scope.ts:60-62`, narrowing at `:54-58`). A work-grant skill reaches a scoped department only if
the operator adds it to that department's list. The prompt line must be added for them separately, or it is skipped.

**Remote sessions.** The skill farm on the host is built from the gateway's mounted home and a symlink farm
(`engines/remote-stage.ts:1051-1085`, `FARM_FILTERED_DIRS` in `shared/remote-farm.ts`). I did not trace whether a skill
added after staging reaches a running remote session; staging runs at every spawn (`engines/remote-stage.ts:1360`).

**System prompt assembly.** `buildContext` `sessions/context.ts:198` builds a list of sections with a tier and a marker, then
`trimContext` `:957` fits them to a character budget (`opts.config?.context?.maxChars`, `:200`). It runs on every turn
(`sessions/turn/preflight.ts:279-298`), against the live config object (`opts.config`), so a switch takes effect on the next
turn with no restart. Existing conditional sections:

- connectors, only when any are configured (`sessions/context.ts:370`);
- language override, only when not English (`:360`);
- knowledge guidance from `config.knowledge.guidance` (`:347`);
- the department-scope section, only for a scoped session (`:294`, builder `sessions/context/department-scope.ts:75`).

So a line "heavy work: ask for a grant first" is one `if (opts.config?.workGrants?.enabled) sections.push({ tier, marker,
content, summary })`. Resumed sessions get a refreshed platform context when its fingerprint changes
(`sessions/turn/preflight.ts:291-298`), which is the way a running session learns the feature came on. The fingerprint is
built from `buildPlatformContextSnapshot`, so the switch must go into that snapshot too, or a resumed Claude thread keeps the
old prompt.

**Does it reach remote sessions?** Yes. The system prompt is passed in the single argument the remote spawn builds
(`engines/claude-interactive.ts:1157`; `spawnPrompt` `:528`). **Does it reach scoped departments?** Yes. `buildContext`
runs for them too, and the scope section is `required` at tier 0 (`department-scope.ts:75-79`), so it cannot be trimmed.
A grant line would be an ordinary section and could be trimmed under a tight budget; give it a high tier.

## 4. Hooks into engine tools

**Short answer.** Yes: Hundredfold already installs one hook that sees every shell command *before* it runs, on Claude, and
an equivalent plugin on OpenCode. Both can refuse a command. Neither exists for the other engines.

- **Claude Code.** `buildSessionSettings` registers `PreToolUse` (and `PostToolUse` and others) through a relay script
  (`shared/claude-settings.ts:108-126`). The relay posts the hook JSON to the gateway (`assets/hook-relay.mjs:50-55`). The
  gateway handler for `PreToolUse` reads the Bash `command` and runs `evaluateCommandPolicy`
  (`gateway/hook-endpoint.ts:100-111`, policy `shared/command-policy.ts:838`). A refusal is HTTP 451, which the relay turns
  into stderr text and exit 2 (`assets/hook-relay.mjs:71-75`). Write and edit
  tools are judged too (`gateway/hook-endpoint.ts:113-119`).
- **Caveat: the relay swallows failures.** Most failures exit 0 so Claude is not interrupted (`assets/hook-relay.mjs:4-5`).
  A grant hook that is *required* must say so, as the held-message path does (`:22-26`).
- **Caveat: a hook cannot wait.** The engine stops waiting on a hook after its own limit (`HOLD_HOOK_TIMEOUT_S` 25 s,
  `shared/claude-settings.ts:106`; relay limit 22 s, `assets/hook-relay.mjs:23`; both belong to the held-message hook, and the
  limit on a `PreToolUse` hook is not set in this repository). A queue wait longer than that
  cannot sit inside the hook; the hook has to refuse with "ask for a grant" and let the agent retry. Verifying whether the
  hook may run longer when the setting asks for it is **unverified**.
- **Rewriting a command is not shown.** The hook path returns allow or block. I found no `updatedInput` use. A hook that
  prefixes the command with the grant runner is **unverified** for Claude Code (needs the vendor's hook documentation).
- **OpenCode.** Two plugins are listed in the staged config for every session, local and remote: a command-policy plugin
  that asks the same function about each shell call (`engines/opencode-command-policy.ts:1-30`, "It always runs", `:17`) and
  a timeout plugin that rewrites each shell call's `timeout` (`engines/opencode-command-timeout.ts:1-27`, env switch `:28`).
  The timeout plugin is the proof that OpenCode plugins can *change* a call, not only refuse it.
- **Other engines.** No equivalent for Codex, Grok, Hermes, Pi or Musecode (grep for `PreToolUse` and for plugin staging in
  those files finds none). For those the instruction line and the skill are the only controls.

## 5. Host metrics

**Short answer.** The gateway records no CPU or load for any host. It knows reachability, installed software and sessions per
host. The cheapest sample point is a periodic ssh call that reuses the existing helper.

**What it knows.**

- Reachability: `probeReachable` runs `ssh … true` (`engines/remote-stage.ts:526-531`), with `ensureRemoteReady` at `:557`
  adding wake-on-LAN. Operator alerts name `remoteHost` events (`shared/config-types.ts:45`).
- Facts: a shell script reads node, engine binaries and the `hundredfold` version, cached per gateway process in `factsCache`
  (`engines/remote-stage.ts:296`, `gatherFacts` `:443`). No load figure is in it.
- Sessions per host: the idle cap is per host (`engines/pty-lifecycle.ts:24-36`), configured by `maxLivePtysByHost`
  (`shared/config-types.ts:131-136`). Host keys are the employee's `remoteHost`. The operator terminal list also derives hosts
  from employees (`terminals/hosts.ts:150-170`).
- Nothing else: grep for `loadavg`, `os.cpus`, `/proc/stat` over the source finds no host metric (the only `uptime` hits
  are the gateway's own, `cli/status.ts:25`, `gateway/api.ts:1922`).

**How the gateway talks to a host between turns.** One `ssh` per call: `sshRun` (`engines/remote-stage.ts:117`) with
`BatchMode=yes` and a connect timeout (`:89-95`), no connection reuse. The best precedent for *periodic* polling is the
remote account reader, which runs on the engine-limits refresh and "only when the host is awake": a host that does not answer
is not woken, and its card shows the last reading and its age (`engines/remote-account-usage.ts:25-27`).

**Where to sample.** A `/proc/stat` and `/proc/loadavg` read is a single short command, and `sshRun` already runs one. At 10 to
30 seconds that is 120 to 360 ssh handshakes an hour per host. That is workable but not free; the design should say so, or
turn on `ControlMaster` for this one call (not used anywhere today). For the gateway's own host it is `os.loadavg()` and
`/proc/stat` with no ssh. Put the loop beside the existing periodic refreshes: `startBackgroundRefreshes`
`gateway/background-refresh.ts:48` (the module says its timers are `unref`'d and read live config at fire time, `:1-6`).
Hosts to sample: the destinations of employees with a remote target, the same set `employeeHosts` builds
(`terminals/hosts.ts:150`). A sample of a host that is asleep must be a miss, not a wake, following the account reader.

**Where time series live today, and what prunes them.**

- SQLite table `engine_spend`, one row per turn, pruned to 35 days at most once an hour
  (`sessions/engine-spend.ts:34-37`, `:70`; prune interval `:37-40`).
- A JSON file per account of Claude usage readings: 7 days, collapsed to one reading per 5 minutes, capped at 2 500 samples
  (`shared/claude-usage-history.ts:38-43`). Written whole to a temporary name then renamed.
- Session activity and the walk's tick log (`board-walk/store.ts`, read by `gateway/board-walk-api.ts:4`).

A host-load series at 10 s for 7 days is 60 480 points a host. The JSON-file pattern would be rewritten whole on every
sample at that size. A table beside `engine_spend` with the same prune-on-write is the closer fit; downsample on write
(one point per minute kept after an hour) if the Work page wants a week.

## 6. Web

**Short answer.** Add one route id and one page, mirroring Auto-Dispatch for the page and Calendar for the on/off switch.

**A new sidebar page touches:**

1. `packages/web/src/lib/app-routes.ts:3` (`AppRouteAvailability`) and the row list (e.g. `:32`). A feature-gated page uses
   the existing availability values for notes and calendar (`:3`); a new one needs a new value.
2. `packages/web/src/components/shell/page-routes.tsx:60` (element by route id). Gate by feature like notes at `:37`.
3. `packages/web/src/lib/nav.ts:58-70` (`BASE_NAV_ITEMS`) and `navigationFor` `:88-112`, which already takes
   `notesEnabled` and `calendarEnabled`. A third flag goes here. The phone bar is the same function (`:77-86`):
   "Engines/Statistics/Settings live one tap deep under More", so a new page lands under More by default
   (`components/chat/mobile-tab-bar.tsx:50`, `routes/more/page.tsx:150`).
4. Tabs: `components/shell/tabs/app-tabs.ts:10` (`AppPageId`) and `:86` (`plainPage('auto-dispatch', …)`);
   `components/shell/tabs/registry.ts:51`; `components/shell/tabs/app-tab-view.tsx:25`;
   `routes/chat/layout/tab-icons.ts:12`.
5. Command palette: `components/global-search/static-pages.tsx:18` and the flagged variant at `:25-27`.
6. The prefetch registration `main.tsx:45` and the desktop pill nav `components/pill-nav.tsx:258-260`.
7. The feature flag itself: `packages/web/src/lib/api.ts:719` (`getFeatures`) and `hooks/use-features.ts:6`, served by
   `/api/features` (route `accounts/member-calendar-routes.ts:53`, `:226`).

**Member permissions.** Members never enter the general API. Their allowlist is `/api/member/*`, auth state, logout,
`/api/features` and the calendar routes (`accounts/member-router.ts:105-124`). A new `/api/work-grants` is therefore closed to
members by construction, and the Work page needs no member work unless the operator wants members to see it. In the other
direction, scoped *sessions* are default-deny: a route not in the scoped table is refused
(`gateway/department-scope/rules.ts:6`, and `:121` for the refused list). A grant endpoint a scoped session may call must be
added there, and there is an enumeration test that fails on an unclassified route (`rules.ts:7-10`).

**Charts.** There is no chart library. Charts are hand-written SVG: `routes/auto-dispatch/usage-chart.tsx:143` (165 lines,
a time series with a projection), `routes/statistics/time-chart.tsx` (200 lines), and the shared frame
`routes/statistics/chart-frame.ts` (50 lines). The Statistics folder also has stacked and ranked bars. A CPU-over-time line
per host is the Auto-Dispatch usage chart with more lines.

**A Settings section with an on/off switch.** Sections are listed in `components/shell/tabs/app-tabs.ts:27` and titled in
`routes/settings/settings-frame.tsx:9-15`. The page renders a section with
`shown("calendar") && features && (features.calendarEnabled ? <CalendarSettingsSection …/> : …)`
(`routes/settings/page.tsx:521-524`), and hides the section when the feature is off (`:270`). Writes go through
`updateConfig(path, value)` (`:231`, e.g. `updateConfig(["calendar","google"], …)` `:524`) into `PUT /api/config`
(`gateway/api.ts:5278`). `config.yaml` is the store; the config type has `calendar?: CalendarConfig` at
`shared/config-types.ts:56`, and `config.yaml` comments for it are in `cli/setup.ts:331-332`.
**Closest page to copy: Calendar** for the on/off switch (settings section, `calendarOn`, feature flag, nav item) and
**Auto-Dispatch** (`routes/auto-dispatch/page.tsx`) for the layout: header with a refresh button, then cards, then a list
(`:70-71`). Calendar defaults on (`calendarOn` is `enabled !== false`, `shared/calendar-config.ts:34`), so for an
off-by-default feature copy the *opposite* default.

## 7. Auto-dispatch

**Short answer.** The board walk is a cron-scheduled model turn that reads a capacity snapshot and the operator's prose
rules, and asks the gateway to start Todos. The gateway enforces a few hard limits in code; the rest are the model reading
prose. Host CPU belongs in the snapshot and in one hard refusal.

**How it works.**

- Schedule: the `board-walk` cron job. Rules: `board-walk.md` in the home, YAML front matter for the mechanical settings and a
  Markdown body for the model (`board-walk/settings.ts:1-35`). The file is re-read every tick.
- Hard switches in code: `actions.release|park|flagStuck|dispatch|comment` (`board-walk/settings.ts:36`). `dispatch: false`
  refuses every start whatever the body says.
- Hard refusals in code: a start on an account recorded at its limit (`board-walk/apply.ts:253-262`), a Todo that opted out
  (`:270-271`), a Todo already started this tick (`board-walk/turn.ts:161`).
- Limits on starts: "start nothing on an account while any session on it already holds capacity" and "at most one start per
  tick on each account" are **prose in the rules file**, not code (`template/board-walk.md:147-150`). The code side is
  `sessionsHoldingEngineCapacity`, which counts sessions that are waiting, running or queued (`gateway/api.ts:1418-1420`).
- The capacity snapshot, handed to the model each tick: `CapacitySnapshot` `board-walk/snapshot.ts:73-85`, built by
  `buildCapacitySnapshot` `:267-281`. Fields: time, per-engine usage windows, `sessionsHoldingCapacityNow`, operator signals,
  and per-account detail when there is more than one Claude account.
- The page shows ticks, a usage chart with start markers, and the sessions started
  (`packages/web/src/routes/auto-dispatch/page.tsx:60-71`); data from `GET /api/auto-dispatch/{sessions,usage}`
  (`gateway/board-walk-api.ts:28-30`, `:98`, `:111`).

**Where host CPU enters.** Two places, and both are needed:

1. As a field in `CapacitySnapshot` (next to `sessionsHoldingCapacityNow`, `board-walk/snapshot.ts:83`), fed through
   `SnapshotDeps` (`:87-102`, which already takes injected readers like `usageHistory`, so a `hostLoad` reader fits the
   pattern). That lets the model see it.
2. As a hard refusal in `apply.ts`, beside the account-limit refusal (`:253-274`), because the prose limits are the model's
   to follow and the design rule in this repository is that "off never depends on a model following prose"
   (`board-walk/settings.ts:22`). Without this, load only advises.

Note the unit mismatch to resolve: the walk counts *sessions*, a grant counts *heavy commands*. A session waiting on a model
holds capacity in the walk but loads no CPU, so load and session count will disagree.

**Overlap with a Work page.** Both draw a usage-over-time chart with start markers and both list sessions started. The
walk's snapshot and page are about *model allowance*; the Work page is about *host CPU*. A Work page should not re-list
sessions started by the walk. It could show the walk's recent starts as markers on the load chart, the way Auto-Dispatch marks
starts on its usage chart (`page.tsx:70`).

## 8. Plugins

**Short answer.** The plugin host can carry the page and the sampling loop. It cannot carry the parts that join the engines.

What the host offers (`docs/plugins.md`): a client half evaluated in the dashboard, which can add pages and sidebar rows
(`:228`, nav contributions at `packages/web/src/lib/nav.ts:48-56`); a server half with HTTP routes under
`/api/plugins/<id>/…`; a supervised background `watcher` with restart and a cap of 5 restarts (`:241`); SQLite-backed
`storage` and `settings` read from `config.yaml` `plugins.settings.<id>` (`:274`, `:313`); and sixteen host verbs, over
todos, sessions, employees, notes, connectors, cron and knowledge (`:149`; `plugins/host/index.ts:31-40`). Every verb is
granted (`plugins/host/permissions.ts:46`). A server half runs in the gateway with its full authority (`docs/plugins.md:319-323`).

So a plugin could own: the sampler (a watcher polling hosts), the time-series table, the Work page and its settings, and the
grant queue and record behind its own routes.

A plugin cannot, today:

- add a line to the system prompt or ship a skill (no verb or contribution area for either; `PluginHost` has no such member,
  `plugins/host/index.ts:31-40`);
- see or change an agent's shell command (the hook relay and OpenCode plugin are the gateway's own, section 4);
- put host load into the board-walk snapshot or refuse a start there (the snapshot is built inside the gateway,
  `board-walk/snapshot.ts:267`);
- be a *route a scoped session can call*: the plugin mount is not in the scoped table (`rules.ts:6`), so a scoped session is
  refused unless the table is extended.

A disk plugin is also off the shipped path: it is not versioned with the gateway and the remote-host version check
(`engines/remote-stage.ts:420`) does not cover it. The brief says Hundredfold owns the request, queue, record,
instructions and page. Of those, instructions and the walk hook need core changes, so the layer cannot be only a plugin.
A plugin could still be the *backend* (the thing that decides where work runs), which is what the brief means by a backend.
Whether the plugin host has a verb that fits "run this command under a limit" is **no**: there is no process verb at all.

## 9. Files a first version would touch

Sizes: S under about 50 changed lines, M up to about 300, L more. Guesses, not estimates from a prototype.

| File | Change | Size |
|---|---|---|
| `shared/config-types.ts`, new `shared/work-grants-config.ts` | `workGrants` config type and `workGrantsOn` helper, off by default | S |
| `sessions/context.ts` (+ `sessions/context/` new file) | conditional prompt line; also the platform-context snapshot so resumed sessions refresh | S |
| `sessions/context/department-scope.ts` | line for scoped sessions, skill allow-list note | S |
| `migrations/sync-template-skills.ts`, `template/skills/work-grants/SKILL.md` | skip the skill when the feature is off; new skill text | M |
| `gateway/watcher.ts` | symlink sync must follow the same gate | S |
| `shared/db.ts` / new migration, new `work-grants/` store | grants table, host-load table, prune on write | M |
| new `work-grants/` request, queue and runner | state machine, queue, backend interface, record | L |
| new `work-grants/sampler.ts`, `gateway/background-refresh.ts` | local and ssh CPU sampler | M |
| new `work-grants/api.ts`, `gateway/api.ts` wiring | `/api/work-grants/*` routes | M |
| `gateway/department-scope/rules.ts` and its enumeration test | classify the new routes for scoped callers | S |
| `mcp/` tool and `mcp/server.ts:120-140` | grant tool in the belt, gated like calendar | M |
| `cli/` new `work-grant.ts`, `bin/hundredfold.ts` | `hundredfold grant …` | M |
| `cli/restart-request.ts` or a shared helper | resolve the endpoint from `HUNDREDFOLD_GATEWAY_URL` and `gateway.json` on a remote host | M |
| `shared/command-policy.ts`, `gateway/hook-endpoint.ts:100-119` | recognise heavy commands; refuse with "ask for a grant" | M |
| `assets/opencode/command-policy/*` | same for OpenCode | S |
| `board-walk/snapshot.ts`, `board-walk/apply.ts` | host load in the snapshot and a hard refusal | M |
| `engines/claude-interactive.ts:3389`, `engines/remote-stage.ts:1502` | pass what the CLI needs, if it is not the capability | S |
| web: `lib/app-routes.ts`, `lib/nav.ts`, `components/shell/page-routes.tsx`, `components/shell/tabs/*`, `components/global-search/static-pages.tsx`, `main.tsx`, `lib/api.ts` | route, nav, tab, palette, feature flag | M |
| web: new `routes/work/*` (page, load chart, grant tables) | the Work page; chart copied from `routes/auto-dispatch/usage-chart.tsx` | L |
| web: `routes/settings/page.tsx`, `settings-frame.tsx`, `app-tabs.ts:27` | Settings section with the switch | S |
| docs, `cli/setup.ts` config comments | document the switch | S |

## What this means for the design

- **Authorise grants through the MCP tool, not the shell.** A shell command has the bearer token and a session id but not the
  capability, so a CLI-based grant is operator-level with a claimed identity (`mcp/identity.ts:52-60`). The tool path is
  already identity-checked. If a CLI is wanted for agents that have no MCP, give it a per-session grant credential that is
  not the bearer.
- **Fix the CLI's endpoint resolution before relying on it remotely.** On a remote host the CLI ignores the tunnel port in
  `gateway.json` and finds no `config.yaml` (`gateway/local-gateway-connection.ts:10-34`). The cooperative environment
  depends on a remote CLI, so this is a first-version item, not polish.
- **The prompt line and the tool belt have precedent; skills do not.** Gate the line with an `if` in `buildContext` and the
  tool in `buildTools` (`mcp/server.ts:137`). For the skill, either add a skip rule to the sync or ship it always with a
  first line that says it applies only when the feature is on. Do not copy the calendar pattern without noticing it ships the
  skill unconditionally.
- **A hook cannot queue.** The Claude hook can refuse a command but has a time budget well under any queue wait. Design the
  agent loop as: hook refuses with "request a grant", agent requests, waits in the tool call (which can be long), retries.
  Rewriting the command into the grant runner is unverified for Claude Code; plan without it.
- **Hooks cover two engines.** Claude and OpenCode have a pre-command seam; Codex, Grok, Hermes, Pi and Musecode have none.
  State the enforcement coverage per engine on the Work page, and treat the prompt line as the only control for the rest.
- **Per-session limits fail for the gateway's own commands and for Docker.** No engine shares a process across sessions, so
  per-session is sound for agents. Board-hook commands (`board-hooks/command-action.ts:92`) are gateway children with no
  session; give them a grant identity. Docker coverage needs a probe on a cgroup v2 host before the spec promises it.
- **Sample load with the existing ssh helper, and say what it costs.** There is no host metric and no ssh reuse today
  (`engines/remote-stage.ts:89-95`). A 10 to 30 s loop is hundreds of handshakes an hour per host; enable `ControlMaster` for
  the sampler or sample at 30 s. Never wake a sleeping host to sample it (`engines/remote-account-usage.ts:25-27`).
- **Store load in SQLite beside `engine_spend`, prune on write.** The JSON history pattern rewrites the whole file per sample
  and caps at 2 500 points (`shared/claude-usage-history.ts:43`), which does not fit 10 s samples.
- **Put host load in the walk twice.** The snapshot informs the model; a hard refusal in `board-walk/apply.ts` enforces it,
  because the repository's rule is that "off" must not depend on prose (`board-walk/settings.ts:22`). Today the "one start
  per tick" limit is prose (`template/board-walk.md:147-150`).
- **Do not build the layer as a plugin.** A plugin could hold the page, sampler and queue, but has no verb for prompt lines,
  skills, command hooks or the walk snapshot (`plugins/host/index.ts:31-40`). Keep the layer in core; the *backend* is the
  part that could be a plugin, and for that the host needs a process verb it does not have.
- **Copy Calendar for the switch and Auto-Dispatch for the page, but invert the default.** Calendar is on unless disabled
  (`shared/calendar-config.ts:34`); work grants must be off unless enabled. Add the route to the scoped table in the same
  change, or scoped sessions get a refusal (`gateway/department-scope/rules.ts:6`).
