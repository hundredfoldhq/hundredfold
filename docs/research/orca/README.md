# Hundredfold vs Orca: an audit

> Comparison as of 2026-12-10: Orca v1.4.304 at commit 9e411c21ad2, Hundredfold at commit d75184a8d. This is a dated snapshot; facts are not updated.

**Date:** 2026-12-10.
**Versions compared:** Orca v1.4.304, source `stablyai/orca@9e411c21ad2`. Hundredfold `origin/main@d75184a8d`, npm `0.34.0-rc.0`.
**Method:** researched in six areas, one file each under `areas/`, each with a full matrix, a `path:line` for every claim and an evidence log. Where this report and an area file disagree, this report wins: see §5. Every claim is tagged [ran], [read-code] or [read-docs].

**Tags.** **[ran]** means verified by running it, isolated: temp HOME, no real credentials, never the live gateway. **[read-code]** means read in source. **[read-docs]** means vendor docs or marketing, unverified.
**Source prefixes.** `O:` is the Orca repo, `H:` is the Hundredfold repo, and `H:src/` is `packages/hundredfold/src/`. `§A` to `§E` and `§P` point to the area files (A `areas/agents-runtime.md`, B `areas/ux-install-review.md`, C `areas/work-orchestration.md`, D `areas/integrations-extensibility.md`, E `areas/security-licence-health.md`, P `areas/orca-site-pages.md`), which give the exact line for each claim.

---

## 1. Short answer

**Orca** is **Stably AI**'s *agent IDE*: a free, MIT-licensed Electron desktop app for macOS, Windows and Linux, with an `orca` CLI, a headless server mode, iOS and Android companion apps, and an optional hosted Orca Cloud (relay, push, connectors, accounts). Stably AI is the trading name of Lovecast Inc., a Y Combinator company. [read-docs] https://orca.dev/, O:LICENSE [read-code].
- It is for **one developer at a keyboard** running many coding agents in parallel.
- Its unit of work is **one git worktree per agent**. It can launch 47 agent CLIs [read-code §A], show diffs, take line notes, and commit, push and open PRs.
- "Bots" add personal always-on assistants that take work from Slack, GitHub, Linear, Gmail, Calendar and webhooks [read-docs §D].

**Hundredfold** is a **self-hosted, always-on gateway for an AI company**. It has employees with ranks and departments, a Todo ledger with owners, tiered review and recovery, cron, connectors, an MCP control plane and a web UI. Employees can run unattended on a remote test machine over SSH. [read-code §A §C §D]
- It is for **an operator who delegates**, not one who pairs. Its unit of work is a **Todo owned by an employee**, not a worktree.
- A typical deployment runs it as one gateway on an always-on machine, with employees optionally on a remote host. Teams typically create a git worktree per task by hand.

**The real difference:** Orca is a *workbench* and Hundredfold is an *organisation*.
- **Where Orca leads:** the developer's hands-on loop. It has worktrees, a diff and line-note review flow, agent breadth, event triggers, mobile push and polish.
- **Where Hundredfold leads:** the unattended loop. It has who owns what, review tiers, cross-engine and cross-account fallback, recovery after failure and restart, and an MCP control plane. It also sends no telemetry and depends on no hosted vendor service.
- **Where they overlap:** both run agents in parallel and both schedule work, and Orca's coordinator/worker "orchestration" is the closest Orca comes to delegation.

---

## 2. Side-by-side matrix

| Area | Orca | Hundredfold | Edge | Evidence |
|---|---|---|---|---|
| **Agents and engines** | Launches 47 agent CLIs from a data-driven catalogue (Claude, Codex, Gemini, Copilot, Cursor, Aider, Goose, Amp, OpenCode…). Structured chat works for about 21 of them: Claude stream-json, Codex app-server, and ACP with 19 dialects. Hooks for 23 agents and the OSC 7501 status protocol are layered on the PTY. The site says "27 supported agents", a number that appears nowhere in the repo. | 8 hand-written engines: `claude, codex, antigravity, grok, pi, hermes, opencode, musecode`. Claude runs as an interactive PTY with hooks plus a transcript tail; the others run headless as JSON. | Orca (breadth) | O:`src/shared/agent-launch/catalog/tui-agent.ts:1-48` [read-code]; launched a fake `claude` and captured its argv [ran §A]; H:`src/shared/models.ts:65` [read-code] |
| **Fallback when limited** | No fallback across agents or models. Opt-in automatic account switching works only for Claude, Codex and Antigravity, in the user's order with a 5 h cooldown. Native chat auto-continues after a reset. | Gateway-owned fallback chains across engine, account and model, with health ordering, a loop guard and hop records. Per session, `fallbackMode` can be `fallback`, `fallback-children` or `auto-resume`. Account groups are balanced by remaining headroom, with a sticky pin. | **Hundredfold** | `verify-fallback-chains.sh`: 33 passed, 0 failed [ran §A]; O:`src/main/providers/accounts/next-account-resolution.ts` [read-code] |
| **Parallelism and worktrees** | The worktree is the core primitive: `worktree create/list/ps/rm`, base-ref picker, setup scripts, shared directories, cleanup rules, live status per worktree. No global cap on agents. Hibernation is experimental. | **No git worktree concept in the gateway.** A session's cwd is the instance home, a department stage dir, or a remote stage. Engineering worktrees exist only because department instructions say to make them. Each session has a durable serial queue. Warm idle PTYs are capped at 8 by default, with no global cap on running turns. | Orca | Created and removed worktrees with `orca worktree create/rm` [ran §A]; H:`src/sessions/session-cwd.ts:20-30`, `src/engines/pty-lifecycle.ts:40` [read-code] |
| **Remote hosts** | Over SSH, Orca **installs its own server on the target host**, which then owns the worktrees, PTYs and agents. It also offers `orca serve` with pairing (Tailscale-friendly) and experimental per-workspace VM recipes (Fly, Modal, Vercel Sandbox, Docker). The `cloud/` directory holds a relay and push service, not VMs. | Per-employee `remoteHost`. Each turn is a one-shot `ssh` with a reverse tunnel for hooks and MCP, an sshfs-mounted instance home, wake-on-LAN, and a version-match preflight. Only claude, pi, opencode and musecode can run remotely. | Tie. Orca suits interactive remote development; Hundredfold suits unattended employees. | `orca serve` started locally [ran §A]; Hundredfold remote scenarios ran through the repo's ssh shim, not real SSH [ran §A]; H:`src/engines/remote-stage.ts`, `remote-wake.ts` [read-code] |
| **Session lifecycle** | A daemon owns the PTYs, so agents **survive app quit, crash and update** (not a reboot). Resume is provider-native. | A gateway restart **kills every engine process**. On boot, interrupted turns are resumed (at most 10, 15 s apart) and owed turns are replayed from durable queue rows. Running turns can be steered, soft-interrupted or interrupted at a tool boundary. | Mixed. Orca keeps processes alive; Hundredfold recovers turns, including after a reboot. | The server's self-test reported that "terminals survive an orcad restart: yes" [ran §A]; H:`src/gateway/server.ts:1368-1372`, `src/sessions/restart-resume.ts:36-37` [read-code] |
| **Desktop UX** | A full IDE: worktree sidebar, split panes, Monaco editor and diff, file explorer, embedded browser with Design mode, Tasks inbox, Automations, a status bar with usage meters and ports, and a Chat or Terminal choice per agent. | The web dashboard is the product: split panes with chat tabs, Todos board, org chart, Cron, Limits, Hooks, Notes, Skills, and a read-only `/file` viewer. The UI is English only; the "language" setting has 14 options and sets the agent's reply language, not the UI's (H:`packages/web/src/routes/settings/page.tsx:51`, `src/gateway/onboarding-policy.ts:56` [read-code]). No code editor, file explorer or embedded browser. A Tauri desktop shell exists, but no binaries are published. | Orca for code work; Hundredfold for running an organisation | Screenshots `orca-09` to `orca-27` (some not included) and `hf-01..08` [ran §B] |
| **Web UX** | The desktop app serves a browser client on `127.0.0.1:6768`, paired with a single-use link that carries the token in the URL fragment. It is the desktop UI squeezed down and is not responsive at 390 px. | Web-first and responsive: a phone layout with bottom tabs, a PWA manifest and a Workbox service worker. | **Hundredfold** | `orca-22b`, `orca-23`, `hf-03`, `hf-05` [ran §B] |
| **Mobile** | Expo/React Native apps on the App Store, Google Play and as an APK. You can watch, reply, stage and commit, and dictate. Push notifications arrive when an agent needs you. Pairing is by QR, over the Orca Relay (needs sign-in) or LAN/Tailscale. | No published app. Options are the PWA, the unreleased Tauri iOS/Android shell, Telegram, Slack, Discord and WhatsApp connectors, Claude mobile through the remote MCP, and native locked-screen voice. | Orca | Orca mobile settings captured (`orca-19`) [ran §B]; not run on a device; https://orca.dev/docs/mobile [read-docs] |
| **Review and diff flow** | Source Control view per worktree: changed files, inline or side-by-side Monaco diff, **line-anchored notes sent to an agent in one batch** ("Send N notes"), commit and push, an AI-drafted message, PR creation, and the option to send failing checks to an agent. | **No diff view.** Review is a process: a producer, a reviewer at the same tier or higher, the Todo moved to `in_review` with a review line, then the operator merges the GitHub PR. The only diffs shown in the UI are inside chat tool-call cards. | Orca on tooling; Hundredfold on accountability | Added a line note and opened the send menu (screenshots not included) [ran §B]; H:`packages/web/src/components/chat/tool-call-card.tsx` [read-code] |
| **Task tracking** | Three separate notions: orchestration Tasks (a DAG of worker jobs), bot Items (6 statuses, flat), and a GitHub/Linear/Jira issue browser with write-back. | One Todo model: 6 statuses, a tree up to 3 levels deep, sprints, labels, typed relations, comments with attachments, a runs ledger, recovery lanes, a board including a phone board, and global search. | **Hundredfold**, though Orca has the external-tracker sync | Todos, relations, labels, sprints and blocker gating exercised on a sandbox (raw sandbox output not included) [ran §C]; O:`src/shared/bots/bot-items.ts:8` [read-code] |
| **Orchestration and delegation** | A coordinator/worker mailbox: Run, Task, Dispatch, an explicit `worker_done`, `ask`, decision gates, groups like `@all`, a circuit breaker after 3 failures, nesting up to depth 4. Workers are anonymous and created per task. | Role-based: `delegate_task`, `spawn_session` and `send_to_session` with hop budgets, the Dispatcher, child-settle wakes, a review addressee, review tiers, a reconciler, quiet-watch, bounded recovery, and the hourly board walk. | Orca on worker mechanics; **Hundredfold** on who owns the work and what happens when it fails | A gate blocked and then released a task (raw run output not included); a delegation ran end to end on a sandbox [ran §C] |
| **Org model** | No ranks or departments. Persistent roles are **Bots** (SOUL.md, MEMORY.md, automations, a "Who can ask" list), one machine each. | Employees with rank, persona, engine and fallback chain; reporting lines; scoped departments with confinement and stage dirs; system employees. | **Hundredfold** | `/api/org` on a sandbox [ran §C]; H:`src/gateway/department-scope/rules.ts` [read-code] |
| **Scheduling** | RRULE or cron with presets, **event triggers** (GitHub ×21 events, Linear, Slack, Gmail, Calendar, webhooks), a **precheck** command, session reuse, a **12 h missed-run grace window** with `skipped_*` statuses, and run history. | Cron only. Each fire **is a tracked Todo**, and the board walk decides what idle capacity starts. **Runs missed while the gateway is down are not replayed.** | Orca, with Hundredfold ahead on accountability | RRULE and precheck accepted, `INTERVAL` refused [ran §C]; H:`src/cron/scheduler.ts:91-104` (checked in review) [read-code] |
| **Integrations** | Inbound work through Orca Cloud from Slack, GitHub and Linear, plus signed webhooks (`standard, github, sentry, linear, pagerduty, stripe`). Gmail and Calendar run locally. Agents get first-party verbs for Gmail, Calendar, Drive, Docs, Sheets, Linear (34 commands) and Jira (21), plus Composio for other apps. | Self-hosted connectors, each connecting out from the gateway: Slack Socket Mode, Telegram, Discord, WhatsApp. **No inbound webhooks** (`/api/webhooks` returns 404). No GitHub, Linear or Gmail triggers. | Orca on reach; Hundredfold on independence from a vendor | `orca agent-context` lists 434 commands; the sandbox answered 404 on `/api/webhooks` [ran §D]; O:`src/shared/connector-webhook-contract.ts:42-49` [read-code] |
| **Agent-facing API and MCP** | A large CLI (434 commands) that agents learn through skills. **Orca exposes no MCP server of its own.** It consumes MCP through a host-level list and an encrypted credential relay. `orca mcp connect` is only a bridge, and it answers with no tools of its own. | An MCP server with 49 tools (53 with Notes on). A remote `/mcp` endpoint behind Cloudflare Access, off by default, with 32 tools (36 with Notes on). Department-scoped toolsets, capability tokens bound to a session, and env scrubbing for third-party MCP servers. | **Hundredfold** on the control plane; Orca on dev-environment verbs | Listed the stdio tools [ran §D]; review listed the remote `/mcp` tools with Notes off and on [ran]; O:`src/main/mcp-servers/agent-files/mcp-connect-bridge.ts`, `mcp-no-tools-server.ts` [read-code] |
| **Browser and computer use** | An embedded browser per worktree that agents drive: accessibility refs, network interception, profiles, extensions, Design mode. Desktop computer use on macOS, Windows and Linux through native helpers (beta). iOS and Android emulator control. | The Playwright MCP browser server by default. The interactive Claude engine is always launched with `--chrome` (Claude in Chrome). No embedded browser, no computer use. | Orca | H:`src/engines/claude-interactive.ts:527` (checked in review), H:`src/mcp/resolver.ts:132-150` [read-code]; O:`native/computer-use-*` [read-code] |
| **Memory** | Curated per-bot `MEMORY.md` with typed lines (Rule, Prefers, Decided, Lesson, Fact), a **nightly tidy-up with Undo**, and a "look around" pass. Full-text search across session transcripts. | Shared Notes under `knowledge/` with substring search, a `state.md` per department, and global ⌘K search. No automatic memory upkeep. | Orca on curation; Hundredfold on shared team knowledge | O:`src/main/bots/bot-memory-tidy-up.ts` [read-code]; H:`src/notes/store.ts` [read-code] |
| **Auth, accounts and usage limits** | An optional Orca account through PropelAuth, required for Relay and connectors. Org sign-in can be enforced through an MDM policy. Usage meters for **13 providers**, with credits and an 80% warning. No spend caps. | Local accounts (owner, members, invites, grants, department scope), and auth is on by default on a fresh gateway. Usage collectors for Claude, Codex, opencode and Muse **drive scheduling and fallback**. A per-turn spend ledger. `budgetUsd` is stored but never enforced. | Hundredfold for multi-user and acting on usage; Orca for meter coverage | Pairing and auth on a fresh install (`hf-06`) [ran §B]; https://orca.dev/privacy [read-docs §P]; O:`src/main/rate-limits/providers/` [read-code] |
| **Security** | **Not a sandbox.** Agents get permission-bypass flags by default ("Yolo"). Secrets live in the OS keychain, AWS or 1Password and are injected at spawn. Pairing tokens and an X25519 relay with an E2E payload. Plugins are sandboxed and capability-gated. Signed and notarised installers, a dependency-security CI gate, SECURITY.md. | **Not a sandbox either.** Claude is launched with `--dangerously-skip-permissions` and with `AskUserQuestion` disallowed. Plugins have full authority. No secrets vault. Department scoping, session capability tokens and env scrubbing. No SECURITY.md, no dependency-audit job, no dependabot. npm Trusted Publishing (OIDC) without provenance. | Orca on hygiene and supply chain; Hundredfold on in-house authority boundaries | H:`claude-interactive.ts:530-531` (checked in review) [read-code]; no SECURITY.md or dependabot on Hundredfold main (checked in review) [read-code §E]; O:`.github/workflows/dependency-security.yml` [read-code] |
| **Privacy and telemetry** | **PostHog telemetry is on by default for fresh installs** (opt-out). Existing pre-telemetry users got a pending banner instead. DO_NOT_TRACK, CI, an env var or MDM turn it off. The hosted services (relay, connectors, push, Cloud Sandboxes, shares) hold metadata or content, with no numeric retention periods. | **None.** There is no analytics SDK and no hosted dependency. | **Hundredfold** | O:`src/shared/telemetry/telemetry-settings-types.ts:36` ("New users: true at install") and `loaded-cohort-migrations.ts:311` (checked in review) [read-code]; the switch read `aria-checked=true` on first run [ran §B]; https://orca.dev/privacy [read-docs §P] |
| **Install and onboarding** | Signed release assets for every OS, a Homebrew cask, app stores, and self-update (default: check and notify). A 4-step onboarding, an "N of 8" checklist and a tooltip tour. The first run auto-launched the only agent it detected. | **The documented `npm install -g hundredfold` installs a 0.0.0 placeholder with no `bin`.** The real build exists only at `hundredfold@next` (0.34.0-rc.0). The Homebrew formula pins 0.33.3, which is not on npm. There are no GitHub releases. Once installed: a pairing code, then a 5-step wizard that does not check whether any engine is usable. | **Orca, strongly** | `npm view hundredfold dist-tags` returns `{latest: 0.0.0, next: 0.34.0-rc.0}` [ran §B, reproduced in review]; H:`README.md:68`, `Formula/hundredfold.rb:4` [read-code] |
| **Footprint** | AppImage 273 MiB. The process tree at idle is about 1.1 GB RSS, plus a 125 MB daemon. | npm package 19.5 MB, about 238 MB with dependencies. The gateway at idle is about 168 MB RSS, not counting the browser tab. | **Hundredfold** | `smaps_rollup` [ran §B] |
| **Extensibility** | `orca-plugin.json` v2 with 4 execution profiles and 15 kinds of capability grant, approved by the user at install. Plugin hooks can deny or rewrite prompts and tool calls. Git-backed catalogues (about 950 entries listed), a listing policy and a kill list. Version-matched skills. | Drop-in plugin directories with a server half that adds gateway routes, but **no sandbox and no capability grants** (all 13 host verbs are granted). Board hooks on `todo.*` events. Skills, custom MCP servers, engines, and versioned instance migrations. | Orca on safety and distribution; Hundredfold on the backend surface and board hooks | H:`src/plugins/host/permissions.ts:1-50`, `docs/plugins.md:7` [read-code]; O:`docs/reference/plugin-manifest.md` [read-docs] |
| **Pricing and licence** | MIT, © Lovecast Inc. The app is free. Enterprise is "get in touch", shows SOC 2 *readiness* badges and publishes no price. Hosted services fall under separate terms (Delaware law). In practice it is **open core**: the Orca Cloud backend lives in a private repo. | MIT (the upstream project's contributors and Hundredfold contributors, with a NOTICE crediting upstream). Fully self-hosted, no hosted tier. Cost is the user's own engine subscriptions and API keys. | Tie on licence; Hundredfold is more open | O:`LICENSE`, H:`LICENSE` [read-code]; https://orca.dev/enterprise and https://orca.dev/terms [read-docs §P] |
| **Project health** | 171,533 stars, about 1,037 contributors, 100 releases from 2026-09-27 to 2026-12-10, about 9.7k commits in 30 days, 58 CI workflows, about 5.4k test files. | 1 star, about 22 contributors, 976 commits in 30 days, 5 CI workflows, about 1.9k test files, no tagged releases. | Orca | `gh api repos/stablyai/orca` and `git log` counts [ran §E] |

---

## 3. Differences

### Orca has, we don't
1. A worktree diff view with line-anchored notes sent to an agent in one batch, plus commit, push and PR from the UI [ran §B].
2. A git worktree lifecycle owned by the tool: create, base ref, setup scripts, cleanup rules [ran §A].
3. Inbound event triggers: signed webhooks with adapters, 21 GitHub events, Linear, Slack, Gmail and Calendar [read-code §D].
4. Cron catch-up: a 12 h grace window and `skipped_*` statuses [read-code §C; only the 720-minute default was seen in a run], and a precheck command that skips a run when there is nothing to do [ran §C].
5. Agents that survive a restart of the app or daemon [read-docs §A, plus the server's own self-check message; nobody restarted orcad].
6. Breadth: 47 agent CLIs, ACP with 19 dialects, usage meters for 13 providers [read-code §A].
7. Mobile apps with push for "agent needs input", native desktop notifications and an Activity inbox [ran §B, read-docs].
8. Sandboxed, capability-gated plugins with a catalogue [read-docs §D].
9. Curated agent memory with a nightly tidy-up and Undo [read-code §C].
10. An embedded browser that agents drive, desktop computer use, and emulator control [read-code §D].
11. Supply-chain hygiene: signed installers, a dependency-audit gate, SECURITY.md, a scan of its cloud code [read-code §E].
12. A packaged install that works as documented, self-update, and an onboarding checklist [ran §B].
13. Decision gates as objects, and an orchestration eval benchmark with roughly 90 scenarios [ran §C, read-code].

### We have, Orca doesn't
1. Cross-engine, cross-account and cross-model fallback chains, per-session fallback modes, and headroom-balanced accounts [ran §A: 33/33].
2. An organisation: employees, ranks, reporting lines, scoped departments, review tiers, a review addressee [read-code §C].
3. A real tracker: a Todo tree, sprints, relations, a runs ledger, recovery lanes, and cron fires recorded as Todos [ran §C].
4. Unattended recovery: a reconciler, quiet-watch, bounded recovery, restart-resume, owed-turn replay [read-code §A §C].
5. An MCP control plane: 49 stdio tools [ran §D], plus a remote `/mcp` endpoint with 32 tools (36 with Notes on) and a route allow-list [read-code §D; review listed the tools, but the endpoint was not run end to end behind Cloudflare Access].
6. Operator alerts to a connector: board-hook `notify` actions that can match a Todo reaching `in_review` on the operator's desk (filters on `to`, `assignee: operator` and `reviewAddressee`), plus an operator alert channel with per-event mutes (`notifications.events`). [read-code] H:`src/board-hooks/actions.ts:27-31`, `src/shared/board-hooks-config.ts:23-33`, `src/sessions/operator-notification.ts`, `src/shared/config-types.ts:44`.
7. Self-hosted connectors with no vendor relay, including WhatsApp and Discord, plus board hooks [read-code §D].
8. Zero telemetry and zero hosted dependency [read-code §E §B].
9. Multi-user accounts with grants and department scope, and auth on by default [read-code §E].
10. A responsive web UI and PWA [ran §B], and hands-free voice [read-docs §B].
11. Unattended remote employees: wake-on-LAN, sshfs home, version-match preflight [read-code §A].
12. A footprint about 7 times smaller at idle [ran §B].

### Both do it, one clearly better
- **Review:** Orca is better as a tool, and Hundredfold is better for recording who reviewed what.
- **Scheduling:** Orca is better on triggers and on tolerating downtime. Hundredfold is better on accountability.
- **Multi-account:** Orca has the better UI and covers more providers. Hundredfold balances better and acts on usage.
- **Remote:** Orca is better for a human at the keyboard, Hundredfold for headless employees.
- **Notifications:** Orca has native desktop and mobile push and an inbox. Hundredfold can already alert the operator through a connector, via board-hook `notify` and the alert channel with per-event mutes, but it has no browser or Web Push notifications. `notifications.present` is declared but has no caller (H:`packages/web/src/platform/adapters/web.ts:67` [read-code]). Orca is better on reach, and the gap is narrower than the headline suggests.
- **Mobile:** Orca has native apps. Hundredfold has the better phone web layout.
- **Plugins:** Orca is better on safety and distribution. Hundredfold is faster to write one for.
- **Memory:** Orca is better on curation. Hundredfold is better on shared knowledge.

---

## 4. Recommendations, ranked

Effort: S is under a day, M is 1 to 5 days, L is over a week. "Design review" marks items that need one: new architecture, something irreversible, or something public.

| # | Kind | What | Effort | Why |
|---|---|---|---|---|
| 1 | **Build (fix)** | **Fix the install and release path.** Publish a working `latest` on npm, or change the README to `@next`. Fix `Formula/hundredfold.rb`, which points at 0.33.3, a version not on npm. Publish through the existing tag-triggered Trusted Publishing workflow, which attests provenance on its own: the repo has 0 tags, so `0.34.0-rc.0` did not come from it and has no attestation. Re-run the README quickstart on a clean machine. | S (needs a release decision) | Every newcomer hits this first, and today it fails. It is public and touches the release process, so it needs a release decision. |
| 2 | Build | **Cron catch-up with a grace window**, plus an optional **precheck** command. | M + S | Today a cron fire missed during downtime disappears without a trace. Orca's design is small and proven (O:`src/main/automations/dispatch/dispatch-refusal.ts:143-171`). The precheck saves an engine turn whenever a run has nothing to do. |
| 3 | Build | **Inbound webhooks** (HMAC signature, a secret per hook, a call log, an action that creates a Todo or spawns a session), with a GitHub adapter first. | M–L, design review (public exposure) | The largest functional gap. It makes PR, CI and Sentry events Todo sources without a vendor relay. |
| 4 | Build | **A Changes panel on the Todo:** a read-only diff of the Todo's PR (M), then line-anchored notes sent as one batch to the owning session (L). | M then L | Orca's best review idea, and it fits the existing review and `in_review` flow. |
| 5 | Build | **Browser notifications and Web Push** through the existing `sw.js` (the `notifications.present` capability is declared but nothing calls it), plus a documented, shipped-by-default board-hook recipe: `notify` on `to: in_review` with `reviewAddressee: operator`. | S–M | Connector alerts with per-event mutes already exist. What's missing is the browser and phone push, and making the hook the default rather than something you configure. |
| 6 | Build | **Supply chain:** SECURITY.md, and `pnpm audit`/OSV in CI with dependabot. Provenance comes with #1. | S each | Cheap, and expected of a public repo. |
| 7 | Borrow | **Plugin capability grants** (the gate already exists and grants everything), plus manifest strictness and `engines.hundredfold`. | M + S | Makes our "not a sandbox" plugin posture honest. |
| 8 | Borrow | **A git worktree helper per Todo** for engineering departments: create from `origin/main`, record it on the session, clean it up. | M | This is done by hand today. Owning it in the gateway makes it observable and lets it reap stale ones. |
| 9 | Build | **Gateway restarts that keep turns alive:** an out-of-process PTY or engine host. | L, design review | The one runtime property Orca has that we lack. Restart-resume only softens the loss. |
| 10 | Borrow | **Small onboarding wins:** check engines in the wizard and warn when none is usable; `hundredfold pair` prints a link with the token in the fragment plus a QR; an "N of M" checklist; stamp "asked by X via connector" on Todos. | S each | Low cost, and they make a fresh instance feel much better. |
| 11 | Borrow | **Decision gates as a Todo primitive** (the first answer wins), and an **orchestration eval benchmark** with scripted scenarios and pass-rate intervals. | M each | A machine-readable "waiting on a decision", and a regression signal for delegation behaviour, which today only review rounds provide. |
| 12 | Borrow (design) | **Typed memory lines and a tidy-up pass** for department state. Start with the line-kind convention in `state.md` (S). | S then L, design review | A hand-kept state file drifts. |
| 13 | Borrow | **An agent catalogue and a generic ACP engine**, once we want more engines. | L, design review | One protocol client plus small dialects would reach about 19 agents. Not worth it before a need exists. |
| 14 | Build | **Enforce `budgetUsd` or drop the column.** | S–M | It is stored today with no enforcer, which looks like a guarantee we don't give. |
| — | Skip | A hosted relay, push and connector cloud; an Electron app or React Native app (ship the Tauri shell or PWA instead if wanted); an embedded editor, browser or Design mode; desktop computer use; emulator control; cloud VM recipes; default-on telemetry; Linear/Jira sync (Todos are the system of record); a public plugin catalogue (until #7 exists); Orca's ordered account switching (ours is a superset). | — | They don't fit a self-hosted, headless gateway, or we already have something better. |

### Are the two worth using together?
**Yes, narrowly, as complements: Orca as the operator's review workbench, Hundredfold as the organisation.**
- Orca's SSH mode installs its server on a host and shows worktrees, diffs and terminals there. On paper that lets the operator open employees' worktrees on the remote host in Orca, read diffs, and run things. **This is untested**: no run touched SSH or a real host.
- **Do not let Orca launch agents against Hundredfold's work.** Orca's agents and notes bypass the Todo ledger, review tiers and fallback chains, and they launch with permission bypass by default.
- **If someone tries it:**
  - Turn telemetry off (`ORCA_TELEMETRY_DISABLED=1`).
  - Keep it off the gateway machine.
  - Expect a persistent daemon (about 125 MB) on the remote host.
  - Watch the CPU if the machine is shared.
- **Lower priority than recommendations #4 and #5,** which bring Orca's best review and attention ideas into Hundredfold itself.
- **Another untested pairing:** an Orca-launched Claude could in principle use Hundredfold's remote `/mcp` endpoint to read and write Todos.

---

## 5. Corrections made during synthesis
- **Telemetry default.** Area E said Orca is "opt-in by banner". The code says fresh installs default to on (`telemetry-settings-types.ts:36`, `loaded-cohort-migrations.ts:311`), and the banner applies only to pre-existing users. Area B's first run agrees (the switch read `aria-checked=true`). The matrix uses the corrected statement.
- **Browser use.** Area D said engines "can pass `--chrome`". In fact the interactive Claude engine always does (H:`claude-interactive.ts:527`).
- **"27 supported agents"** is site copy. The repo has 47 launch ids and the docs table has 42 rows [read-code §A].
- **SOC 2.** The enterprise page shows SOC 2 "readiness" badges, not a stated certification [read-docs §P].
- **Corrections from second-round review:**
  - Hundredfold's UI is English only. The 14-option "language" setting is the agent's reply language. Area B said "13 UI languages".
  - The remote `/mcp` endpoint lists 32 tools by default and 36 with Notes on.
  - Hundredfold already alerts the operator through board-hook `notify` and the alert channel with per-event mutes. Recommendation #5 was rescoped to match.
  - Three items tagged [ran] were re-tagged [read-code] or [read-docs].

## 6. Not checked
- **Time to first agent turn**, any real agent turn, and the live "needs input" path, on either product. There were no credentials, by rule.
- **Orca mobile apps** on a device, push delivery, the Relay, Bots, the Orca Cloud connectors, Gmail and Calendar. These need sign-up, which was not done.
- **Orca's SSH mode**, remote server pairing across two hosts, VM recipes, computer use, Design mode, dictation, and a packaged `.deb` or `.rpm`. Orca was not tested on macOS or Windows.
- **Orca's live telemetry payloads**: what was actually sent was not intercepted.
- **The "use together" setup** in §4.
- **Hundredfold's real SSH remote path:** wake-on-LAN, sshfs, and the remote `/mcp` behind Cloudflare Access. The remote scenarios used the repo's ssh shim.
- **Hundredfold's Telegram and Slack delivery,** board walk, board hooks and fallback cascades in a live turn. These were read in code, not exercised.
- **Absence claims** for Hundredfold: no global running-turn cap, no `budgetUsd` enforcement, no secrets vault, no memory store, no update check. Each comes from greps of main, so code under an unexpected name could exist.
- **Accessibility** of either product, and memory footprint under GPU rendering.
- **Hundredfold's release cadence.** The repo has no tags.
- **The Orca plugin count (about 950)** is approximate, from counting the fetched page.

## 7. Hygiene during the research
- Every sandbox used a temporary home, no real credentials, and was torn down afterwards.
- Areas C and D ran Orca with `DO_NOT_TRACK=1`. Area B's desktop run used fresh-install defaults, so Orca may have sent anonymous usage events from the test machine.
- Nothing was posted publicly and no accounts were created.

## 8. Files
- `areas/`: the six area files, each with a full matrix, `path:line` sources and an evidence log.
- `evidence/`: `D-orca-help.txt` (Orca's MIT-licensed CLI help, v1.4.304), `D-hundredfold-mcp-tools.json` (the stdio MCP tool names), and `screenshots/` (29 sandbox screenshots, prefixes `orca-` and `hf-`; nine Orca screenshots that show local file paths are left out).
- The raw run logs (area A's runs, area C's sandbox output) and the 455 KB Orca `agent-context` dump are not included. They carried local paths and instance ids, and the area files already quote the results.
