# Tasks: Work Grants

**Input**: [plan.md](plan.md), [spec.md](spec.md), [contracts/host.md](contracts/host.md), [contracts/gateway.md](contracts/gateway.md).

Each stream is one pull request into `spec/work-grants`. A stream may not change a contract by itself: it asks the owner of the plan.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`. New code lives in `G/work-grants/`. Tests ship with each task.
Tests that need systemd skip with a reason where there is none, and use units and a state directory of their own.

## Stream A: grants on the host (US1, US3; FR-001, 002, 004–009, 014–018, 024)

- [ ] T010 `host-state.ts`: state directory, policies (atomic write, effective policy, 0 as no limit), `session.env`,
      `grants.db` and its schema. The directory comes from the password database.
- [ ] T011 `admission.ts`: the pure rules. Tests for each rule, the half-size start, ageing at ten minutes, a dead waiter, a kept place, a second identical
      request, a person's request, and a request or `sync` arriving after admission but before the scope exists, and live scopes with no row (nothing is given out twice).
- [ ] T012 `G/cli/grant.ts` and its registration: `run`, `list`, `cancel`, `check` (lingering included), `sync`; `--auto`, with tests that work exiting 69 runs once and that a grant
      cancelled before it starts does not run; the smallest of the three wait limits; exit codes; secret removal;
      nesting on both backends.
- [ ] T013 (SC-006, with T014) Command backend, with the stand-in script tests: pass, fail, cancel, cannot start, ignores `INT`.
- [ ] T014 Enforced backend: slices, scope, limit read-back, supervisor. Tests on real systemd: cap holds, grants together keep to the budget, Node inside a grant
      reports the grant's CPUs,
      caller killed, engine killed with the caller alive (also with no allowance), session scope stopped, run limit, leftover children, dead supervisor, a scope that is stopping but still
      busy counts as held, exit code.
- [ ] T015 `sync`: load split from cgroup files and `/proc/stat`, cursor (also from a database made again), lost
      grants, turning off with and without another gateway's policy left (its running grants keep
      or lose their cap), off and on again with grants running, a cap removed part-way is put back.
- [ ] T016 `scripts/test-core-budget.mjs` steps aside under a grant or an allowance; vitest under a 4-CPU grant uses 4 workers or fewer.

## Stream B: Docker proof (US6; FR-019)

- [x] T020 In a throwaway virtual machine (never the build host's own Docker): prove or disprove that a system slice with a CPU ceiling set as
      Docker's `cgroup-parent` holds `docker run`, `docker run` in a script, Compose, the API and image builds. Record commands and
      numbers in `research/docker-ceiling.md`. Deliver the exact steps to do, check and undo it, and what restarting stops.

## Stream C: gateway (US4, US5, US7; FR-010, 014, 020–025)

- [ ] T030 Config type, validation by path, the gateway id, live reload, `workGrantsEnabled` in features.
- [ ] T031 Tables, host loop, policy push on change and in the background when a session starts (which never waits), idle stop, no wake.
- [ ] T032 API routes, event, department-scope listing, cancel, host check with the administrator's steps from T020.
- [ ] T035 Prompt line, platform snapshot, skill text and its on/off sync, scoped departments, remote sessions. The skill says
      to ask again at once after an interruption or a "still waiting", so the place is kept.
- [ ] T036 Auto-Dispatch snapshot field, which explains itself (`hostsNote`); the shipped rules text stays as it is.

## Stream D: sessions and wrapping (US2; FR-010–013, 026, 027)

- [ ] T033 `wrap.ts` with its defaults and tests (quotes, `&&`, pipes, redirects, `cd`, env prefixes, `yarn test` against the builtin `test`, heredocs left alone), and the Claude hook reply.
      Prove a wait longer than the shell tool's limit does not fail the work.
- [ ] T034 The same in both OpenCode plugins, with the command timeout not counting the wait. On OpenCode 2.6+ in server mode the
      ten-minute limit stays and a wait gives up after four (gateway contract, "Long waits"). Stopping the session, or a turn waiting on the granted
      command, ends the grant: prove it for a waiting and a running one. Test every OpenCode version with a short timeout asked by the model.
      Record the runs (versions, commands, timings) in `research/long-waits.md`.
- [ ] T037 The command policy judges the command inside `grant run`, both forms, on Claude and both OpenCode plugins.
- [ ] T040 The prelude and the one helper for every local engine start, and `remoteLaunchCommand`. Off gives byte-identical arguments.
- [ ] T041 Stop and cleanup end the session's scope; closing an idle terminal does not. The daemon and restart helper leave it: a gateway
      restarted from inside a session survives that session's stop, unlimited. Prove hooks, stop and terminal work at the allowance, and after a
      killed engine its grants end and its detached children stay inside the allowance.

## Stream E: web (US4, US5; FR-023)

- [ ] T050 (SC-007) Work page as concept A, desktop and phone, light and dark, from the API contract with recorded sample replies until stream C lands.
- [ ] T051 Settings › Work: switch, a card per host, numbers with the sum warning, the number in force when another gateway's is
      smaller, state and reason, lingering, uncovered sessions, Docker step, wrap
      switch, heavy commands.
- [ ] T052 Nav, tab, palette and phone entry, only while the feature is on.

## Integration (after A to E)

- [ ] T042 Off is unchanged (SC-005): same launch arguments, prompt, skill list and units as `main`.
- [ ] T060 Load test for SC-001 and SC-002, and fifty mixed endings for SC-003, in a throwaway virtual machine
      with the numbers scaled to it (it fills every CPU and restarts the host, so never on the build host). Numbers in `research/load-test.md`.
- [ ] T061 Twenty agent runs for SC-004 across Claude and OpenCode.
- [ ] T062 `docs/work-grants.md`, `docs/configuration.md`, `docs/cli.md`, engines covered by wrapping,
      what stopping a session now ends, the OpenCode 2.6+ server mode limit, and that on OpenCode a new message stops a granted
      command that is waiting or running unless it is queued, screenshots on the pull request.
- [ ] T063 One full suite, then the last review.

Order: A, B, C, D and E start together against the contracts. A's first push is the types and
`host-state.ts`, which C and D import. Integration waits for all.
