# Probes run while writing the spec

Four questions the notes left open, answered on the same shared 64-CPU build host as `os-mechanisms.md`
(Linux 6.14, cgroup v2, systemd 257, Node 22.23, Claude Code 2.1.353). Ordinary user, no root. One run each:
proof that the mechanism works, not a benchmark. All probe units were removed afterwards.

## P1. A session can have a small allowance that a grant lifts

A session scope capped at one CPU ran four busy loops for five seconds, then ran the same four loops through a nested
`systemd-run --user --scope --slice=<grants slice> -p CPUQuota=400%`, started from inside the capped session.

```
session cgroup: /wgprobesessions.slice/wg-probe-sess.scope
no grant:  5085 ms CPU in 5 s; node sees 1
grant cgroup: /wgprobegrants.slice/wg-probe-grant.scope
grant:    20026 ms CPU in 5 s; node sees 4
exit code seen by session: 7        (the granted command exited 7)
```

The grant leaves the session's cap, gets its own, and its exit code comes back to the caller.

## P2. Grants yield to sessions without root, if sessions start inside the user manager

`os-mechanisms.md` section 1 found that a low-weight grant does not yield to processes in ssh login scopes. Starting the
session itself through `systemd-run --user --scope` makes the two siblings, and then weights work:

```
two slices, same two cores, two burners each; weights 100 (sessions) and 20 (grants), set by the user at run time
6 s window: sessions=9336 ms  grants=2683 ms        # 78% / 22%; ideal 83% / 17%
```

## P3. Node tools size themselves from the cap

```
no limit:        os.availableParallelism() = 64
CPUQuota=400%:   os.availableParallelism() = 4      (os.cpus().length is still 64; nproc still prints 64)
taskset 4 CPUs:  os.availableParallelism() = 4
```

Anything that sizes itself from `availableParallelism()` needs no flag under a capped grant. Tools that read `os.cpus()`
or `nproc` still need to be told (`OMP_NUM_THREADS=4 nproc` prints 4).

## P4. A Claude Code hook can rewrite a command

`agent-harnesses.md` says so from the vendor's documentation; `codebase-map.md` marks it unverified. A `PreToolUse` hook
returned `permissionDecision: "allow"` with `updatedInput.command` set to `echo WRAPPED-BY-GRANT; <original>`. Asked to run
the original command and repeat the output, a headless session on the smallest model answered:

```
WRAPPED-BY-GRANT
grant-probe-target
```

The rewritten command ran with no action from the model.

## Found in this repository: a core pool for its own tests

None of the notes mention it. `scripts/test-core-budget.mjs` already shares one pool of CPUs between every test run
on a machine: cores minus 12 kept back, at most 8 per run, a run takes what is free down to 2 and otherwise waits, leases
are files in the temp directory under a `mkdir` lock, and a lease whose process is dead is reclaimed. It has been in use
since 2026-10-18. Work grants are that idea made general: any command, any repository, recorded and shown. A command already
running under a grant must not also queue in that pool.
