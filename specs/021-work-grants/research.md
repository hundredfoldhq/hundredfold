# Research: Work Grants

The decisions the spec rests on, each with why and what was rejected. Evidence is in `research/`:
[agent harnesses](research/agent-harnesses.md), [OS mechanisms](research/os-mechanisms.md),
[code map](research/codebase-map.md), [schedulers](research/schedulers.md) and [probes](research/probes.md).

## R1. Limit heavy commands, not agents

**Decision**: the unit of a grant is one command and everything it starts. Sessions are never queued.

**Why**: a session mostly waits on a model. The products that limit something limit the number of agents (Gas Town,
OpenHands) or give each agent its own machine. None documents a queue for heavy commands.

**Rejected**: a cap on sessions or on Auto-Dispatch starts by CPU load. It holds back work that costs no CPU.

## R2. Make the ungranted path slow, rather than trying to catch every command

**Decision**: three layers, strongest first.
1. **Session allowance** (enforced hosts): each agent session starts inside a small CPU allowance. A grant is the way out
   of it. Heavy work without a grant still runs, slowly. All sessions together have a ceiling too, so many of them doing it at
   once cannot use up the reserve. Docker containers are not covered (R7).
2. **Automatic wrapping**: where the engine lets us see a command before it runs, a recognised heavy command is rewritten
   to go through a grant. Claude Code and OpenCode have that seam installed today; Pi and Codex could.
3. **Instruction**: a prompt line and a skill, present only while the feature is on.

**Why**: instructions are forgotten, and hooks fail open and miss commands started by other tools. The allowance needs
neither the model nor the hook, works for every engine, and was shown to work without root (probes P1, P5). It also removes
the reason to skip the grant, because the grant is the fast path. It guards against forgetting, not against a determined agent:
a session can start its own unit outside the allowance, and nothing short of separate users would stop that.

**What starting sessions in their own unit must not break** (checked in review): the process id, start time and terminal survive.
A unit name must be new for each start, because a leftover child keeps the old one alive and the start then fails. If the unit
cannot be created, the session starts without an allowance and the host is shown as not working. At its allowance an engine is
slow too (Node took 0.4 to 0.6 s to start against 0.05 s), so the plan must test that command checks and stopping still work.

**Rejected**: refusing heavy commands (the model re-spells them, and a wrong match blocks real work); path shims (missed by
absolute paths and `node_modules/.bin`); instructions alone (kept for hosts where nothing else is possible).

## R3. The queue lives on the machine that runs the work

**Decision**: grants are handed out on the host where the command runs. The gateway sets the policy, reads the record and
shows it. It is not asked for each grant. If two gateways set different numbers for one host, the smaller applies.

**Why**: the two obstacles in the code map disappear. The CLI cannot reach the gateway from a remote host today, and a
shell command holds the gateway's bearer token but nothing proving which session it is. A host-local queue needs neither.
It also keeps working through a gateway restart or a dropped connection, and two gateways using one build host share one
queue. The repository's own test pool already works this way.

**Cost**: the session id on a grant is a claim, not a proof. That is fine for a record and a fairness rule, and no
permission may ever rest on it.

**Rejected**: a queue in the gateway (a gateway restart would stall every build); a grant tool in the MCP belt (taxes every
session's prompt, Principle IV, and cannot hold a process anyway).

## R4. One command, `hundredfold grant run -- <command>`, that waits by itself

**Decision**: the CLI queues, prints its place, runs the command in the same directory with the same input and output, and
exits with its exit code. On an enforced host each grant is a systemd **scope**, and the live scope, not the CLI, is what
holds the
CPUs. Four things end it, and none needs a Hundredfold process that is always running:
- the work ends, and systemd removes the scope;
- a small supervisor inside the scope, the parent of the work, sees that its caller **or the session's engine** has gone and stops
  the scope. Watching the caller alone is not enough: an engine that crashes leaves its background shells alive, and the caller
  with them;
- the scope is bound to its session's scope, and stopping or cleaning up a session stops that scope by name, which ends its grants;
- systemd's own time limit on the scope.

When the main command exits and leaves children, the supervisor stops them and still returns the command's exit code.
If the supervisor alone is killed, the scope still counts as held, and the next grant request or load sample on that host clears
it up. With no scopes (the command backend), the CLI process is the holder.

**Why**: the kernel knows when a scope is empty, so there is no lease to renew, and CPUs are never given out twice. All four
endings were probed (P5 and `os-mechanisms.md` section 2), except watching the engine, which the plan must test. A scope keeps the command a child of its caller, so stopping by
process tree still works; a systemd *service* would not. Agents already know how to run a command.

**Waiting**: no engine needs a ticket system. Claude Code runs it in the background and is woken; Codex yields and polls on
its own; Pi has no limit. On OpenCode the wait and the work share one command time limit, which Hundredfold's own plugin
sets, so that plugin must raise it for granted commands. Past a set wait the CLI gives up with its own exit code, and the same
request made again soon keeps its place. A hook must never be what waits: hooks time out and
then let the command run.

**Rejected**: tickets with polling (costs a model turn per poll and can be forgotten); leases with heartbeats (solve a
problem holding by process does not have).

## R5. Two backends, because there are two real users of them

**Decision**: `enforced` (systemd and cgroup v2) and `command` (hand the work to an external command the operator already
has). The backend contract is written down, but there is no plugin loader for third-party backends.

**Why**: Principle V: no extension point without a consumer. Both of these have one. `command` is itself the extension
point: anything that can be put in a script can be a backend, without a fork.

**Rejected for now**: `nice` as a backend (it only ranks work within one login session, so it would claim more than it
does); an SSH or cloud-VM backend built in (`command` covers it); macOS and Windows enforcement (no consumer);
[sandbox-runtime](https://github.com/anthropics/sandbox-runtime) (read at `47408b1`, not run: it limits files, network and Unix
sockets, and has no CPU limit). By its docs its Linux default blocks all Unix sockets, which would also stop a grant from
reaching systemd, so a grant asked for inside such a sandbox must fail with that reason.

## R6. How the enforced backend divides CPU

**Decision**: three ceilings that fit inside the machine with room to spare: grants, sessions, containers (R7). What is left is
the reserve. Each grant is also capped at the size it was given, and each session at its allowance. Because the ceilings fit,
no group has to outrank another. If the operator's numbers do not fit, Settings warns.

**Why**: a ceiling is the only guarantee available without root (`os-mechanisms.md`). The cap per grant is what makes Node report
the right CPU count, but only while nothing above it has a limit: with one on the slice, Node 22 (libuv 1.51) reports the slice's (scope 2
under slice 4: 4; scope 4 under slice 32: 32; scope 2 with no slice limit: 2). So the grants slice has none, and the grant budget is held by
the cap on each grant and by admission: two 2-CPU grants with four busy loops each used 16.2 s of CPU in 4 s, against 16 allowed. Sessions
do need their shared ceiling, because their allowances add up to more than it, so in a session without a grant Node reports the ceiling, not
the allowance, and such a tool starts more workers than it has CPUs for. The cost is that a lone grant does not use an otherwise idle machine; the grant size is the
setting to raise.

**What the session ceiling costs**: it protects grants and the reserve, not agents from each other. With it full, a session doing
nothing heavy took 0.2 to 0.3 s to start Node against 0.05 s (found in review).

**Check, never trust**: systemd accepts limits it then ignores (`AllowedCPUs`, `IOWeight` without root), and a limit set at
run time
is gone after a reboot. The limits are read back at the start of every grant, on the host, so it works with the gateway away.

**Rejected**: weights alone, so that grants yield to sessions (probe P2 shows they can). Weights only rank work; they leave
no reserve.

## R7. Docker needs an administrator, or containers are not limited

**Decision**: an administrator creates one slice with a ceiling and makes it Docker's default parent for containers. Hundredfold
prints the commands and never runs them. Without that, containers on the host are shown as not limited.

**Why**: Docker's daemon starts containers outside every user's limits. A container started from a session capped at 1 CPU
used 4 (found in review). The usual case is a test script that starts containers itself, by Compose or through the API, and
only the daemon's default reaches those. It is the only option that is the hard limit the operator asked for.

**Costs, which the gate question states**: it covers every container on the machine, agents' or not. Docker has to be restarted to
take it, which stops running containers unless live restore is on. Containers that name their own parent are not covered.

**Rejected**:
- *A `docker` wrapper on the path that adds limits.* It misses the API, Compose and image builds, and a limit per container
  does not
  add up to a limit: ten containers capped at one CPU use ten.
- *Watching for new containers and capping them* (`docker update` needs no root). Nothing says which grant a container belongs to,
  and it acts after the start. Kept in mind as a fallback if the administrator's step is refused.

**Settled later** (`research/docker-ceiling.md`): the default parent alone lets a default `docker build` escape, so the step also puts Docker's
own service in the slice, with a high weight so it keeps answering. The ceiling must be below the machine's CPU count, so a machine with one
CPU cannot use the step.

**Was open, for the plan**: proof on a host where the step was done, for `docker run`, Compose, the API and image builds. Builds
are the
least certain.

## R8. Auto-Dispatch keeps deciding when Todos start

**Decision**: Auto-Dispatch spends model allowance; work grants share CPU. They stay two mechanisms that meet in one place: the
walk is shown each host's load and queue. Nothing blocks a start because of load.

**Why**: with grants in place, one more session does not overload a machine, it only joins a queue. Holding back starts by
CPU load
would waste allowance, which is lost when its window resets (Principle II). The operator reached the same view in his request.

**Rejected for now**: a hard rule in the gateway that stops starts while a queue is long. Offered at the gate as the alternative.

## R9. History is a new table

**Decision**: one CPU sample per host about every 30 seconds, averaged to one row a minute after a day and dropped after 30
days. Grants are kept as long. A sleeping host is a gap, and is never woken to be measured. Nor is an idle one kept awake:
after 15 minutes
with no session or grant there, sampling stops until there is one. Each sample separates CPU used by grants, by agent sessions,
by containers and by everything else.

**Why**: nothing records host load today. The spend table already prunes itself on write; a JSON history file would be
rewritten whole on every sample.

## R10. First come, first served, with one fairness rule

**Decision**: requests start in the order they were made, except that a session already running a grant waits behind sessions
that have none. A request that has waited ten minutes is next whatever the rule says. Nothing overtakes the next request in
line, but that request may start with fewer CPUs than it asked for, down to half, rather than wait for an exact fit.

**Why**: documented simple queues are first come, first served, and that is enough for 5 to 50 waiting items. The one rule stops
an agent with many requests from holding everyone up, and the ten-minute limit is the ageing that any such rule needs.

**Rejected**: priorities chosen by agents (every agent's work is urgent to it); backfill (needs run times nobody knows yet);
shares by past use (built for many users; here there is one).

## R11. Admit by counting CPUs, not by measuring load

**Decision**: a grant starts when its CPUs fit in the budget. Measured load and pressure are shown, not used to admit.

**Why**: of the systems studied, only Ninja and GNU parallel admit by load, and load average lags. Because every grant is capped
at its size, the count is accurate. The reserve covers work outside grants.

**Rejected for now**: holding grants back while the host is under pressure from other work. It is a sensible second brake; the
load history will show whether it is needed.

## R12. A request can be a bare "heavy"

**Decision**: size is optional. The host's default applies, an entry in the heavy-command list can carry its own size, and a
caller may name a number of CPUs.

**Why**: no source says people or programs estimate well, and a wrong guess by an agent costs more than a fixed default. The
[schedulers note](research/schedulers.md) suggests named classes (test, build, full suite). A size on the list entry does
the same job without agents
having to choose.

## R13. A session enters its allowance from a shell prelude

**Decision**: the engine is started through a few lines of `sh` that ask systemd to put the shell's own pid in a new scope,
wait up to a second to see it there, then `exec` the engine. If any step fails the engine is `exec`ed anyway, at once.

**Why**: probed on 2026-12-29 (systemd 257, no root). The pid and arguments the gateway sees do not change, it works over ssh
with a terminal, it added about 0.1 s, four busy loops in a 1-CPU session used 3093 ms in 3 s, Node reported one CPU, and with
no session bus the command still ran. FR-027 holds by construction.

**Rejected**: `systemd-run --scope` as the parent command (if the unit cannot be made, the engine does not start).

## R14. The host's queue is a small SQLite file

**Decision**: `better-sqlite3`, already a dependency, in the user's local state directory on the host. Admission is one
`BEGIN IMMEDIATE` transaction.

**Why**: the lock is released by the kernel when a process dies, so there is no stale lock to take over, unlike the lock
directory in `scripts/test-core-budget.mjs`. Queue and record are the same rows. It is never opened from another machine: the
gateway asks the host's own command line for it.
