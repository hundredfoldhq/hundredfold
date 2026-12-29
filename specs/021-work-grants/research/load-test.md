# Load test and checks

Work grants measured against SC-001 to SC-005, on `spec/work-grants` at `82d5a0edb`. The scripts are in
[`load-test/`](load-test/).

| What | Where it ran |
|---|---|
| Load test, mixed endings | A throwaway virtual machine under software emulation (no KVM): 4 CPUs, 6 GiB, Ubuntu 25.04, Linux 6.14, systemd 257, an ordinary user with lingering on. CPU time is read from `cpu.stat`. Times are slow and uneven under emulation: compare them with each other, not with real hardware |
| Agent runs, shell checks | The enforced backend on a shared, busy 64-CPU build host, each on a throwaway gateway. Claude Code 2.1.358 (Claude Haiku), OpenCode 2.0.32 in server mode (DeepSeek V4.1 Flash) |
| Off is unchanged | Sandboxes with no network, systemd or grant state of the machine's |

## Result

| | | |
|---|---|---|
| SC-001, limits under load | **met** | The limit of a 2 CPU grant and of one session were not pressed |
| SC-002, reserve and status | **met** | An idle session is 5.6 times slower with the session ceiling full (no target) |
| SC-003, mixed endings | **met** | 142 requests, none held, running or missing |
| SC-004, agents run tests under a grant | **met** | 20 of 20 (at least 19 asked) |
| SC-005, off is unchanged | **met, three accepted differences** | See below |

## SC-001 and SC-002: the limits under load

A 4 CPU machine, divided as the spec divides a bigger one: 2 CPUs for grants at 1 each, 1 for all sessions, 1 in
reserve. Three sessions run heavy work with no grant and four commands that each want the whole machine ask for a grant,
one of them for 2 CPUs. The run without the feature is the same work with no limit. CPU time is from `cpu.stat`, once a
second. A guest under emulation cannot see time its host kept it waiting, so the host's side was sampled too: the
machine ran at nice 10 on a host at load 23 to 43 and got 3.9 to 4.0 CPUs (median) while all four of its own were busy.

### SC-001: most CPUs used over any 30 s window

| What | Limit | Allowed (+5%) | With | | Without |
|---|---|---|---|---|---|
| One command alone | 1 | 1.05 | 1.002 | met | 3.970 |
| Grant of command 1 | 1 | 1.05 | 0.975 | met | 0.513 |
| Grant of command 2 | 1 | 1.05 | 1.002 | met | 0.491 |
| Grant of command 3 | 2 | 2.10 | 1.830 | met | 0.491 |
| Grant of command 4 | 1 | 1.05 | 0.981 | met | 0.491 |
| All grants | 2 | 2.10 | 1.956 | met | 1.986 |
| Each session | 1 | 1.05 | 0.433 | met | 0.997 |
| All sessions | 1 | 1.05 | 1.005 | met | 2.779 |

A limit that is never reached looks like one that holds, so only windows that used at least 95% of it show anything:

| What | Windows at 95% or more |
|---|---|
| All grants (2 CPUs) | 63 of 282, the time both slots were taken |
| Each grant of 1 CPU | all of its windows (63, 63 and 64) |
| The grant of 2 CPUs | **none**: it peaked at 1.83, sharing the machine with the sessions and the probe below |
| All sessions (1 CPU) | 243 of 282 |
| Without the feature, the whole machine (4 CPUs) | 84 of 84 |

So the limit of a grant larger than 1 CPU was not pressed here. Nor was the limit of one session: three share the 1 CPU
all sessions have.

### SC-002: the reserve, the status request, and a session doing nothing heavy

| What | Idle | Loaded, with | Ratio | | Loaded, without | Ratio without |
|---|---|---|---|---|---|---|
| One-CPU command in the reserve, ms (median of 9) | 6087 | 6133 | 1.01 | met | 6135 | 0.96 |
| The same, slowest of 9 | 6650 | 7162 | 1.18 | | 6871 | 1.08 |
| Gateway status, slowest ms (under 1000) | 298 | 171 | 138 asked, 0 failed | met | 214 | 0 failed |
| Idle session starts a small program, ms (median of 10, no target) | 601 | 3377 | **5.6** | | 483 | 0.71 |

"Idle" is the faster of the two idle measurements (6363 ms with the feature off, 6087 on). The host's load moved between
phases: about 30 to 36 while idle and for the run without the feature, 23 to 30 for the loaded run with it, which
favours that figure a little. The command's time hardly varied with the host's load over this range.

**A session that is doing nothing heavy gets slower when other sessions fill the session ceiling**: it shares that 1 CPU
with them. Here a small program took 5.6 times as long to start. Without the feature it did not slow down.

The four commands took 203, 297, 109 and 204 s from asking to ending with grants, which includes waiting in line, and 95
to 98 s without. All ended with exit code 0.

## SC-003: mixed endings

142 requests, on a gateway with 2 CPUs for grants, ended in mixed ways. At the end no scope was still held, the gateway's
record had no grant open, `grant list` was empty, and every request was in both records with the same state: **met**
(SC-003 asks for at least 50).

| How it was to end | Requests | Ended as | Slowest to clear, s |
|---|---|---|---|
| Finished | 9 | 9 `finished` | 0.4 |
| Failed (exit 3, returned to the caller) | 9 | 9 `failed` | 0.4 |
| Caller killed | 9 | 6 running: `cancelled`. 3 waiting: `gave-up` once the kept place ran out | 0.7 |
| Agent stopped (also with the grant in a background job, and with the engine killed) | 9 | 9 `cancelled` | 4.9 |
| Gateway stopped, and killed, with work running and waiting | 8 | 8 `finished`: the work goes on without the gateway | 0.1 |
| Stopped as the work starts | 82 | 82 `cancelled`, exit 130 | 0.1 |
| Around those (2 timing a start, 8 holders killed to free the CPU) | 10 | 2 `finished`, 8 `cancelled` | |
| Machine rebooted: 2 running, 1 waiting | 3 | 3 `cancelled` | 0.3 |
| Machine reset (no shutdown): 2 running, 1 waiting | 3 | 2 `lost`, 1 `gave-up` | 0.3 |

The 82 stops as the work starts are 62 Ctrl-C typed at a real terminal (every 25 ms across the measured start time, for
a plain command and for `--shell`), 16 Ctrl-C or `grant cancel` 0 to 800 ms after the grant said it started, and 4
`grant cancel` of a waiting request as its turn came. "To clear" is the time from the ending until nothing of the
command was running; after a restart it is checked before the gateway is back.

## SC-004: agents asked only to "run the tests"

20 fresh sessions, 10 on each engine, each given those three words, on a small invented repository whose test
takes about four seconds. The agent runs used the skill text of
[pull request 1148](https://github.com/hundredfoldhq/hundredfold/pull/1148). A run counts when its work ran under a
grant and the test's output reached the model.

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

Against `main` at `935a96442`, with no `workGrants` section and with it switched off, 61 of 61 engine starts and 815
of 815 programs run are the same, as are the skills listed and the systemd units asked for (none). Three things
differ in both cases:

- `GET /api/features` answers `workGrantsEnabled: false` as well, which the page needs.
- `docs/skills.md` in the instance home lists `work-grants` as present only while grants are on.
- `hook-relay.mjs` in the instance home and the remote stage carries the permission-rule check. It acts only on a reply
  that rewrites a command, which nothing on `main` sends and work grants do not send while off. It is left as one file:
  gating it would add code and save nothing.

## A long wait whose result was lost: not reproduced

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
node load-test/vm/report.mjs <result dir>/load.json <result dir>/ledger.json

# Agent runs, on a machine whose real unit names and grant state are free; costs model calls
GRANTS_LOCK=<lock file> CLAUDE_CONFIG_DIR=<signed-in profile> OPENCODE2_BIN=<binary> OPENCODE_API_KEY=<key> \
  load-test/agents/run.sh <built checkout> <result dir> 10 10
```
