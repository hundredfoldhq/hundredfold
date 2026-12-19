# Feature Specification: Work Grants

**Feature Branch**: `spec/work-grants`

**Created**: 2026-12-19

**Status**: Draft, waiting at the spec gate (see Questions for the gate)

**Input**: Many agent sessions share one machine, and several starting a test suite or a build at once slows all of them. Let
every agent run at once, but make heavy work ask first and wait its turn. It must work differently in different places:
enforced by the operating system on a build machine, including Docker; and by asking nicely on a computer with no
administrator access, where an existing command already sends heavy work to a remote machine. It is off until turned on in
Settings or the config file. A page shows each machine's CPU over time and the grants. Relate it to Auto-Dispatch.

## Terms

- **Heavy work**: a command that keeps several CPUs busy: a test suite, a build, a typecheck, a repository-wide lint.
- **Work grant** (grant): permission for one command, and everything it starts, to use a stated number of CPUs on one host.
- **Host**: a machine that runs agents: the gateway's own, or a remote one.
- **Budget**: the CPUs on a host that all running grants share. The rest is the **reserve**, kept for agents, the gateway
  and people.
- **Session allowance**: the few CPUs an agent session may use without a grant, on an enforced host.
- **Backend**: how a host runs granted work. **Enforced**: the operating system holds the limits. **Command**: an
  external command the operator already has runs the work, and agents are asked to use it. **Off**: no grants on that host.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Heavy work takes turns on a build machine (Priority: P1)

Ten agents are working on one build machine. Six of them reach "run the tests" in the same minute. Each runs its tests
through a grant. The first few start at once, each held to its CPUs. The others are told their place in the queue and start
by themselves as room appears. The other four agents, the gateway and the operator's terminal stay responsive throughout.

**Why this priority**: this is the problem. Everything else supports it.

**Independent Test**: on a Linux host with the enforced backend and a budget of 16 CPUs, start six commands that each want
every CPU, at 8 CPUs a grant. Measure CPU used per grant, the order they ran in, and the delay of a small command outside
the grants.

**Acceptance Scenarios**:

1. **Given** room in the budget, **When** an agent runs a command through a grant, **Then** it starts within a second, in the
   same directory, with the same input and output, and the caller gets its exit code.
2. **Given** the budget is full, **When** another command asks, **Then** it waits, prints its place and what it is waiting for,
   and starts with no further action when there is room.
3. **Given** a running grant of 8 CPUs, **When** its command starts 64 busy processes, **Then** together they use no more than
   8 CPUs.
4. **Given** the grants use their whole budget, **Then** the reserve stays free for everything else.
5. **Given** a grant's command exits, crashes, is killed, or its agent is stopped, **Then** its CPUs are free again within
   five seconds and nothing it started is left running.
6. **Given** the gateway restarts while grants run and wait, **Then** they carry on, and the record is complete afterwards.
7. **Given** a command already running under a grant starts another grant, **Then** the inner one runs inside the outer at
   once. It never queues behind itself.

---

### User Story 2 - Agents use grants without having to remember (Priority: P1)

An agent types `pnpm test`, as it always has. On an engine where Hundredfold sees commands before they run, the command goes
through a grant by itself. On any engine, if a heavy command slips past, it runs inside the session's small allowance: slow
for that agent, harmless to the rest.

**Why this priority**: a queue that agents forget to join does nothing.

**Independent Test**: with the feature on, one session per engine is asked only to "run the tests". Check that the work ran
under a grant, or was held to the session allowance.

**Acceptance Scenarios**:

1. **Given** automatic wrapping is on and the engine supports it, **When** the agent runs a recognised heavy command, **Then**
   it runs under a grant, and the agent can see that it did.
2. **Given** an enforced host, **When** a session runs heavy work with no grant, **Then** the session as a whole uses no more
   than its allowance.
3. **Given** the feature is on, **Then** the session's instructions have one short line on heavy work and the work-grant skill is
   available. **Given** it is off, **Then** neither is present, and no command is rewritten.
4. **Given** a command that is not heavy, **Then** it runs exactly as typed, with no added delay the agent can notice.
5. **Given** the wait is longer than the engine lets a command run, **Then** the agent gets a clear "still waiting, try again
   later" result that is not mistaken for failing tests.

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
5. **Given** the external command is missing or cannot start, **Then** the grant fails with that reason. The work is not
   silently run on the local machine instead.

---

### User Story 4 - See the load and the queue (Priority: P2)

The operator opens the page and sees each machine's CPU over the last hour, day or week, what heavy work is running and for
which agent and Todo, and what is waiting and for how long.

**Why this priority**: without it there is no way to tell whether the feature helps, or what to set the budget to.

**Independent Test**: run a known load for ten minutes, then compare the page with the host's own figures.

**Acceptance Scenarios**:

1. **Given** hosts in use, **Then** each shows CPU over time for the chosen range, split into grants, agent sessions and
   everything else where the host can measure it.
2. **Given** running and waiting grants, **Then** each shows its command, agent, Todo, CPUs, state and times, and links to the
   session.
3. **Given** a host was asleep, **Then** its line has a gap, never a zero, and looking at the page does not wake it.
4. **Given** a waiting or running grant, **When** the operator cancels it, **Then** it stops, and the agent is told it was
   cancelled by the operator.
5. **Given** a phone, **Then** the same facts fit without sideways scrolling.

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
5. **Given** the feature is turned off while grants run, **Then** running work finishes, waiting work starts at once
   unlimited, and new sessions start with no allowance.

---

### User Story 6 - Containers count too (Priority: P2)

A test suite starts a database and a browser in Docker. Under a grant on an enforced host, those containers are held to the
grant as well, as far as that host's setup allows, and the page says how far that is.

**Why this priority**: containers otherwise escape every limit, and they are common in heavy work.

**Independent Test**: under an 8-CPU grant, start a container that wants every CPU, by `docker run`, by Compose and by an image
build, with and without the administrator's step. Measure each.

**Acceptance Scenarios**:

1. **Given** no administrator step, **When** granted work uses `docker run`, **Then** each container is marked with the grant and
   held to no more than the grant's CPUs. Several containers can together use more, and Settings says so.
2. **Given** the administrator step was done, **Then** all containers under grants also share one ceiling, separate from the
   budget for work outside containers.
3. **Given** a way of starting containers that this host's setup does not cover, **Then** Settings and the docs say so.
4. **Given** a grant ends, **Then** containers it started and left running are listed with it. They are not stopped, because a
   person may be using them.

---

### User Story 7 - Auto-Dispatch knows about load (Priority: P3)

Auto-Dispatch goes on starting Todos by model allowance. It can now also see how busy each host is and how long its queue
has been, and the operator can tell it to hold off while a queue stays long.

**Why this priority**: useful, but grants already keep the machine healthy without it.

**Independent Test**: with the rule on and a queue held long, a walk starts nothing for that host and says why. With it off, the
walk behaves as it does today.

**Acceptance Scenarios**:

1. **Given** work grants are on, **Then** each walk is given every host's load and queue, and its reasons may cite them.
2. **Given** the hold rule is on and the host's queue has been over its limit for the set time, **Then** the gateway refuses the
   start, whatever the walk decided, and logs the reason.
3. **Given** the rule is off, as it is by default, **Then** load never blocks a start.

### Edge Cases

- **A request larger than the budget** is reduced to the budget and says so. It does not wait for ever.
- **A small request behind a large one**: see FR-008; neither can be starved.
- **A grant that never ends** (a server, a watch mode) is stopped at the time limit, recorded as timed out.
- **The host loses power**: after a restart the queue is empty and interrupted grants are recorded as lost.
- **Two gateways, or a person, on one host** share one queue, because the queue belongs to the host.
- **A compound command** (`cd web && pnpm test | tail`) is wrapped whole, with its meaning unchanged. If that cannot be done
  safely it is left alone, and the allowance applies.
- **A repository with its own CPU pool** (this one has one for its tests) must not queue twice under a grant.
- **The limit did not take**: the operating system can accept a limit and ignore it, so limits are read back. If one did not
  take, the host is shown as not working.
- **A scoped department** gets the instruction, the skill and the grants like any other.

## Requirements *(mandatory)*

### Functional Requirements

**Asking and waiting**

- **FR-001**: Agents and people MUST be able to run any command under a grant with one command-line command, which waits if
  needed and returns the work's output and exit code unchanged.
- **FR-002**: A request MAY state how many CPUs it wants. Without that it gets the size set for that kind
  of command, or the host's default.
- **FR-003**: Agent sessions MUST NOT be delayed, queued or limited in number by this feature.
- **FR-004**: A grant MUST be tied to its running work. When the work is gone, by any cause, the grant is gone.
- **FR-005**: Granting MUST keep working while the gateway is stopped or cannot be reached.
- **FR-006**: A waiting request MUST say its place, why it waits, and MUST stop after a set time with an exit code that means
  "still waiting" and nothing else.
- **FR-007**: The granted work MUST be told its CPU count, in one documented variable and in the variables common tools read.
- **FR-008**: Requests MUST start in the order they were made, except that a session already running a grant waits behind
  sessions that have none. A request that has waited ten minutes is next regardless. Nothing overtakes the next request, which
  may start with fewer CPUs than it asked for, down to half, and is told how many it got.
- **FR-009**: Every grant MUST have a time limit, with a default the operator can change.

**Getting agents to ask**

- **FR-010**: While the feature is on, every session on a host with a backend MUST get one short instruction line and have the
  work-grant skill. While it is off, neither may appear.
- **FR-011**: With automatic wrapping on, recognised heavy commands MUST be run under a grant on every engine that lets
  Hundredfold see a command before it runs. Docs and Settings MUST list which engines do.
- **FR-012**: The list of heavy commands MUST come with sensible defaults, and the operator can add to it and remove from it.
- **FR-013**: On an enforced host each agent session MUST be held to the session allowance outside grants, if that is on.

**Backends**

- **FR-014**: Each host MUST have its own backend: off, enforced or command. One install can mix them.
- **FR-015**: The enforced backend MUST hold each grant to its CPUs, and all grants together to the budget, without
  administrator rights for work that does not use containers.
- **FR-016**: The enforced backend MUST confirm that limits took effect before a host is shown as enforced, and check again
  when the gateway starts.
- **FR-017**: The command backend MUST pass work to the configured command and never need administrator rights.
- **FR-018**: A backend that cannot do its job MUST fail with a reason. Work MUST NOT run unlimited while shown as limited.
- **FR-019**: Containers MUST be covered as User Story 6 says, at two levels: without and with an administrator's step.

**Settings and record**

- **FR-020**: The feature MUST be off by default. Settings and `config.yaml` MUST both control it, with the same checks.
- **FR-021**: Every grant MUST be recorded: command, host, session, employee, Todo, CPUs, backend, times asked, started and
  ended, how it ended, and CPU time used where it can be measured. Values that look like secrets MUST be removed from
  the command.
- **FR-022**: CPU load per host MUST be sampled about every 30 seconds while the feature is on, and kept for 30 days. A
  sleeping host MUST NOT be woken for it.
- **FR-023**: The operator MUST be able to see load, grants and queue on one page, and cancel a grant there or from the command
  line. The design is chosen at the gate (`concepts/`).
- **FR-024**: A grant's session is a claim made by the caller. It MUST NOT be used to permit anything.

**Auto-Dispatch**

- **FR-025**: Each walk MUST be given host load and queue while the feature is on. A hold on starts by queue length MUST be
  a rule the gateway enforces, off by default.

### Key Entities

- **Host policy**: one host's backend, budget (or, for the command backend, how many run at once), default grant size, session allowance, time limits, external command.
- **Grant**: one request and its life: queued, running, then finished, failed, cancelled, timed out, gave up or lost.
- **Load sample**: one host at one time: CPU used by grants, by sessions and by the rest, and how much work was waiting for CPU.

## Success Criteria *(mandatory)*

- **SC-001**: With six full-machine commands started together on an enforced host, total grant CPU stays within 5% of the
  budget, and each grant within 5% of its own size.
- **SC-002**: During that test a small command outside the grants takes no more than 1.5 times as long as on the idle machine.
- **SC-003**: Over 50 grants ended in mixed ways (finished, failed, killed, agent stopped, gateway restarted), none stays
  held and none is missing from the record.
- **SC-004**: Asked only to "run the tests", sessions on engines with automatic wrapping use a grant in at least 19 of 20 runs.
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

- The enforced backend needs Linux with systemd and cgroup v2. Hosts without them use the command backend or stay off.
- Agents on one host run as one operating-system user, as they do today.
- The external command takes the work as arguments, waits for it, and returns its output and exit code (gate question 6).

## Questions for the gate

1. **How firmly should agents be steered on the build machine?** Recommended: the session allowance plus automatic wrapping.
   Others: wrapping only; instructions only.
2. **What should the starting numbers be on a 64-CPU host?** Recommended: 48 for grants, 16 in reserve, 8 for each grant, 4 for
   each session without a grant.
3. **May an administrator step be used for Docker on the build machine?** Recommended: yes, the shared ceiling for containers
   under grants, but not Docker's machine-wide default.
4. **Which page design?** See `concepts/`.
5. **How should this relate to Auto-Dispatch?** Recommended: Auto-Dispatch still goes by model allowance, sees the load, and
   has an optional hold that is off.
6. **What does the existing external command look like, and when should its backend be built?** Recommended: build the enforced
   backend first and test the command backend against a stand-in script, then fit it to the real command.
