# Feature Specification: Work Grants

**Feature Branch**: `spec/work-grants`

**Created**: 2026-12-19

**Status**: Approved 2026-12-29, with every recommended answer (see Decisions at the gate)

**Input**: Many agent sessions share one machine, and several starting a test suite or a build at once slows all of them. Let
every agent run at once, but make heavy work ask first and wait its turn. It must work differently in different places:
enforced by the operating system on a build machine, including Docker; and by asking nicely on a computer with no
administrator access, where an existing command already sends heavy work to a remote machine. It is off until turned on in
Settings or the config file. A page shows each machine's CPU over time and the grants. Relate it to Auto-Dispatch.

## Terms

- **Heavy work**: a command that keeps several CPUs busy: a test suite, a build, a typecheck, a repository-wide lint.
- **Work grant** (grant): permission for one command, and everything it starts, to use a stated number of CPUs on one host.
- **Host**: a machine that runs agents: the gateway's own, or a remote one.
- **Grant budget**: the CPUs on a host that all running grants share.
- **Session allowance**: the few CPUs one agent session may use without a grant, on an enforced host. All sessions together
  also have a **session ceiling**.
- **Container ceiling**: the CPUs all Docker containers on the host share, where an administrator has set that up.
- **Reserve**: what is left, kept for the gateway, logins and everything else.
- **Backend**: how a host runs granted work. **Enforced**: the operating system holds the limits. **Command**: an
  external command the operator already has runs the work, and agents are asked to use it. **Off**: no grants on that host.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Heavy work takes turns on a build machine (Priority: P1)

Ten agents are working on one build machine. Six of them reach "run the tests" in the same minute. Each runs its tests
through a grant. The first few start at once, each held to its CPUs. The others are told their place in the queue and start
by themselves as room appears. The other four agents, the gateway and the operator's terminal stay responsive throughout.

**Why this priority**: this is the problem. Everything else supports it.

**Independent Test**: on a Linux host with the enforced backend and its CPUs fully divided (gate question 2), start twice as
many full-machine commands as fit, while enough sessions to fill the session ceiling do heavy work without a grant. Measure
CPU used per grant and per group, the order they ran in, and the delay of a small command in the reserve.

**Acceptance Scenarios**:

1. **Given** room in the budget, **When** an agent runs a command through a grant, **Then** it starts within a second, in the
   same directory, with the same input and output, and the caller gets its exit code.
2. **Given** the budget is full, **When** another command asks, **Then** it waits, prints its place and what it is waiting for,
   and starts with no further action when there is room.
3. **Given** a running grant of 8 CPUs, **When** its command starts 64 busy processes, **Then** together they use no more than
   8 CPUs.
4. **Given** grants, sessions and containers each use all they are allowed, **Then** the reserve is still free.
5. **Given** a grant's command exits or crashes, its caller is killed, or its agent
   session is stopped or its engine crashes, **Then** within five seconds nothing it started on the host is left running and its CPUs are free. CPUs are never given out again while work
   from the old grant is still running.
6. **Given** the gateway restarts, **Then** grants whose caller survives carry on, such as a person's or another gateway's. Grants of
   sessions that the restart stops end with them. Both are in the record afterwards, and a waiting request made again after the
   restart keeps its place (FR-006).
7. **Given** a command already running under a grant starts another grant, **Then** the inner one runs inside the outer at
   once. It never queues behind itself.

---

### User Story 2 - Agents use grants without having to remember (Priority: P1)

An agent types `pnpm test`, as it always has. On an engine where Hundredfold sees commands before they run, the command goes
through a grant by itself. On any engine, if a heavy command slips past, it runs inside the session's small allowance: slow for
that agent. Grants, the gateway and the reserve are untouched. If several sessions do this at once they fill the ceiling all
sessions share, and other agents slow down too. Containers are the exception: see User Story 6.

**Why this priority**: a queue that agents forget to join does nothing.

**Independent Test**: with the feature on, one session per engine is asked only to "run the tests". Check that the work ran
under a grant, or was held to the session allowance.

**Acceptance Scenarios**:

1. **Given** automatic wrapping is on, the engine supports it and none of FR-011's exceptions applies, **When** the agent runs a
   recognised heavy command, **Then** it runs under a grant, and the agent can see that it did.
2. **Given** an enforced host, **When** a session runs heavy work with no grant, **Then** its processes together use no more
   than its allowance, and all sessions together no more than the session ceiling. Containers it starts are not counted here.
3. **Given** the feature is on, **Then** the session's instructions have one short line on heavy work and the work-grant skill is
   available. **Given** it is off, **Then** neither is present, and no command is rewritten.
4. **Given** a command that is not heavy, **Then** it runs exactly as typed, with less than 50 ms added.
5. **Given** the wait reaches its limit, **Then** the agent gets a clear "still waiting, try again" result that is not mistaken
   for failing tests, and asking again within ten minutes keeps the request's place.
6. **Given** an engine with a time limit on commands, **Then** waiting does not use up the time the work itself is allowed. Work
   that waited is not cut off part-way because of the wait. One exception in this version: on OpenCode 2.6 and later in server mode, up to
   four of a command's ten minutes can go to waiting.
7. **Given** a session at its allowance, **Then** stopping it, its command checks and its messages still work.

---

### User Story 3 - A computer with no administrator access (Priority: P2)

On another computer nothing can be enforced, and a command that runs heavy work on a remote machine already exists. The
operator names that command in Settings. Agents there are told to use grants; a grant hands the work to that command and
records who asked, what ran, how long it took and how it ended.

**Why this priority**: the second real environment, and the proof that the layer does not depend on one mechanism.

**Independent Test**: on a host with no systemd, point the backend at a small script that stands in for the external command.
Run a passing, a failing and a cancelled command through grants and compare the record.

**Acceptance Scenarios**:

1. **Given** the command backend, **When** a grant runs, **Then** the configured command receives the work, and its output and
   exit code come back unchanged.
2. **Given** this backend, **Then** setting it up and using it never needs administrator rights.
3. **Given** this backend, **Then** every screen calls the host "asked, not enforced", and shows no CPU figure for the
   remote machine.
4. **Given** the operator set how many grants may run at once there, **Then** the rest wait in the queue. **Given** it is not
   set, **Then** grants go straight to the external command, which may have a queue of its own.
5. **Given** a grant is cancelled or its agent stops, **Then** the external command is interrupted and given time to stop the
   remote work. If it cannot confirm that, the grant is recorded as "ended here, remote state unknown".
6. **Given** the external command is missing or cannot start, **Then** the grant fails with that reason. The work is not
   silently run on the local machine instead.

---

### User Story 4 - See the load and the queue (Priority: P2)

The operator opens a new page from the sidebar and sees each machine's CPU over the last hour, day or week, graphs of the
grants running and waiting over the same time, what heavy work is running now and for which agent and Todo, and what is
waiting and for how long.

**Why this priority**: without it there is no way to tell whether the feature helps, or what to set the budget to.

**Independent Test**: run a known load for ten minutes, then compare the page with the host's own figures.

**Acceptance Scenarios**:

1. **Given** hosts in use, **Then** each shows CPU over time for the chosen range, split into grants, agent sessions,
   containers and everything else where the host can measure it.
2. **Given** the same range, **Then** the number of grants running and waiting is graphed on the same time axis.
3. **Given** running and waiting grants, **Then** each shows its command, agent, Todo, CPUs, state and times, and links to the
   session.
4. **Given** a host was asleep or idle long enough that measuring stopped, **Then** its line has a gap, never a zero. Looking at
   the page neither wakes it nor keeps it awake.
5. **Given** a waiting or running grant, **When** the operator cancels it, **Then** it stops, and the agent is told it was
   cancelled by the operator.
6. **Given** a phone, **Then** the same facts fit without sideways scrolling.

---

### User Story 5 - Turn it on safely (Priority: P2)

The operator turns work grants on in Settings and picks a backend for each host. Hundredfold checks the host and says what it
can enforce there, what needs a one-off step by an administrator, and the exact command for it.

**Why this priority**: the feature is optional, and a limit that silently does not work is worse than none.

**Independent Test**: turn it on for a host that supports enforcement, one that does not, and one that is asleep.

**Acceptance Scenarios**:

1. **Given** a fresh install or an upgrade, **Then** the feature is off and nothing about running agents changes.
2. **Given** the enforced backend is chosen for a host that cannot enforce, **Then** Settings says why, and the host is shown as
   not working. It is never shown as enforced.
3. **Given** a step needs an administrator, **Then** the command is shown for a person to run. Hundredfold never runs it.
4. **Given** the same settings written in `config.yaml`, **Then** the result is the same. A mistake there is reported by name.
5. **Given** the feature is turned off, **Then** the limits on running sessions and grants are lifted within a minute (a running
   grant keeps its limit until it ends if another gateway still uses grants on that host), waiting work starts, and new sessions start with no allowance.
6. **Given** it is turned on while sessions run, **Then** those sessions are not covered until they next start, and the host shows
   how many are not yet covered.
7. **Given** a host where the agents' user services end when the last login does, **Then** Settings says so and gives the command
   to change it, before the host can be enforced.
8. **Given** numbers that add up to more than the host has, **Then** Settings warns that the reserve is not guaranteed.

---

### User Story 6 - Containers count too (Priority: P2)

A test suite starts a database and a browser in Docker. Docker starts containers outside every limit placed on the agent or
its grant, whether or not there is a grant. So containers get a ceiling of their own, set up once by an administrator, and the
page says plainly whether a host has it.

**Why this priority**: containers otherwise escape every limit, and they are common in heavy work.

**Independent Test**: with and without the administrator's step, start containers that want every CPU by `docker run`, by
`docker run` inside a script, by Compose, by an image build and through the Docker API, both with and without a grant. Measure
each.

**Acceptance Scenarios**:

1. **Given** the administrator's step was done, **Then** all containers on the host, however they were started, together stay
   within the container ceiling. Containers that name their own parent group are the one exception, and the docs say so.
2. **Given** the step was not done, **Then** containers are not limited, Settings and the page say "containers not limited" for
   that host, and the CPU they use is shown.
3. **Given** the operator is about to have the step done, **Then** Settings says what it changes: it applies to every container on
   the machine, including long-running ones, and Docker must be restarted once, which stops running containers.
4. **Given** a kind of container start that testing shows is not held by the ceiling, **Then** Settings and the docs name it.

---

### User Story 7 - Auto-Dispatch can see the load (Priority: P3)

Auto-Dispatch goes on starting Todos by model allowance. It can now also see how busy each host is and how long its queue is,
so its reasons can mention them and the operator's own rules can refer to them.

**Why this priority**: useful, but grants already keep the machine healthy without it.

**Independent Test**: run a walk with a long queue on one host, and check that the queue is in what the walk was given.

**Acceptance Scenarios**:

1. **Given** work grants are on, **Then** each walk is given every host's load and queue.
2. **Given** a long queue, **Then** the gateway does not block starts because of it. The operator can write such a rule in words.

### Edge Cases

- **A request larger than the grant budget** is reduced to it and says so. It does not wait for ever.
- **A small request behind a large one**: see FR-008; neither can be starved.
- **A grant that never ends** (a server, a watch mode) is stopped at the time limit, recorded as timed out.
- **The host loses power**: after a restart, grants that were running are recorded as lost. Waiting ones hold nobody up: they are passed
  over, and recorded as given up once their ten minutes have run out.
- **Two gateways, or a person, on one host** share one queue, because the queue belongs to the host. If the gateways set
  different numbers, the smaller applies, and both show it. Turning the feature off on one leaves the other's sessions as
  they are.
- **A compound command** (`cd web && pnpm test | tail`) is wrapped whole, with its meaning unchanged. If that cannot be done
  safely it is left alone, and the allowance applies.
- **A repository with its own CPU pool**: this one has one for its tests, and under a limit it can be given nothing and wait on
  other people's runs. It must be switched off both under a grant and inside a session allowance.
- **The limit did not take, or has gone**: the operating system can accept a limit and ignore it, and a restart of the host can
  remove one. Limits are read back at every grant. If one is missing it is set again; if that fails the host is not working.
- **A session cannot be given its allowance**: it starts anyway, without one, and the host counts it as not covered. Its heavy
  commands still take turns. Agents are never stopped by this feature.
- **An agent that tries to get out**: a session can start work outside its allowance on purpose. This guards against forgetting,
  not against a determined agent.
- **A scoped department** gets the instruction, the skill and the grants like any other.

## Requirements *(mandatory)*

### Functional Requirements

**Asking and waiting**

- **FR-001**: Agents and people MUST be able to run any command under a grant with one command-line command, which waits if
  needed and returns the work's output and exit code unchanged.
- **FR-002**: A request MAY state how many CPUs it wants. Without that it gets the size set for that kind
  of command, or the host's default.
- **FR-003**: Agent sessions MUST NOT be delayed, queued or limited in number by this feature.
- **FR-004**: A grant MUST last exactly as long as its work is running on the host. It MUST be ended when its caller or its
  session ends, including when the session's engine crashes but leaves background shells behind. Its CPUs MUST NOT be given out while any of its work still runs.
- **FR-005**: Granting MUST keep working while the gateway is stopped or cannot be reached.
- **FR-006**: A waiting request MUST say its place, why it waits, and MUST stop after a set time (25 minutes unless
  changed) with an exit code that means "still waiting" and nothing else. The same request (same session, directory
  and command) made again within ten minutes MUST keep its place. A place nobody is waiting in MUST be passed over, so it never
  holds up the queue.
- **FR-007**: The granted work MUST be told its CPU count, in one documented variable and in the variables common tools read, where the count is known (enforced hosts).
- **FR-008**: Requests MUST start in the order they were made, except that a session already running a grant waits behind
  sessions that have none. A request that has waited ten minutes is next regardless. Nothing overtakes the next request, which
  may start with fewer CPUs than it asked for, down to half, and is told how many it got.
- **FR-009**: Every grant MUST have a time limit on its running time, 60 minutes unless changed for the host or the command.
  Waiting MUST NOT count towards it.

**Getting agents to ask**

- **FR-010**: While the feature is on, every session on a host with a backend MUST get one short instruction line and have the
  work-grant skill. While it is off, neither may appear.
- **FR-011**: With automatic wrapping on, recognised heavy commands MUST be run under a grant on every engine that lets
  Hundredfold see a command before it runs, except where that could change what the command does, hold a grant for work that does not end, or
  get round a permission rule or a question the user would have been asked. The gateway contract ("Heavy commands") names every
  exception. Docs and Settings MUST list which engines wrap, and the docs the exceptions.
- **FR-012**: The list of heavy commands MUST come with sensible defaults, and the operator can add to it and remove from it.
- **FR-013**: On an enforced host, if the allowance is on, the processes of each agent session MUST be held to it outside grants,
  and all sessions together to the session ceiling. Containers are covered by FR-019 only.

**Backends**

- **FR-014**: Each host MUST have its own backend: off, enforced or command. One install can mix them.
- **FR-015**: The enforced backend MUST hold each grant to its CPUs, and all grants together to the grant budget, without
  administrator rights.
- **FR-016**: The enforced backend MUST confirm on the host that the limits are in force before a host is shown as enforced, and
  again at the start of every grant, including while the gateway is away.
- **FR-017**: The command backend MUST pass work to the configured command and never need administrator rights.
- **FR-018**: A backend that cannot do its job MUST fail with a reason when a grant is asked for by name. Automatic wrapping MUST
  instead leave commands as typed on a host that is not working. Work MUST NOT run unlimited while shown as limited.
- **FR-019**: With an administrator's step, all containers on a host MUST share one ceiling. Without it, the host MUST be shown as
  not limiting containers.

**Settings and record**

- **FR-020**: The feature MUST be off by default. Settings and `config.yaml` MUST both control it, with the same checks.
- **FR-021**: Every grant MUST be recorded: command, host, session, employee, Todo, CPUs, backend, times asked, started and
  ended, how it ended, and CPU time used where it can be measured. Values that look like secrets MUST be removed from
  the command.
- **FR-022**: CPU load per host MUST be sampled about every 30 seconds while the feature is on, and kept for 30 days. A
  sleeping host MUST NOT be woken for it, and an idle one MUST NOT be kept awake by it: with no agent session or grant on a host
  for 15 minutes, sampling there stops until there is one.
- **FR-023**: The operator MUST have a sidebar page with load per host, graphs of grants running and waiting, and the queue,
  and be
  able to cancel a grant there or from the command line. The design is chosen at the gate (`concepts/`).
- **FR-024**: A grant's session is a claim made by the caller. It MUST NOT be used to permit anything.

**Auto-Dispatch**

- **FR-025**: Each walk MUST be given host load and queue while the feature is on.

**Keeping agents working**

- **FR-026**: Stopping a session, its command checks and its terminal MUST work as before while a session is at its allowance.
- **FR-027**: If a session cannot be given its allowance, it MUST start without one, and the host MUST count it as not covered.
  Its heavy commands are still wrapped.

### Key Entities

- **Host policy**: one host's backend, grant budget (or, for the command backend, how many run at once), default grant size,
  session allowance and ceiling, container ceiling, time limits, external command.
- **Grant**: one request and its life: queued, running, then finished, failed, cancelled, timed out, gave up or lost.
- **Load sample**: one host at one time: CPU used by grants, by sessions, by containers and by the rest, and how much work
  was waiting for CPU.

## Success Criteria *(mandatory)*

- **SC-001**: On an enforced host with its CPUs fully divided, with twice as many full-machine commands as fit and the session
  ceiling also full, over any 30-second window total grant CPU is at most 5% over the grant budget, each grant at most 5% over
  its own size, and all sessions at most 5% over their ceiling. Containers are measured separately against theirs.
- **SC-002**: During that test a one-CPU command run in the reserve takes no more than 1.5 times as long as on the idle machine,
  and the gateway answers a status request in under a second. The slowdown of a session that is doing nothing heavy while the
  session ceiling is full is measured and published with the result.
- **SC-003**: Over 50 grants ended in mixed ways (finished, failed, caller killed, agent stopped, gateway restarted, host
  restarted), none stays held, none leaves work running, and none is missing from the record.
- **SC-004**: Asked only to "run the tests", sessions on engines with automatic wrapping, and with no permission rules of the user's own,
  use a grant in at least 19 of 20 runs.
- **SC-005**: With the feature off, agent instructions, the skill list, process start-up and commands are the same as before it.
- **SC-006**: The same three commands (pass, fail, cancel) give the same results to the caller on both backends.
- **SC-007**: From the page alone, the operator can say which host was busiest in the last day and what caused it.

## Out of scope

- Building the remote machine, its file syncing or its start and stop: the external command owns those.
- Limits on memory, disk or network. The record and settings leave room for memory next.
- Enforcement on macOS and Windows. The command backend works on both.
- A loader for third-party backends. The command backend takes any script.
- Other people's processes and long-running services on a host. They show as "everything else".

## Assumptions

- The enforced backend needs Linux with systemd and cgroup v2, and user services that outlast the last login ("lingering").
  Hosts without them use the command backend or stay off.
- Agents on one host run as one operating-system user, as they do today.
- The external command takes the work as arguments, waits for it, returns its output and exit code, gets the files there itself,
  and stops the remote work when interrupted (gate question 6).

## Decisions at the gate

The operator accepted every recommendation below on 2026-12-29 and asked for the build to go ahead without a second stop at
the plan: (1) session allowance plus automatic wrapping; (2) 32 CPUs for grants at 8 each, 12 for sessions at 4 each, 12 for
containers, 8 free, wait 25 minutes, run 60; (3) the administrator's Docker step, once its exact commands are proven, run by the
operator; (4) page A; (5) Auto-Dispatch sees load and is never held back by it; (6) the enforced backend first, the command
backend tested against a stand-in script.

## Questions for the gate

1. **How firmly should agents be steered on the build machine?** Recommended: a small allowance for every session, plus automatic
   wrapping. An agent that skips the grant is then slow. If several do at once, other agents slow down as well, but granted
   work and the gateway do not. None of this holds for Docker containers (question 3).
   Others: wrapping only; instructions only.
2. **How should a 64-CPU machine be divided?** Recommended: 32 for grants (four at a time, 8 each), 12 for all sessions together
   (4 each at most), 12 for containers, 8 always free. The last two hold only if question 3 is a yes. A grant may run 60 minutes and wait 25. A limit that is too short kills
   real work, so these can be changed per command.
3. **May an administrator's step be used for Docker on the build machine?** Without it, containers are not limited at all. That
   includes a database or browser that a test suite starts. If you say no, containers can use up the 8 free CPUs. With it,
   every container on that machine shares the 12 CPUs, including long-running ones that have nothing to do with agents, unless it
   names its own parent group. We have not tested this yet, and image builds may turn out not to be covered. It needs `sudo` once
   and one Docker restart, which stops running containers. It can be undone with one more restart. Recommended: yes. Other: leave
   containers unlimited and only show what they use.
4. **Which page design?** See `concepts/`.
5. **How should this relate to Auto-Dispatch?** Recommended: Auto-Dispatch still goes by model allowance and can see
   the load, but is never held back by it. Other: add a hard rule that stops new starts while a host's queue is long.
6. **What does the existing external command look like?** Needed before its backend is fitted to it: how it is called, whether it
   has its own queue, how the files get to the remote machine, and whether stopping it stops the remote work. Recommended order:
   build the enforced backend first, and test the command backend against a stand-in script until the answers are in.
