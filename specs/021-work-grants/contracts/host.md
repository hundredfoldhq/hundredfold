# Contract: on the host

## Command line

| Command | Does |
|---|---|
| `hundredfold grant run [--cpus N] [--time 90m] [--wait 25m] -- <cmd> [args]` | waits, runs, returns the command's exit code |
| `hundredfold grant run … --shell '<line>'` | the same, for one shell line, run by the session's own shell where `SHELL` is bash or zsh and can be run, else bash, else `sh`, with `-c` |
| `hundredfold grant run --auto …` | what automatic wrapping uses: as above, but falls back to running the work as typed when this host cannot run grants (rule below) |
| `hundredfold grant list [--json]` | running and waiting on this host |
| `hundredfold grant cancel <id>` | ends a waiting or running grant, recorded as cancelled by the operator |
| `hundredfold grant check [--json]` | what this host can enforce, and what is missing, with the command to fix it (shape below) |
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

**Falling back** (`--auto` only) is decided from the row's recorded reason, never from an exit code, because the work can exit 69 itself. It
happens only when the work was never started **and** the reason is that the host cannot run grants. It says so, and marks the host not
working for the next `sync`. A row cancelled before the supervisor claims it exits 130. Any other lost claim exits 69 and does not fall
back. Work is never started twice.

**Off** for a request means its gateway has no policy on the host, or, for a person, that no gateway has. `grant run` then runs the
command directly and prints one line saying that it ran without a grant, also when another gateway's policy is there. Work never runs
without a grant unannounced.

**The caller** is the `hundredfold grant run` process itself, by pid and start time, not the shell above it. `grant run … &` therefore
outlives the shell that started it, until the engine or session ends.

**Nested**: a `grant run` inside a grant runs its command at once, inside the outer grant. It makes no row, and `--cpus`, `--time` and
`--wait` are ignored with a line saying so. "Inside" means the process's cgroup is a grant scope, or an ancestor process (pid and start
time) is the caller of a running row. The second is the only test possible on a command host.

**Size and time**: `--cpus` and `--time` win. Otherwise `grant run` matches the command against its gateway's `heavy` rules, with the same
function automatic wrapping uses. In a shell line every command is matched, and the largest size and the longest time apply, a rule that
leaves one unset counting as the host's default. No match, or a person's request, which has no gateway and so no rules: the host's
defaults.

## Environment

Given to the work: `HUNDREDFOLD_GRANT_ID` and, on an enforced host only, `HUNDREDFOLD_GRANT_CPUS` and, unless already set by the caller,
`CARGO_BUILD_JOBS`, `CMAKE_BUILD_PARALLEL_LEVEL`, `GOMAXPROCS`, `OMP_NUM_THREADS`, `PYTEST_XDIST_AUTO_NUM_WORKERS`,
`VITEST_MAX_WORKERS`. On a command host the CPU count of the remote machine is not known, so none of the CPU variables is set.

Given to every session on a host with a backend, whether or not it has an allowance: `HUNDREDFOLD_ENGINE_PID`
(`<pid>:<start time>`) and `HUNDREDFOLD_GRANTS_GATEWAY` (the gateway id, below). Only once it is inside its allowance:
`HUNDREDFOLD_SESSION_CPUS` and `HUNDREDFOLD_SESSION_UNIT`. The folder that holds the host's
`hundredfold` command is added to the end of `PATH`.

`HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES`, set by the gateway for some sessions (gateway contract, "Long waits"): the longest `grant run` waits.
The smallest of it, `--wait` and the policy's wait applies.

**Gateway id**: eight random hexadecimal characters, made once and kept in the gateway's session database. A request takes it from
the environment. A person's request in a plain terminal has none.

## State

`.local/state/hundredfold/grants/` under the user's home **as the password database gives it**, mode 0700. `HOME` and `XDG_STATE_HOME` are
ignored: some sessions are given their own, and one that looked elsewhere would find no policy. Local to the host and never opened from
another one.

- `policies/<gateway>.json`: one per gateway, replaced atomically (shape below).
- The **effective policy** is worked out on the host from all of them. First each unset number gets its default from the host's CPU
  count. Then `grantCpus`, `grantSize`, `sessionCpus`, `sessionsCpus`, `containerCpus` and `atOnce` each take the smallest value given.
  For `sessionCpus`, `sessionsCpus`, `containerCpus` and `atOnce`, 0 or unset-without-a-default means "no limit" and is left out of the
  minimum, so it never removes another gateway's limit. `grantCpus` and `grantSize` are at least 1. `waitMinutes`, `runMinutes`, `wrap`
  and `heavy` do not merge: a request uses its own gateway's. A person's uses the smallest wait and run. Two different backends is
  an error that names both gateways: the host is `not-working` for both, so no new grant starts. No limit is lifted for it: running
  grants keep their caps, and `sessionCpus` and `sessionsCpus` stay as the `enforced` policies give them.
- `session.env`, written by `sync` for the prelude to read: the effective `sessionCpus`, worked out from the `enforced` policies only and
  "no limit" when there are none, and the folder that holds the `hundredfold` command (not the folder of the script in `cli`). Removed with the last policy.
- `grants.db`: WAL, with commits flushed to disk (`synchronous = FULL`), so a power cut loses no grant from the record (on a Mac
  the drive may still hold the newest ones in its own cache). Only the `seen_at` a waiting caller writes at each look is not. A
  `grants` table, below, and a `meta` table with a random database id, the counters behind `seq` and `revision`, and the previous
  load sample.

```
id, seq, gateway, session, employee, todo, cwd, command, request_key,
cpus_asked, cpus, backend, state, asked_at, seen_at, started_at, ended_at,
exit_code, cpu_ms, reason, caller_pid, caller_start, unit, boot_id, revision
```

`todo` is always null on the host, which does not know it: the gateway fills it in for its own.

`id` is 16 random hexadecimal characters. `gateway` and `session` are null for a person.

`request_key` = hash of session, directory and command. `command` is stored with secrets removed. `revision` rises on every change
and is part of the cursor for `sync`. Ended rows are dropped after 7 days; the gateway keeps its own for 30.

Policy, as the gateway sends it and the host stores it (`null` = unset):

```
{ version: 1, backend: "enforced"|"command", grantCpus, grantSize, sessionCpus, sessionsCpus, containerCpus, atOnce,
  waitMinutes, runMinutes, command: [words] | null, wrap: bool,
  heavy: [{ match, cpus: n|null, runMinutes: n|null }] }        // defaults and the operator's changes already combined
```

States: `queued → running → finished | failed | cancelled | timed-out`, `queued → gave-up | cancelled`, and `lost` for a running row that
is no longer **held** and has no ending. A running row is held while its boot is the current one and either its caller is alive or its
scope exists. A scope **exists** while its cgroup is there and `cgroup.events` says `populated 1`, whatever systemd calls its state: one that
is stopping still uses CPU. If that cannot be read, the row counts as held. Admission writes `running` before the scope is there, and the caller is alive for all of that time.

## Admission (pure, clock injected)

Input: waiting rows, running rows, effective policy, now. Output: the row to start and its CPUs, or none.

1. A waiting row with no live caller, or not seen for ten seconds, is skipped. It keeps its `seq` for ten minutes, then becomes
   `gave-up`. A new request with the same key takes over such a row. It never takes over one whose caller is alive: that is a second
   request, with a row of its own.
2. Order: rows that have waited ten minutes, by `seq`; then rows of sessions with nothing running, by `seq`; then the rest. A
   person's request counts as a session of its own.
3. Only the first is considered. It starts if the free CPUs are at least half of what it asked for (at least 1), with
   `min(asked, free)`.
4. `asked` is cut to the budget. For the command backend the unit is one grant, and the budget is how many may run at once
   (none set: no limit).

CPUs in use are those of every held row (above), whatever its state says, and of every live `hundredfold-grant-*.scope` that has no row (the
database was made again): its `cpu.max`, or the whole budget if it has none. Before the supervisor starts the work it claims its row again in a
transaction. If the row is no longer `running` with this caller, it starts nothing and exits 69.

## Units (enforced)

All are systemd **user** units. Names are ours alone. Slices and grant scopes belong to the host; session scopes belong to the gateway in
their name, and no other gateway changes them.

| Unit | Limit |
|---|---|
| `hundredfold-grants.slice` | none: it groups the grants, for measuring |
| `hundredfold-sessions.slice` | session ceiling |
| `hundredfold-session-<gateway>-<8 of session id>-<random>.scope` | session allowance |
| `hundredfold-grant-<id>.scope` | the grant's CPUs, `RuntimeMaxSec` = run limit + 60 s, `TimeoutStopSec` = 4 s, `BindsTo` and `After` the caller's session scope when it has one |

The grants slice has **no limit of its own**. Together, grants keep to the budget because each scope is capped at its CPUs and admission only
starts what fits. A limit on the slice would make Node report the slice's CPUs instead of the grant's (research R6). It would also catch
any mistake in the counting, so these rules stand in for it: what counts as a scope and as CPUs in use ("States", "Admission"), and
that a running grant's cap is lifted only with the last policy and is put back by `sync` (below).
When the budget is lowered, running grants keep their size and new ones wait.

Before the work starts, the supervisor reads `cpu.max` of its own cgroup. If it is missing or higher than the grant's CPUs, it sets it again
once, then fails with 69. `sync` and `check` read back the sessions slice's limit and set it again if it is missing.

The supervisor enforces the run limit itself, so it can record `timed-out`; `RuntimeMaxSec` is for a supervisor that is dead.

Session scopes also have `TimeoutStopSec` = 4 s. One is stopped by name in two places only: when a session is stopped, and when it is
cleaned up or deleted. The unit names are taken when the stop is asked for, so a start made
later is never ended by it. Muse Code, which asks its process to stop and waits, is cut short by this; accepted in this version. Every engine that starts a new process for a turn can go on at once, in a new scope. **OpenCode in server mode** is the exception:
its server outlives the turn, and killed while it answers the interrupt it loses what the turn did. There the scope ends once the abort has settled,
which has its own time limit. A message sent meanwhile never lands on that server: it waits until the server has stopped, 20 seconds at
most, and then starts a new one, whatever the host said about the scope.
Resetting a session, and `/new` in a chat tied to a Todo, leave the scope, as they leave detached processes today; its grants end with
the engine. Closing an idle terminal does not stop it: detached children live on, still inside the allowance, and grants end
because their engine has gone. Stopping it ends **everything** in it, including a server an agent detached, which today survives. The
docs say so. Hundredfold's own daemon and restart helper, when started from inside a session or a grant, first move themselves to a scope of their own
(`hundredfold-daemon-<random>.scope`, no limit).

**Prelude** (`sh` syntax, in front of the engine's `exec`; a local start runs it with bash where there is one, because dash drops environment
variables whose names are not shell names): export the two variables every session gets, and three that only Hundredfold's own hook and
plugin read: `HUNDREDFOLD_GRANTS_STATE_DIR` (this account's state folder), `HUNDREDFOLD_GRANT_CLI` (the `cli` words, where the gateway knows
them) and `HUNDREDFOLD_GRANT_COMMAND_LINE` (what the engine's command line says about permission rules, no more); read `session.env`, found through the
password database (`~user`, not `$HOME`); if it is missing, or this session's own gateway has the
`command` backend here (the gateway leaves the rest out), or
`sessionCpus` is no limit, `exec`; ask systemd for the scope; if that call fails, `exec` at once; else look for the scope in
`/proc/self/cgroup` for up to a second, export the other two variables if it is there, and `exec`.
Start times come from `/proc` on Linux and from `ps` on macOS. On Windows there is no prelude: the gateway sets
`HUNDREDFOLD_GRANTS_GATEWAY` itself, there is no `HUNDREDFOLD_ENGINE_PID`, and a crashed engine is not noticed there. The docs say so.

Supervisor: starts the work with the caller's input, output and terminal; passes signals on; once a second checks the caller and the
engine by pid **and start time**; on any ending sends `TERM` to everything else in the scope, then `KILL` after three seconds; writes
`cpu_ms` from `cpu.stat`, the ending and the exit code; exits.

## Command backend

`command` is a list of words. The work is appended: its own words, or `bash -c <line>` (`sh` where this host has no bash) for `--shell`. Run in the same directory with the
same input and output. So a line typed in zsh follows bash's rules there (an unquoted `$NAME` splits, `echo` keeps `\t`, a pattern that matches
nothing stays as it is). This is accepted: leaving such lines as typed would run the heavy work on the agent's own machine. The docs say it.
Ending it: `INT`, thirty seconds, `TERM`, five seconds, `KILL`. If `INT` was not enough the ending is recorded with
the reason "ended here, remote state unknown". A command that cannot be started is 69.

## `sync`

In: `{ gateway, policy | null, cursor, live: [session ids] }`. `policy: null` turns this gateway off on the host: its file is removed, its own
session scopes lose their cap, and its waiting requests run without a grant and say so. While another gateway's policy is left, its running
grants keep their cap until they end, because they share the machine with that gateway's. The sessions slice is
then set again from the policies that are left. If none is left, it and every grant scope lose their limits and `session.env` is
removed.

Out: `{ version, state, reason, cpus, effective, gateways, containersLimited, cli, cursor, full, grants, load, uncovered }`

- `state`: `ready | not-working`, from the last check, which `sync` repeats when the policy changes, after a boot, after an `--auto`
  failure, and when a failed one is five minutes old: one slow moment must not switch a host off until somebody presses Check.
- `effective`: the effective policy without `wrap` and `heavy`. `gateways`: how many policies it came from.
- `cli`: the absolute words that start this host's `hundredfold` (`[node, script]`).
- `grants`: rows changed since the cursor, **of every gateway and of people**, because they share one queue. The cursor is
  `<database id>:<revision>`, and `""` on the first call. `""`, or one with another id (the database was made again), returns every row.
- `full`: true when `grants` is every row the host has. The caller then ends, as `lost`, each grant of this host it still holds as open and that is
  not in the list.
- `containersLimited`: true only when all four hold: the containers' slice has a CPU limit; Docker's own service runs in it (or default
  image builds escape); `daemon.json` names it as `cgroup-parent` (or new containers escape); and no `docker-*.scope` runs outside it. False
  otherwise, null where it cannot be told. The commands and the proof are in `research/docker-ceiling.md`.

`load` = `{ at, cpus, usedMs: { grants, sessions, containers, other }, intervalMs, waiting }`. `waiting` is the percentage of the interval in which some work on the
host was held up for want of a CPU (the `some` total of `/proc/pressure/cpu`), null where the host does not report it. Used times are differences since the
previous sample, which the host keeps, so one call never sleeps. `containers` is null where the host cannot tell. `uncovered` is the
number of `live` sessions with no scope, or with one that has no limit where the policy has one. A call also marks lost grants, and stops a grant
scope whose row has ended or whose caller and supervisor are both dead. It never stops a session scope. A live session scope of its own gateway that has
no limit where the policy has one gets it back: the feature was off for a while. While there is
any policy, every call compares the `cpu.max` of each live grant scope with its row, and sets it again if it is missing or higher.

One `sync` runs at a time on a host: storing or removing the policy, the limits and `session.env` are one unit, so two gateways' calls cannot
leave a limit behind once the last policy is gone. The grants database is not locked for writing while systemd is called. On a host that had
no policy, the caps of grants still running are put back **before** the policy file is written. Otherwise new grants would start
beside work that has no cap.

## `check --json`

`{ ok, backend, cpus, items: [{ id, ok, detail, fix: { admin: bool, commands: [text], note } | null }] }`

Items: `linux-systemd`, `cgroup-v2`, `cpu-delegation`, `limits-hold` (starts a scope and reads it back), `lingering` (fix:
`loginctl enable-linger`), `containers-limited` (fix: the administrator's Docker step; not being done does not make `ok` false), `command-found` (command
backend). `ok` is false when any other item fails. Policies that cannot be used together (two backends on one host) are a failed
`limits-hold` with the policy error as its detail, whatever the backend.
