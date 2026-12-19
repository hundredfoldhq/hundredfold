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
   of it. Heavy work without a grant still runs, slowly, and hurts nobody else.
2. **Automatic wrapping**: where the engine lets us see a command before it runs, a recognised heavy command is rewritten
   to go through a grant. Claude Code and OpenCode have that seam installed today; Pi and Codex could.
3. **Instruction**: a prompt line and a skill, present only while the feature is on.

**Why**: instructions are forgotten, and hooks fail open and miss commands started by other tools. The allowance needs
neither the model nor the hook, works for every engine, and was shown to work without root (probes P1, P2). It also removes
the reason to cheat: the grant is the fast path.

**Rejected**: refusing heavy commands (the model re-spells them, and a wrong match blocks real work); path shims (missed by
absolute paths and `node_modules/.bin`); instructions alone (kept for hosts where nothing else is possible).

## R3. The queue lives on the machine that runs the work

**Decision**: grants are handed out on the host where the command runs. The gateway sets the policy, reads the record and
shows it. It is not asked for each grant.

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
exits with its exit code. The grant is held by the running process: when the process is gone, so is the grant.

**Why**: holding by process needs no lease renewal and cannot leak. Agents already know how to run a command.

**Waiting**: no engine needs a ticket system. Claude Code runs it in the background and is woken; Codex yields and polls on
its own; Pi has no limit; on OpenCode Hundredfold already sets the command time limit, up to 30 minutes. Past a set limit
the CLI gives up with its own exit code and says to try again later. A hook must never be what waits: hooks time out and
then let the command run.

**Rejected**: tickets with polling (costs a model turn per poll and can be forgotten); leases with heartbeats (solve a
problem holding by process does not have).

## R5. Two backends, because there are two real users of them

**Decision**: `enforced` (systemd and cgroup v2) and `command` (hand the work to an external command the operator already
has). The backend contract is written down, but there is no plugin loader for third-party backends.

**Why**: Principle V: no extension point without a consumer. Both of these have one. `command` is itself the extension
point: anything that can be put in a script can be a backend, without a fork.

**Rejected for now**: `nice` as a backend (it only ranks work within one login session, so it would claim more than it
does); an SSH or cloud-VM backend built in (`command` covers it); macOS and Windows enforcement (no consumer).

## R6. How the enforced backend uses CPU

**Decision**: one ceiling for all grants together, so sessions, the gateway and logins always have CPUs left. Each grant is
capped at the size it was given. Sessions outrank grants when both want the same CPU.

**Why**: the cap is what makes Node report the right CPU count, so vitest and similar tools pick a sensible number of workers
with no flag (probe P3). Without it a test run starts 64 workers inside an 8-CPU share. The cost is that a lone grant does
not use an otherwise idle machine; the grant size is the setting to raise.

**Check, never trust**: systemd accepts limits it then ignores (`AllowedCPUs`, `IOWeight` without root). The backend reads
each limit back and refuses to call a host enforced if it did not take.

## R7. Docker needs one step from an administrator

**Decision**: each container started with `docker run` under a grant is labelled and capped at the grant's size, with no setup.
That is per container: three of them can use three times the grant. A shared ceiling over all of them needs one slice created once by an administrator; Hundredfold prints that command and
never runs it. Compose, image builds and tools that call the Docker API themselves are covered only if the administrator also
makes that slice Docker's default, which affects every container on the machine. The page shows which level a host has.

**Why**: Docker's daemon creates containers outside every user's limits. Nothing done from inside a grant can change that.

**Open, for the plan**: a proof of each level on a host where an administrator has run the setup.

## R8. Auto-Dispatch keeps deciding when Todos start

**Decision**: Auto-Dispatch spends model allowance; work grants share CPU. They stay two mechanisms. They join in two
places: the walk is shown each host's load and queue, and an optional hard rule stops it starting more while a host's
queue has been long for some time. That rule is off by default.

**Why**: with grants in place, one more session does not overload a machine, it only joins a queue. Holding back starts
by CPU load would waste allowance, which is lost when its window resets (Principle II).

## R9. History is a new table

**Decision**: one CPU sample per host about every 30 seconds, averaged to one row a minute after a day and dropped after 30
days. Grants are kept as long. A sleeping host is a gap, and is never woken to be measured. Each sample separates CPU used
by grants, by agent sessions and by everything else.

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
[schedulers note](research/schedulers.md) suggests named classes (test, build, full suite). A size on the list entry does the same job without agents
having to choose.
