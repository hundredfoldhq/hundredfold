# Load test and checks

Work grants measured against SC-001 to SC-005, on `spec/work-grants`. The load test, the mixed endings, the comparison
with the feature off and the OpenCode stop cases ran at `5ba284e47`. The agent runs and the shell checks ran at
`82d5a0edb`. The scripts are in [`load-test/`](load-test/).

| What | Where it ran |
|---|---|
| Load test, mixed endings | A throwaway virtual machine under software emulation (no KVM): 4 CPUs, 6 GiB, Ubuntu 25.04, Linux 6.14, systemd 257, an ordinary user with lingering on. CPU time is read from `cpu.stat`. Times are slow and uneven under emulation: compare them with each other, not with real hardware |
| Agent runs, shell checks | The enforced backend on a shared, busy 64-CPU build host, each on a throwaway gateway. Claude Code 2.1.358 (Claude Haiku), OpenCode 2.0.32 in server mode (DeepSeek V4.1 Flash) |
| Off is unchanged | Sandboxes with no network, systemd or grant state of the machine's |

## Result

| | | |
|---|---|---|
| SC-001, limits under load | **met** | Each kind of limit was pressed and held, and the same work without the feature went over it |
| SC-002, reserve and status | **met** | An idle session is 6.1 times slower with the session ceiling full (no target) |
| SC-003, mixed endings | **met; `grant cancel` missed the 5 s limit** | 142 requests, none held, running or missing. One `grant cancel` in 12 cleared in 5.5 s |
| SC-004, agents run tests under a grant | **met, on an earlier build** | 20 of 20 (at least 19 asked), at `82d5a0edb`. The Claude Code hook, the rules for what is wrapped and the skill text changed before `5ba284e47`, and the runs were not repeated |
| SC-005, off is unchanged | **met, three accepted differences** | See below |

## SC-001 and SC-002: the limits under load

A 4 CPU machine, divided as the spec divides a bigger one: 2 CPUs for grants at 1 each, 1 for all sessions, 1 in
reserve. Three sessions run heavy work with no grant and four commands that each want the whole machine ask for a grant,
one of them for 2 CPUs. A one-CPU command and the gateway run beside them under the user's service manager, outside
every limit. The run without the feature is the same work with no limit. CPU time is from `cpu.stat`, once a second.
Two shorter measurements followed, each with and without: a 2 CPU grant alone with 4 busy threads, and one session alone
with the all-sessions limit raised to 2, so that its own limit of 1 is the one in the way.

A guest under emulation cannot see time its host kept it waiting, so the host's side was sampled too. The host's load was
9 to 16, and it gave the machine its 4 CPUs while all four were busy.

### SC-001: most CPUs used over any 30 s window

| What | Limit | Allowed (+5%) | With | | Without |
|---|---|---|---|---|---|
| One command alone (a grant of 1 CPU) | 1 | 1.05 | 1.002 | met | 3.935 |
| A grant of 2 CPUs alone | 2 | 2.10 | 2.003 | met | 3.980 |
| One session alone (all sessions may use 2) | 1 | 1.05 | 1.002 | met | 3.970 |
| All grants | 2 | 2.10 | 1.965 | met | 2.224 |
| All sessions | 1 | 1.05 | 1.004 | met | 3.617 |
| Each of three sessions | 1 | 1.05 | 0.445 | within: the all-sessions limit held them lower | 1.241 |
| Grant of command 1 | 1 | 1.05 | 1.002 | within | 0.556, within too |
| Grant of command 2 | 1 | 1.05 | 0.918 | within | 0.556, within too |
| Grant of command 3 | 2 | 2.10 | 1.965 | within | 0.559, within too |
| Grant of command 4 | 1 | 1.05 | 0.925 | within | 0.558, within too |

The last four rows show nothing by themselves: without the feature, four commands and three sessions share 4 CPUs, so
none of them reaches its grant's size anyway. A grant's own limit is shown by the first two rows.

A limit that is never reached looks like one that holds, so only windows that used at least 95% of it show anything:

| What | Windows at 95% or more |
|---|---|
| A grant of 2 CPUs alone, one session alone | all 17 of each |
| All grants (2 CPUs) | 64 of 273 |
| Grants of commands 1 and 3 | all of their windows (64 and 63) |
| Grants of commands 2 and 4 | **none** of 63: they ran together while the sessions had their 1 CPU and the unlimited probe and gateway took more than 1, so the machine was full |
| All sessions (1 CPU) | 242 of 273 |
| Without the feature, the whole machine (4 CPUs) | 234 of 248 |

### SC-002: the reserve, the status request, and a session doing nothing heavy

| What | Idle | Loaded, with | Ratio | | Loaded, without | Ratio without |
|---|---|---|---|---|---|---|
| One-CPU command in the reserve, ms (median of 9) | 5565 | 6025 | 1.08 | met | 21956 | 3.95 |
| The same, slowest of 9 | 5984 | 7536 | 1.35 | | 49972 | |
| Gateway status, slowest ms (under 1000) | 187 | 135 | 133 asked, 0 failed | met | 1029 | 121 asked, 0 failed |
| Idle session starts a small program, ms (median of 10, no target) | 446 | 2713 | **6.1** | | 385 | 0.86 |

"Idle" is the faster of the two idle measurements. Without the feature the reserve command misses its target four times
over. The status request goes over 1 s only just (1029 ms), so that row shows less.

**A session that is doing nothing heavy gets slower when other sessions fill the all-sessions limit**: it shares that
1 CPU with them. Here a small program took 6.1 times as long to start (2.1 to 6.1 s over ten starts). Without the feature
it did not slow down. On a machine that runs many sessions, raise `sessionsCpus`.

The four commands took 288, 101, 194 and 100 s from asking to ending with grants, which includes waiting in line, and 93
to 94 s without. All ended with exit code 0.

## SC-003: mixed endings

142 requests, on a gateway with 2 CPUs for grants at 1 each, ended in mixed ways. An ending was sent only once the
command's work was running, or the request was waiting. At the end no scope was held, the gateway's record had no grant
open, `grant list` was empty, and every request was in both records with the same state (SC-003 asks for at least 50).

| How it was to end | Requests | Ended as | Slowest to clear, s |
|---|---|---|---|
| Finished | 9 | 9 `finished` | 0.3 |
| Failed (exit 3, returned to the caller) | 9 | 9 `failed` | 0.4 |
| Caller killed | 9 | 6 running: `cancelled`. 3 waiting: `gave-up` once the kept place ran out | 0.4 |
| Agent stopped (also with the grant in a background job, and with the engine killed) | 9 | 9 `cancelled` | 1.0 |
| Gateway stopped with the normal command | 4 | The 2 of its sessions: `cancelled`, "its session's engine ended". The 2 a person asked for: `finished` | 0.3 |
| Gateway killed | 4 | 4 `finished`: the work goes on without the gateway | 0.4 |
| Stopped as the work starts | 82 | 82 `cancelled`, exit 130 | 5.5 for `grant cancel`, under 1 otherwise (see below) |
| Around those (2 timing a start, 8 holders killed to free the CPU) | 10 | 2 `finished`, 8 `cancelled` | |
| Machine rebooted: 2 running, 1 waiting | 3 | 3 `cancelled` | not timed |
| Machine reset (no shutdown): 2 running, 1 waiting | 3 | 2 `lost`, 1 `gave-up` | not timed |

The work of both running grants was checked alive while the gateway was down. The one stopped with its session is the
spec's rule: grants of sessions that a restart stops end with them. After a restart of the machine, nothing of the
commands was running before the gateway was back.

The 82 stops as the work starts are 62 Ctrl-C typed at a real terminal (every 25 ms across the measured start time, for
a plain command and for `--shell`), 16 Ctrl-C or `grant cancel` 0 to 800 ms after the grant said it started, and 4
`grant cancel` of a waiting request as its turn came.

### The five seconds

User story 1 allows five seconds from an ending until nothing it started is left. Every other ending here was well inside
that, the slowest at 1.0 s. `grant cancel`, counted from the command being run, **missed it**:

- In the full run all 12 read 5.2 to 6.7 s. That run looked for the work only after the command had returned, so each
  figure is an upper bound.
- The script was changed to watch while the command runs, and the stops as the work starts were run again, all 92, in a
  fresh machine. The 12 cancels cleared in up to 5.5 s, and **one, at 5.5 s, was over** (the next slowest was 4.9 s). In
  one of the 12 the waiting work never started. The commands returned about 0.3 s after the work had gone, so looking
  late explains little of the difference between the two runs; times are uneven under emulation.
- The time goes on the command itself. In a separate probe (`load-test/vm/guest/cancel-time.mjs`, 9 times each),
  `grant list` took 3.3 s from start to finish on this machine (3.2 to 3.7). `grant cancel` had its request in the record
  after 3.3 s (3.0 to 4.2), and the work was gone 0.3 s after that (at most 0.5). Real hardware starts the command much
  faster; that was not measured.

### Stopping an OpenCode session, after the last fixes

OpenCode 2.0.32 in server mode on the enforced backend, on the build host with a stand-in model. Each case was run twice,
and all 8 left nothing held or running: no grant open, no unit of the gateway's left listed, none of the session's
processes.

| Stopped while the command was | A new message right behind the stop | Grant ended as | Tests gone, s | Old server gone, s |
|---|---|---|---|---|
| running | no | `cancelled`, "stopped", exit 130 | 1.1 | 2.1 |
| running | yes: answered by a new server | `cancelled`, "stopped", exit 130 | 1.1 | 2.1 |
| waiting | no | `cancelled`, "interrupted while waiting" | under 0.1 | 2.1 |
| waiting | yes: answered by a new server | `cancelled`, "interrupted while waiting" | 0.1 | 2.1 |

## SC-004: agents asked only to "run the tests"

20 fresh sessions, 10 on each engine, each given those three words, on a small invented repository whose test
takes about four seconds. They ran at `82d5a0edb`; `claude-hook.ts`, `wrap.ts` and the skill's `SKILL.md` changed
after that and before `5ba284e47`. The agent runs used the skill text of
[pull request 1148](https://github.com/hundredfoldhq/hundredfold/pull/1148). A run counts when its grant finished with
exit code 0 and the output of that granted command, with both tests passed, reached the model (`load-test/agents/score.mjs`,
run again over the recorded conversations).

| Engine | Used a grant and got the result | Seconds a run |
|---|---|---|
| Claude Code | 10 of 10 | 29 to 32 |
| OpenCode 2.0, server mode | 10 of 10 | 29 to 30 |

**The exact lines.** Every line that ran the tests was typed by the agent as `hundredfold grant run …` itself,
following the skill: 15 of 15 on Claude Code and 14 of 14 on OpenCode (the second messages below included). The agents
asked for the grant themselves in all 29 lines, so these runs prove the instruction and the skill, not the rewrite of a
plain command, which never had to act (nor do they show what the rule about a leading `cd` costs). The rewrite is shown
separately below, with a stand-in model.

The lines the agents typed take forms such as:

```sh
cd <repo> && hundredfold grant run -- npm test
cd <repo> && hundredfold grant run --wait 8m --shell 'npm test 2>&1 | tail -80'; echo "exit=$?"
hundredfold grant run --shell 'npm test'
```

In an earlier, discarded start (an older `hundredfold` first on `PATH`, so `grant` was unknown), Claude fell back to
`cd <repo> && which hundredfold; …; npm test …`. That line stayed as typed, as the rule says, and ran with no grant.

**The rewrite itself** was shown on this build with real Claude Code and OpenCode and a stand-in model that types
`cd <repo> && npm test`: both ran it through a grant. What Claude Code's hook was given and answered (paths
shortened):

```json
{"hook_event_name": "PreToolUse", "permission_mode": "bypassPermissions", "tool_name": "Bash",
 "tool_input": {"command": "cd '<repo>' && npm test", "description": "Run the tests"}}
{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow",
 "updatedInput": {"command": "cd '<repo>' && <node> <install>/dist/bin/hundredfold.js grant run --auto --shell 'npm test'",
                  "description": "Run the tests"}}}
```

For a line the agent had already given to `grant run`, the hook answered nothing and the line ran as typed.

## A second message while a granted command waits or runs

One Claude Code and one OpenCode 2.0 session each got a second message while a granted command was queued behind
another grant, and while it ran.

| The second message | Command waiting | Command running |
|---|---|---|
| As sent by default (interrupts) | Grant `cancelled`, "interrupted while waiting" | Grant `cancelled`, "stopped", exit 130 |
| Queued | Left alone, ran, `finished` | Left alone, `finished` |

The same on both engines.

## SC-005: off is unchanged

`load-test/off/` starts a real gateway from each of two builds, with stand-ins for every engine binary, and compares
every program started, its arguments, environment, standard input and files, and the skills listed.

The branch at `5ba284e47` against `main` at `167e98e77`, both of which start every remote program through a POSIX shell.
With no `workGrants` section and with it switched off, 61 of 61 engine starts are the same, as are the skills listed and
the systemd units asked for (none). So are 812 of 812 programs run: with it switched off in the one run made, with no
section in one run of three (the other two are explained below). Three things differ in both cases:

- `GET /api/features` answers `workGrantsEnabled: false` as well, which the page needs.
- `docs/skills.md` in the instance home lists `work-grants` as present only while grants are on.
- `hook-relay.mjs` in the instance home and the remote stage carries the permission-rule check. It acts only on a reply
  that rewrites a command, which nothing on `main` sends and work grants do not send while off. It is left as one file:
  gating it would add code and save nothing.

`compare.mjs` also holds every program that is not an engine start to the same number of runs on both sides. With no
section it was run three times on each build. One run of the three was the same throughout; in one, on a busy machine, a
terminal launch landed after its session had been deleted and so named no employee; in one, a wait loop ran `sleep 5`
once more on one side. Neither is the feature: both builds vary that way with timing.

## A long wait whose result was lost: not reproduced

The repeats below, and the shell checks after them, were one-off probes; their scripts are not in `load-test/`.

[`long-waits.md`](long-waits.md) records three OpenCode runs in server mode whose result never reached the model, the
server saying it had restarted. They were repeated with a fake model, the `command` backend, four containers at a time,
beside runs of the same length with no grant.

| Version | Shape | Granted | Plain |
|---|---|---|---|
| 2.0.32 | queued about 137 s, then 10 s of work | 24 of 24 | 24 of 24 |
| 2.7.0 | queued 124 to 138 s, then 10 s | 12 of 12 | 12 of 12 |
| 2.7.0 | queued about 185 s, then 360 s | 6 of 6 | 6 of 6 |

Every one delivered, with one server start and no restart line. **This does not show the fault is gone, and its cause
is unknown.** No loss in 24 still allows a rate of about one run in ten, in 12 about one in five. The three losses
were: 2.0.32 (queued 150 s, 10 s of work); 2.7.0 (queued 400 s, gave up at its wait cap: this shape was not repeated);
2.7.0 (queued 200 s, 360 s of work).

## Shell functions, and which shell runs the line

OpenCode 2.0.32 in server mode ran a command in the shell its `$SHELL` named, with `SHELL` set to bash, to zsh and
unset, and the same line under a grant ran in the same shell. No mismatch. (On the `command` backend a shell line runs
in bash, by design.)

For a shell function under a grant, on the enforced backend with both engines:

| Line | Result |
|---|---|
| `grant run --shell 'source <file that defines two>; two'` | Holds: found, exit code returned, `grant cancel` during step one ends it before step two, nothing extra in the output, nothing left in the scope, one grant for the typed line |
| `grant run --shell 'source ~/.bashrc; two'`, Ubuntu's own `.bashrc` | Fails: `two: command not found` (that file returns early in a shell that is not interactive). Functions need a file of their own |
| `grant run -- bash -ic two` | Not to be used: an interactive bash ignores `TERM`, so a cancel kills only the running step and the function goes on to the next; Ctrl-C is recorded as `failed`; bash prints job-control complaints |

Sourcing was tried with `SHELL` set to bash only.

## Found while testing

- OpenCode heavy commands ran with no grant when the gateway's `HOME` was not the account's home: the plugin runs under
  Bun, where `os.userInfo().homedir` follows `HOME`. Fixed; the agent runs above had a throwaway `HOME` and no
  workaround.
- A line with a leading `cd` followed by `;`, `||` or a new line changed its meaning when wrapped. Fixed.
- With the feature off, two instruction texts differed from `main`. One was removed; see SC-005.
- The skill tells agents to type `hundredfold grant run`. Where an older `hundredfold` comes first on `PATH`, that
  fails with `unknown command 'grant'` and the agent runs the work unwrapped. Lines the gateway rewrites itself use
  the install's full path and are not affected.

## Not covered

- Real hardware for the load test; more than one grant size beyond 1 and 2 CPUs; memory, disk or process limits.
- Containers under their own ceiling: the machine had no Docker.
- The `command` backend under load; macOS and Windows.
- The lost-Ctrl-C-at-start fault was not caught by the mixed endings even on a build that had it: its window is too
  narrow to hit from outside. That fix rests on its unit tests.
- Real models other than the two above, and Claude Code with permission prompts left to a person.
- The load test uses a stand-in engine for its sessions.
- How long an idle session takes with a larger session ceiling.

## Commands

```sh
# Off against main (needs both checkouts built)
load-test/off/run.sh <main checkout> absent main.json && load-test/off/run.sh <branch checkout> absent branch.json
node load-test/off/compare.mjs main.json branch.json     # and again with `off`

# The throwaway machine: load test and mixed endings
VM_IMAGE=<ubuntu cloud image> load-test/vm/drive.sh <vm dir> <built checkout> <result dir> all   # one machine at a time; it runs at nice 10
#   the load part also writes <result dir>/host.txt: the CPUs the host really gave the machine (vm/host-sample.sh)
node load-test/vm/report.mjs <result dir>/load.json <result dir>/ledger.json <result dir>/host.txt   # exit 1 when anything was missed
#   <result dir>/cancel-time.log: where a `grant cancel` spends its time
#   only the stops as the work starts, while working on the scripts: `starting` in place of `all`

# Agent runs, on a machine whose real unit names and grant state are free; costs model calls
GRANTS_LOCK=<lock file> CLAUDE_CONFIG_DIR=<signed-in profile> OPENCODE2_BIN=<binary> OPENCODE_API_KEY=<key> \
  load-test/agents/run.sh <built checkout> <result dir> 10 10

# Stopping an OpenCode session while its command waits or runs; a stand-in model, so no model calls
GRANTS_LOCK=<lock file> STAND_IN_MODEL=1 NO_MESSAGES=1 STOPS=2 OPENCODE2_BIN=<binary> \
  load-test/agents/run.sh <built checkout> <result dir> 0 0
```
