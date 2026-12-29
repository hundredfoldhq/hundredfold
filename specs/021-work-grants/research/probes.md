# Probes run while writing the spec

Questions the notes left open, answered on the same shared 64-CPU build host as `os-mechanisms.md`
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

**Corrected on 2026-12-29**: this holds only when no slice above the scope has a limit. With one, Node reports the slice's (R6).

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

## P5. Ending a grant, lifting a cap, and one ceiling over all sessions

```
a. grant scope started with BindsTo= and After= its session's scope, then the session scope stopped
   before: session=active grant=active        1 s after: session=inactive grant=inactive
b. caller killed with SIGKILL; a supervisor inside the grant's scope watches its parent and stops the scope
   before: grant=active                       2 s after: grant=inactive, no process left
   exit code through the supervisor: 7 (the command exited 7)
c. cap cleared on a running scope with set-property CPUQuota=
   before: cpu.max 100000 100000              within 1.5 s: no cpu.max left, CPUQuotaPerSecUSec=infinity
   (an immediate read still showed the old value: wait before reading back)
d. two scopes capped at 4 CPUs each, four burners each, in one slice with a 2-CPU ceiling
   4 s: 8043 ms of CPU (ceiling 8000)
```

## Found in review

The reviewer ran P1 and P2 again with the same result (grant 19984 ms against 5091 ms without; 77% / 23%), and found:

```
docker run with four burners, from a session capped at 1 CPU, no grant:  20015 ms in 5 s      # not limited at all
a plain systemd-run --user --scope from that session:                     6020 ms in 3 s      # the allowance can be left on purpose
second start with a scope name still in use by a leftover child:         exit 1               # names must be new each time
Node start-up in a scope at its cap:                                      407 to 602 ms, against 52 ms
test-core-budget.mjs under a 4 or 8 CPU cap, others holding 8:             given 0, so it waits
engine killed, its detached shell and the grant CLI survive:              grant still active at 6 s, with and without a session scope
  ... then the session scope stopped by name:                             grant inactive within 1.5 s
innocent session starting Node, session ceiling full:                     204 to 288 ms, against 45 to 51 ms
```

## Found in this repository: a core pool for its own tests

None of the notes mention it. `scripts/test-core-budget.mjs` already shares one pool of CPUs between every test run
on a machine: cores minus 12 kept back, at most 8 per run, a run takes what is free down to 2 and otherwise waits, leases
are files in the temp directory under a `mkdir` lock, and a lease whose process is dead is reclaimed. It has been in use
since 2026-10-18. Work grants are that idea made general: any command, any repository, recorded and shown. The pool
sizes itself from the CPUs it can see but counts everyone's leases, so under a cap it can be given nothing. It has to be off both
under a grant and inside a session allowance.
