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
| SC-002, reserve and status | **met** | The reserve command took 1.15 times as long as on the idle machine (1.5 allowed), 8.3 times without the feature |
| SC-003, mixed endings | **missed: 3 of 142 requests lost from the record** | A hard reset of the machine lost the newest 3 requests: the record is not flushed to disk at each write. Nothing stayed held or running |
| Five seconds until nothing is left (user story 1) | **missed after `hundredfold stop`** | 134 of the 136 timed endings were inside it. The 2 grants of the stopped gateway's sessions took 34 s, nearly all of it the `stop` command starting under emulation |
| SC-004, agents run tests under a grant | **met, on an earlier build** | 20 of 20 (at least 19 asked), at `82d5a0edb`. The Claude Code hook, the rules for what is wrapped and the skill text changed before `5ba284e47`, and the runs were not repeated |
| SC-005, off is unchanged | **met, three accepted differences** | See below |

## SC-001 and SC-002: the limits under load

A 4 CPU machine, divided as the spec divides a bigger one: 2 CPUs for grants at 1 each, 1 for all sessions, 1 in
reserve. Three sessions run heavy work with no grant and four commands that each want the whole machine ask for a grant,
one of them for 2 CPUs. A one-CPU command and the gateway run beside them under the user's service manager, outside
every limit. The run without the feature is the same work with no limit. CPU time is from `cpu.stat`, once a second.
Two shorter measurements followed, each with and without: a 2 CPU grant alone with 4 busy threads, and one session alone
with the all-sessions limit raised to 2, so that its own limit of 1 is the one in the way.

The heavy work goes on until the last measurement of SC-002 is over, and the results are refused unless every one of
those measurements lies wholly inside it. Everything in this section, the endings below and the timing of `grant cancel`
come from one run of `drive.sh all`.

A guest under emulation cannot see time its host kept it waiting, so the host's side was sampled too. The host's load was
1.3 to 9.3. While the machine was full without the feature the host gave it its 4 CPUs (median 4.0, fewest 3.96 over 5 s),
and never less than 1.08 while the one-CPU command was timed on the idle machine. Two limits of that check: it lets the
host fall about 10% short, which would matter only for a ratio close to 1.5, and a host that was slow in all three idle
measurements but not under load would go unseen.

### SC-001: most CPUs used over any 30 s window

| What | Limit | Allowed (+5%) | With | | Without |
|---|---|---|---|---|---|
| One command alone (a grant of 1 CPU) | 1 | 1.05 | 1.002 | met | 3.903 |
| A grant of 2 CPUs alone | 2 | 2.10 | 2.003 | met | 3.986 |
| One session alone (all sessions may use 2) | 1 | 1.05 | 1.002 | met | 3.977 |
| All grants | 2 | 2.10 | 1.983 | met | 2.241 |
| All sessions | 1 | 1.05 | 1.003 | met | 2.830 |
| Each of three sessions | 1 | 1.05 | 0.384 | within | 0.968, within too |
| Grant of command 1 | 1 | 1.05 | 0.979 | within | 0.566, within too |
| Grant of command 2 | 1 | 1.05 | 0.983 | within | 0.559, within too |
| Grant of command 3 (asked for 2, was given the 1 that was free) | 1 | 1.05 | 0.998 | within | 0.561, within too |
| Grant of command 4 | 1 | 1.05 | 0.994 | within | 0.557, within too |

The last five rows show nothing by themselves: without the feature, four commands and three sessions share 4 CPUs, so
none of them reaches its limit anyway. A grant's own limit and a session's are shown by the first three rows.

A limit that is never reached looks like one that holds, so only windows that used at least 95% of it show anything:

| What | Windows at 95% or more |
|---|---|
| A grant of 2 CPUs alone, one session alone | all 17 of each |
| All grants (2 CPUs) | 101 of 207 |
| Grants of commands 1 and 2 | 15 of 92 each |
| Grants of commands 3 and 4 | all 63 of each |
| All sessions (1 CPU) | all 207 |
| Without the feature, the whole machine (4 CPUs) | all 524 |

### SC-002: the reserve, the status request, and a session doing nothing heavy

| What | Idle | Loaded, with | Ratio | | Loaded, without | Ratio without |
|---|---|---|---|---|---|---|
| One-CPU command in the reserve, ms (median of 9) | 5726 | 6609 | 1.15 | met | 47780 | 8.34 |
| The same, slowest of 9 | 6651 | 7480 | 1.31 | | 51889 | |
| Gateway status, slowest ms (under 1000) | 130 | 154 | 49 asked, 0 failed | met | 1697 | 256 asked, 0 failed |
| Idle session starts a small program, ms (median of 10, no target) | 435 | 2239 | **5.15** | | 2539 | 7.84 |

The one-CPU command was timed on the idle machine three times: with the feature off (5726 ms), on (5954) and on again
after the load (5793). They are at most 4% apart, and the ratios use the fastest. The idle session's ratios each use the
idle measurement of their own kind, 435 ms with the feature and 324 without. In both runs the gateway and the one-CPU
command were in the same place, outside every limit.

**A session that is doing nothing heavy still gets slower when other sessions fill the all-sessions limit**: it shares
that 1 CPU with them. Here a small program took 5.15 times as long to start (1.8 to 3.2 s over ten starts). Without the
feature it slowed down more, 7.84 times, as everything did. On a machine that runs many sessions, raise `sessionsCpus`.

The four commands took 128, 128, 216 and 216 s from asking to ending with grants, which includes waiting in line, and 538
to 539 s without; each works until the measurements are over, so these are not a comparison of speed. All ended with exit
code 0.

## SC-003: mixed endings

142 requests, on a gateway with 2 CPUs for grants at 1 each, ended in mixed ways (SC-003 asks for at least 50). An ending
was sent only once the command's work was running, or the request was waiting. At the end no scope was held, the gateway's
record had no grant open and `grant list` was empty. 139 requests were in both records with the same state. **The other 3
were in neither.**

"Cleared" is the time until neither the grant's scope nor any process of the command was left, counted from the moment
the ending was asked for.

| How it was to end | Requests | Ended as | Slowest to clear, s |
|---|---|---|---|
| Finished | 9 | 9 `finished` | 0.5 |
| Failed (exit 3, returned to the caller) | 9 | 9 `failed` | 0.5 |
| Caller killed | 9 | 6 running: `cancelled`. 3 waiting: `gave-up` once the kept place ran out | 0.4 (CPUs free after 0.6) |
| Agent stopped (also with the grant in a background job, and with the engine killed) | 9 | 9 `cancelled` | 0.8 |
| Gateway stopped with the normal command: its sessions' grants, 1 running and 1 waiting | 2 | 2 `cancelled`, "its session's engine ended" | **34.3** |
| The same: grants a person asked for, 1 running and 1 waiting | 2 | 2 `finished`: they go on without the gateway | 0.4 |
| Gateway killed | 4 | 4 `finished`: the work goes on without the gateway | 0.5 |
| Stopped as the work starts | 82 | 82 `cancelled`, exit 130 | 4.9 for `grant cancel`, 0.5 otherwise |
| Around those (2 timing a start, 8 holders killed to free the CPU) | 10 | 2 `finished`, 8 `cancelled` | 0.5 (CPUs free after 0.7) |
| Machine rebooted: 2 running, 1 waiting | 3 | 3 `cancelled` | not timed |
| Machine reset (no shutdown): 2 running, 1 waiting | 3 | **3 not in the record** | not timed |

What went on without the gateway was checked at work while the gateway was down. After a restart of the machine, nothing
of the commands was running before the gateway was back.

The 82 stops as the work starts are 62 Ctrl-C typed at a real terminal (every 25 ms across the measured start time, for
a plain command and for `--shell`), 16 Ctrl-C or `grant cancel` 0 to 800 ms after the grant said it started, and 4
`grant cancel` of a waiting request as its turn came.

### Lost from the record after a reset

The machine was reset, as by its power button, about 48 s after the last of three requests was made. Afterwards none of the
three was in the host's record or the gateway's. The spec wants them recorded as lost.

The host's record is a SQLite database in WAL mode, opened without setting `synchronous`. The SQLite build in use then
does not flush each write to disk, so a power cut loses whatever the system had not written back yet. How much that is
depends on timing. A separate check in the same machine wrote 10 rows to each of two small databases, reset it straight
away, and did so three times. The one opened as the record is kept none of its 30 rows. The one with `synchronous = FULL`
kept all 30. The product itself was not changed or tried with that setting.

A clean reboot lost nothing, and neither did killing the gateway.

### The five seconds

User story 1 allows five seconds from an ending until nothing it started is left and its CPUs are free. One watch looked
at both from the moment the ending was asked for. A control shows that it can miss: a process left behind for 4.0 s was
seen for 4.1 s. Of the 136 timed endings, 134 were inside the five seconds.

- **`hundredfold stop` missed it**: the two grants of the gateway's own sessions were gone after 34.2 and 34.3 s, counted
  from before the command was run. The command took 34.6 s in all. The gateway logged that it was shutting down near the
  end of that, and the two grants ended 0.4 and 0.6 s later. In a separate check on this machine, `hundredfold stop` with
  no gateway to stop took 27 to 33 s (6 times); on the 64-CPU build host it took 1.7 s (3 times).
- **`grant cancel` met it, without much to spare**: all 12 cleared in 3.8 to 4.9 s (median 4.5), counted from the
  command being run. In one of the 12 the waiting work never started. Under emulation most of that is the command
  starting. Measured 9 times each in the same run (`load-test/vm/guest/cancel-time.mjs`), `grant list` took 3.7 s from
  start to finish (3.2 to 4.1). `grant cancel` had its request in the record after 3.8 s (3.5 to 4.1), and the work was
  gone 0.3 s after that (at most 0.4).
- On the 64-CPU build host at load 1 to 3, with `5ba284e47` built, `grant list` with an empty record took 0.21 to 0.22 s
  from start to finish, 5 times. That is `grant list`, not a timed cancel.
- Ctrl-C cleared in at most 0.5 s, all 70 times.

### Stopping an OpenCode session, after the last fixes

OpenCode 2.0.32 in server mode on the enforced backend, on the build host with a stand-in model. Each case was run
twice. All 8 left nothing held or running, looked at 35 s after that one stop and before any clean-up: no grant open, no
unit of the gateway's left listed, and none of the session's processes. Where a new message followed the stop, its new
server was there, but nothing from before the stop, no request and no tests.

| Stopped while the command was | A new message right behind the stop | Grant ended as | Tests gone, s | Request gone, s | Old server gone, s |
|---|---|---|---|---|---|
| running | no | `cancelled`, "stopped", exit 130 | 1.0 and 1.1 | 1.1 | 2.1 |
| running | yes: answered by a new server | `cancelled`, "stopped", exit 130 | 1.1 | 1.1 | 2.1 |
| waiting | no | `cancelled`, "interrupted while waiting" | none ran | 1.1 and under 0.1 | 2.1 |
| waiting | yes: answered by a new server | `cancelled`, "interrupted while waiting" | none ran | 1.1 and under 0.1 | 2.1 |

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
