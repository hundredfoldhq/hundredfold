# Implementation Plan: Work Grants

**Branch**: `spec/work-grants` | **Date**: 2026-12-29 | **Spec**: [spec.md](spec.md) | **Research**: [research.md](research.md)

Contracts: [host](contracts/host.md) (command line, queue, units), [gateway](contracts/gateway.md) (config, tables, API).
Checks to run by hand: [quickstart.md](quickstart.md). Work split: [tasks.md](tasks.md).

## Summary

`hundredfold grant run -- <command>` queues on the host it runs on, in a small SQLite file, and runs the command when its CPUs
fit. On an **enforced** host the command runs in a systemd user scope with a CPU cap; on a **command** host it is handed to the
operator's external command. While the feature is on, each agent session on an enforced host starts inside a small CPU allowance,
Claude and OpenCode have recognised heavy commands rewritten to go through a grant, and every session gets one prompt line and a
skill. The gateway writes each host's policy, samples its CPU and collects its grants in one periodic call, stores both, and
serves a Work page and a Settings section. Off by default.

## What already exists (Principle VII)

Lines verified at the merge of `origin/main` into this branch on 2026-12-29. `G/` = `packages/hundredfold/src/`,
`P/` = `packages/hundredfold/`, `W/` = `packages/web/src/`.

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/engines/remote-stage.ts:1917` | `remoteLaunchCommand`: the shell line that `exec`s every remote engine | the session prelude goes in front of its `exec` |
| `G/engines/claude-interactive.ts:3916`, `:4031` | local Claude PTY starts | wrapped by the same prelude |
| `G/engines/claude-interactive.ts:3506` | `buildPtyEnv`, carries `HUNDREDFOLD_SESSION_ID` | the claim a grant records (FR-024) |
| `G/engines/{pi.ts:387,opencode.ts:644,opencode-server.ts:1043,codex.ts:583,codex-interactive.ts:571,grok.ts:514,grok-interactive.ts:424,hermes-acp.ts:54,hermes-interactive.ts:128,musecode-process.ts:49,musecode-interactive.ts:210,antigravity.ts:342,antigravity.ts:491,antigravity-headless.ts:40,opencode-interactive.ts:424}` | the other local engine starts | one helper that rewrites `(bin, args)` is called at each |
| `G/engines/remote-stage.ts:2050` | `REMOTE_KILL_SCRIPT`: stops the engine's process tree | kept; stopping the session's scope by name is added after it |
| `G/engines/pty-force-kill.ts:22` | walk down parent pids, local stop | kept, same addition |
| `G/engines/remote-stage.ts:140` | `sshRun`, one connection per call | carries the periodic host call |
| `G/engines/remote-stage.ts:455` | `assertRemoteVersion`: the host runs the gateway's version | the host's `hundredfold grant` can be relied on |
| `G/engines/remote-stage.ts:969` | `remoteSessionBinDir`, the instance's own `bin/` on a remote session's `PATH` | rejected: `hundredfold` is not in it. Rewritten commands use the absolute path the host reports |
| `G/gateway/hook-endpoint.ts:100` | `preToolUseRefusal`: every Claude shell command, before it runs | a rewrite is decided after the policy allows the command |
| `G/sessions/fork.ts:156`, `:313` | short forks that start an engine | the same helper |
| `P/assets/hook-relay.mjs:69` | prints `hookOutput` from the gateway's reply | **reused as is** to return `updatedInput` |
| `P/assets/opencode/command-policy/v1.js`, `v2` | OpenCode plugin that sees each shell call and imports `dist/` | extended to rewrite; `command-timeout` must not cut a granted command short |
| `G/engines/opencode-command-timeout.ts:34` | the ceiling on an OpenCode command | does not count the wait of a granted command |
| `G/sessions/context.ts:198`, `:123` | `buildContext` and the snapshot that refreshes resumed sessions | one prompt line, and the switch in the snapshot |
| `G/migrations/sync-template-skills.ts:96` | `shippedSkillNames` | the skill is left out, and removed, while the feature is off |
| `G/shared/calendar-config.ts:34` | `calendarOn` | **pattern**, with the default inverted |
| `G/shared/config.ts:279` | keys a config save may carry | gains `workGrants` |
| `G/sessions/engine-spend.ts:34` | a table that prunes itself on write | **pattern** for load samples |
| `G/shared/db.ts:280` | where module schemas are created | gains `migrateWorkGrantsSchema` |
| `G/gateway/background-refresh.ts:95` | periodic refreshes on live config | starts the host loop |
| `G/terminals/hosts.ts:150` | `employeeHosts`: the hosts employees run on | the list of hosts |
| `G/gateway/api.ts:1728` | `/api/features` | gains `workGrantsEnabled` |
| `G/gateway/department-scope/rules.ts:61` | routes a scoped session may call | the new routes are listed as refused (a grant never needs them) |
| `G/board-walk/snapshot.ts:73` | `CapacitySnapshot` | gains `hosts` |
| `G/board-hooks/command-action.ts:92` | hook commands, children of the gateway | left alone: they are the operator's own, in the reserve |
| `W/lib/nav.ts:109`, `W/routes/statistics/chart-frame.ts`, `W/routes/auto-dispatch/usage-chart.tsx` | nav, hand-written SVG charts | extended; no chart library |
| `scripts/test-core-budget.mjs:62` | this repository's shared pool of test cores | off when `HUNDREDFOLD_GRANT_CPUS` or `HUNDREDFOLD_SESSION_CPUS` is set |

## Constitution check

- **II**: rung 2. The system decides when heavy work runs. The page (rung 4) shows a decision the system already makes. Bounded
  by the budget, wait and run limits, and one switch.
- **IV**: rungs 1 and 2 (a CLI command and a skill). No MCP tool, so the manifest does not grow.
- **V**: two backends with two real users. No loader for others.
- **VI**: queue rules are pure functions with an injected clock. Unit names and limits are proven on real systemd, in tests that
  skip where there is none.
- **Public tree**: no host names, ids or paths from a real instance in code, tests, docs or screenshots.

## Decisions

1. **One code path for asking.** Hook, plugin, skill and person all end in `hundredfold grant run`. Nothing else admits work.
2. **Policy is pushed, not asked for.** The gateway's periodic call carries the policy in and brings load and grants out. It also
   runs in the background on a config change and when a session starts, and nothing waits for it. On a host with no policy file the feature
   is off, and `grant run` runs the command and says it had no grant.
3. **Prelude for sessions, `systemd-run` for grants.** A session must start even without its limit (FR-027). A grant must not run
   without its limit (FR-018).
4. **The supervisor owns a grant's life** inside the scope: checks the limits in the cgroup files, starts the work, watches the
   caller and the engine, clears up, records the end.
5. **Already under a grant is read from the process's cgroup or its ancestors**, never from the environment, which can be stale.
6. **Rewriting is conservative.** The whole command line goes through one `sh -c`. Anything the matcher does not fully parse is left
   as typed; the allowance covers it.
7. **A grant's CPUs are held by its caller or its scope**, whichever is there, so there is no moment between the two when they look free.
8. **A host is `ready` only after a live check** that starts a scope and reads its limits back. Other states are `off`,
   `not-working` (with the reason), `unreachable` and `unchecked`.
9. **Turning off** removes that gateway's policy, lifts the limits on its sessions, and lets its waiting requests
   run without a grant. With no policy left on the host, every limit there is lifted, those of running grants included.

## Risks to prove, and where

| Risk | Proven in |
|---|---|
| supervisor sees a killed engine, and its grants end; detached children stay inside the allowance | tasks T014, T041 |
| vitest sizes itself to the cap | T016 |
| hooks, stop and terminal work while a session is at its allowance | T041 |
| Docker's default parent holds `docker run`, Compose, API and image builds | T020, in a throwaway virtual machine |
| a wait does not eat the command's own time limit (Claude, OpenCode) | T033, T034 |
| off means unchanged | T042 |

## Delivery

One pull request to `main`, from this branch. Each stream below lands on it through a pull request of its own, reviewed at its
own tier, and the whole is reviewed again before it is ready.
