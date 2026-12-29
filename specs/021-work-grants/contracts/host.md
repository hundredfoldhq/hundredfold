# Contract: on the host

## Command line

| Command | Does |
|---|---|
| `hundredfold grant run [--cpus N] [--time 90m] [--wait 25m] -- <cmd> [args]` | waits, runs, returns the command's exit code |
| `hundredfold grant run … --shell '<line>'` | the same, for one shell line (what automatic wrapping uses) |
| `hundredfold grant list [--json]` | running and waiting on this host |
| `hundredfold grant cancel <id>` | ends a waiting or running grant, recorded as cancelled by the operator |
| `hundredfold grant check [--json]` | what this host can enforce, and what is missing, with the command to fix it |
| `hundredfold grant sync` | for the gateway: JSON on standard input, JSON on standard output (below) |

All messages of our own go to standard error, prefixed `hundredfold grant:`. Standard output belongs to the work.

| Exit code | Meaning |
|---|---|
| the command's own | it ran |
| 75 | still waiting at the wait limit. The message says so, that no work ran, and that asking again within ten minutes keeps the place |
| 69 | this host cannot run grants, with the reason. No work ran |
| 124 | stopped at the run limit |
| 130 | cancelled |

A command can itself exit with one of these codes, so the message on standard error is what tells them apart.

With no policy on the host (the feature is off) `grant run` runs the command directly and says nothing.

## Environment

Given to the work: `HUNDREDFOLD_GRANT_ID`, `HUNDREDFOLD_GRANT_CPUS`, and, unless already set by the caller,
`CARGO_BUILD_JOBS`, `CMAKE_BUILD_PARALLEL_LEVEL`, `GOMAXPROCS`, `OMP_NUM_THREADS`, `PYTEST_XDIST_AUTO_NUM_WORKERS`,
`VITEST_MAX_WORKERS`.

Given to a session by the prelude, only once it is inside its allowance: `HUNDREDFOLD_SESSION_CPUS`,
`HUNDREDFOLD_SESSION_UNIT`, `HUNDREDFOLD_ENGINE_PID` (`<pid>:<start time from /proc>`).

## State

`${XDG_STATE_HOME:-~/.local/state}/hundredfold/grants/`, mode 0700. Local to the host and never opened from another one.

- `policies/<gateway>.json`: one per gateway, replaced atomically. The effective policy takes the smaller of each number over all
  of them; two different backends is an error that names both.
- `grants.db`: WAL, one `grants` table.

```
id, seq, gateway, session, employee, todo, cwd, command, request_key,
cpus_asked, cpus, backend, state, asked_at, seen_at, started_at, ended_at,
exit_code, cpu_ms, reason, caller_pid, caller_start, unit, boot_id, revision
```

`request_key` = hash of session, directory and command. `command` is stored with secrets removed. `revision` rises on every change
and is the cursor for `sync`. Ended rows are dropped after 7 days; the gateway keeps its own for 30.

States: `queued → running → finished | failed | cancelled | timed-out`, `queued → gave-up | cancelled`, and `lost` for anything whose
process, scope or boot is gone without an ending recorded.

## Admission (pure, clock injected)

Input: waiting rows, running rows, policy, now. Output: the row to start and its CPUs, or none.

1. A waiting row with no live caller, or not seen for ten seconds, is skipped. It keeps its `seq` for ten minutes, then becomes
   `gave-up`.
2. Order: rows that have waited ten minutes, by `seq`; then rows of sessions with nothing running, by `seq`; then the rest.
3. Only the first is considered. It starts if the free CPUs are at least half of what it asked for (at least 1), with
   `min(asked, free)`.
4. `asked` is cut to the budget. For the command backend the unit is one grant, and the budget is how many may run at once
   (none set: no limit).

A running row counts as held until its scope is gone, whatever its state says.

## Units (enforced)

All are systemd **user** units. Names are ours alone.

| Unit | Limit |
|---|---|
| `hundredfold-grants.slice` | grant budget |
| `hundredfold-sessions.slice` | session ceiling |
| `hundredfold-session-<8 of session id>-<random>.scope` | session allowance |
| `hundredfold-grant-<id>.scope` | the grant's CPUs, `RuntimeMaxSec`, `BindsTo` and `After` the caller's session scope when it has one |

Before the work starts, the supervisor reads `cpu.max` of its own cgroup and of the slice. If either is missing or higher than the
policy, it sets them again once, then fails with 69.

Supervisor: starts the work with the caller's input, output and terminal; passes signals on; once a second checks the caller and the
engine by pid **and start time**; on any ending sends `TERM` to everything else in the scope, then `KILL` after three seconds; writes
`cpu_ms` from `cpu.stat`, the ending and the exit code; exits.

## Command backend

`command` is a list of words. The work is appended: its own words, or `sh -c <line>` for `--shell`. Run in the same directory with the
same input and output. Ending it: `INT`, thirty seconds, `TERM`, five seconds, `KILL`. If `INT` was not enough the ending is recorded with
the reason "ended here, remote state unknown". A command that cannot be started is 69.

## `sync`

In: `{ gateway, policy | null, cursor, live: [session ids] }`. `policy: null` turns this gateway off on the host.

Out: `{ version, state, reason, cursor, grants: [rows changed since cursor], load, uncovered }`

`load` = `{ at, cpus, usedMs: { grants, sessions, containers, other }, intervalMs, waiting }`. Used times are differences since the
previous sample, which the host keeps, so one call never sleeps. `containers` is null where the host cannot tell. `uncovered` is the
number of `live` sessions with no scope. A call also marks lost grants and clears dead scopes.
