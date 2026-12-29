# Tasks: Work Grants

**Input**: [plan.md](plan.md), [spec.md](spec.md), [contracts/host.md](contracts/host.md), [contracts/gateway.md](contracts/gateway.md).

Each stream is one pull request into `spec/work-grants`. A stream may not change a contract by itself: it asks the owner of the plan.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`. New code lives in `G/work-grants/`. Tests ship with each task.
Tests that need systemd skip with a reason where there is none, and use units and a state directory of their own.

## Stream A: grants on the host (US1, US3; FR-001, 002, 004–009, 014–018, 024)

- [ ] T010 `host-state.ts`: state directory, policies (atomic write, effective policy), `grants.db` and its schema.
- [ ] T011 `admission.ts`: the pure rules. Tests for each rule, the half-size start, ageing at ten minutes, a dead waiter, a kept place.
- [ ] T012 `G/cli/grant.ts` and its registration: `run`, `list`, `cancel`, `check`, `sync`; exit codes; secret removal.
- [ ] T013 Command backend, with the stand-in script tests: pass, fail, cancel, cannot start, ignores `INT`.
- [ ] T014 Enforced backend: slices, scope, limit read-back, supervisor. Tests on real systemd: cap holds, two grants share the budget,
      caller killed, engine killed with the caller alive, session scope stopped, run limit, leftover children, exit code, nested grant.
- [ ] T015 `sync`: load split from cgroup files and `/proc/stat`, cursor, lost grants, turning off.
- [ ] T016 `scripts/test-core-budget.mjs` steps aside under a grant or an allowance; vitest under a 4-CPU grant uses 4 workers or fewer.

## Stream B: Docker proof (US6; FR-019)

- [ ] T020 In a throwaway virtual machine (never the build host's own Docker): prove or disprove that a system slice with a CPU ceiling set as
      Docker's `cgroup-parent` holds `docker run`, `docker run` in a script, Compose, the API and image builds. Record commands and
      numbers in `research/docker-ceiling.md`. Deliver the exact steps to do, check and undo it, and what restarting stops.

## Stream C: gateway (US4, US5, US7; FR-010, 014, 020–025)

- [ ] T030 Config type, validation by path, defaults by CPU count, live reload, `workGrantsEnabled` in features.
- [ ] T031 Tables, host loop, policy push on change and before a session starts, idle stop, no wake.
- [ ] T032 API routes, event, department-scope listing, cancel, host check with the administrator's steps from T020.
- [ ] T035 Prompt line, platform snapshot, skill text and its on/off sync, scoped departments, remote sessions.
- [ ] T036 Auto-Dispatch snapshot field and a line on it in the rules template's data description.

## Stream D: sessions and wrapping (US2; FR-010–013, 026, 027)

- [ ] T033 `wrap.ts` with its defaults and tests (quotes, `&&`, pipes, redirects, `cd`, env prefixes, heredocs left alone), and the Claude hook reply.
      Prove a wait longer than the shell tool's limit does not fail the work.
- [ ] T034 The same in both OpenCode plugins, with the command timeout not counting the wait.
- [ ] T040 The prelude and the one helper for every local engine start, and `remoteLaunchCommand`. Off gives byte-identical arguments.
- [ ] T041 Stop and cleanup end the session's scope. Prove hooks, stop and terminal work at the allowance, and a killed engine's leftovers end.

## Stream E: web (US4, US5; FR-023)

- [ ] T050 Work page as concept A, desktop and phone, light and dark, from the API contract with recorded sample replies until stream C lands.
- [ ] T051 Settings › Work: switch, a card per host, numbers with the sum warning, state and reason, uncovered sessions, Docker step, wrap
      switch, heavy commands.
- [ ] T052 Nav, tab, palette and phone entry, only while the feature is on.

## Integration (after A to E)

- [ ] T042 Off is unchanged (SC-005): same launch arguments, prompt, skill list and units as `main`.
- [ ] T060 Load test for SC-001 and SC-002, and fifty mixed endings for SC-003, on real hardware. Numbers in `research/load-test.md`.
- [ ] T061 Twenty agent runs for SC-004 across Claude and OpenCode.
- [ ] T062 `docs/work-grants.md`, `docs/configuration.md`, `docs/cli.md`, engines covered by wrapping, screenshots on the pull request.
- [ ] T063 One full suite, then the last review.

Order: A, B, C, D and E start together against the contracts. D and C import A's `host-state.ts` once A's first push is up. Integration waits for all.
