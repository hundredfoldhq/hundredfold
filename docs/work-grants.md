# Work grants

A work grant is permission for one heavy command, such as a test suite or a build, to use some of a machine's CPUs.
Commands take turns: when the CPUs are all taken, the next one waits in a queue and then starts by itself.
It helps when several agents on one machine test and build at the same time and everything slows to a crawl.
Agents are never queued or limited in number, only their heavy work is.
It is **off** until you turn it on.

## Turn it on

There are two kinds, chosen for each machine.

| Kind | In Settings | What it does | Needs |
|---|---|---|---|
| Enforced | **Held by this machine** | The machine holds each grant to its CPUs | Linux with systemd and cgroup v2. No administrator rights on most distributions |
| Command | **Sent elsewhere by a command** | Hands heavy work to a command you already have, such as one that runs it on another machine | That command. No administrator rights |

### Enforced: this machine or a build host

1. Open **Settings > Work** and turn on **Work grants**.
2. On the machine's card, set **How heavy work runs here** to **Held by this machine**.
3. Press **Check this machine**. It lists anything missing and how to fix it.

Or in `config.yaml`:

```yaml
workGrants:
  enabled: true
  hosts:
    local:                  # the machine Hundredfold runs on
      backend: enforced
    me@build-box:           # a remote host your agents run on
      backend: enforced
```

A build host is one your agents already [run on remotely](remote-execution.md), with the same Hundredfold version installed.
Its limits and queue live on that machine. (Setting up a remote build host this way was not run for this page.)

The check also works in a terminal on the machine:

```bash
hundredfold grant check
```

The fix you are most likely to need keeps your user's services running after you log out. It is not run for this page:

```bash
loginctl enable-linger
```

If the check says users are not given the CPU controller, it prints the administrator commands. Run them yourself; Hundredfold
never does.

Until the check passes, heavy commands are **not** wrapped. Everything in it must pass except the containers line. If only
lingering is missing, `grant run` typed by hand still works.

Sessions that were already running are not limited until they next start. The machine's card says how many.

### Command: hand work to your own command

In **Settings > Work**, set the machine to **Sent elsewhere by a command** and type the command. Or:

```yaml
workGrants:
  enabled: true
  hosts:
    local:
      backend: command
      command: ["remote-run", "--"]   # your command: the work is added after it
      atOnce: 2                       # optional: how many run at once
```

`remote-run` stands for your own command; Hundredfold does not provide one. Each word is a list entry. Your command must:

- take the work as its last arguments, run it and wait for it to end (a wrapped command arrives as `bash -c '<line>'`, or `sh -c` without bash and on Windows);
- pass the output and exit code back;
- get your files to wherever the work runs;
- stop that work when it is interrupted.

Without `atOnce`, every request goes straight to your command, which may have a queue of its own.

This kind is **asked, not enforced**: agents are told to use grants, but nothing stops them running heavy work directly.
Hundredfold records when each run starts and ends. It cannot see the CPU of the machine that does the work.

### Turn it off

Turn off **Work grants**, or set one machine to **Off**. Waiting commands then run at once, and limits are lifted within a
minute. Stopping Hundredfold does **not** turn it off: the queue and limits belong to the machine and keep working.

## The numbers

Set them on the machine's card, or beside `backend` in `config.yaml`. Leave one out to use the default.

| Setting | What it is | Default |
|---|---|---|
| `grantCpus` | CPUs all grants share | half |
| `grantSize` | CPUs one grant gets | an eighth, at least 2 |
| `sessionCpus` | CPUs one agent session may use without a grant | a sixteenth, at least 1 |
| `sessionsCpus` | CPUs all sessions together may use without grants | 3/16, at least 1 |
| `containerCpus` | CPUs meant for containers. **This limits nothing by itself**: see [Containers](#containers-the-administrators-step) | 3/16, at least 1 |
| `waitMinutes` | How long a request waits before it gives up | 25 |
| `runMinutes` | **Time limit for a grant** in Settings: when a running command is stopped, unless `--time` or its entry in the heavy list says otherwise | 60 |
| `atOnce` | Command kind only: grants running at once | no limit |

The CPU settings apply to the enforced kind only. `0` means no limit for `sessionCpus`, `sessionsCpus`, `containerCpus` and `atOnce`. Whatever
is not given to grants, sessions and containers is kept free for Hundredfold and for you. If your numbers add up to more than
the machine has, you get a warning, not an error.

| Machine | `grantCpus` | `grantSize` | `sessionCpus` | `sessionsCpus` | `containerCpus` | Kept free |
|---|---|---|---|---|---|---|
| 64 CPUs | 32 (four grants at once) | 8 | 4 | 12 | 12 | 8 |
| 8 CPUs | 4 (two grants at once) | 2 | 1 | 1 | 1 | 2 |

Those are the defaults. On a small machine one CPU for **all** sessions together is tight: anything an agent runs outside a
grant will crawl. You might prefer:

```yaml
workGrants:
  enabled: true
  hosts:
    local:
      backend: enforced
      grantCpus: 4
      grantSize: 4        # one heavy command at a time, but a faster one
      sessionCpus: 2
      sessionsCpus: 2
      containerCpus: 1
```

### Heavy commands

Hundredfold recognises the usual test, build, typecheck and lint commands of JavaScript, Python, Go, Rust, make, CMake,
Gradle and Maven, and `docker build`. You can add your own or take a default away, in **Settings > Work** or in the file:

```yaml
workGrants:
  wrap: true              # rewrite heavy commands to use a grant (on by default)
  heavy:
    add: [{ match: "make release", cpus: 16, runMinutes: 90 }]
    remove: ["pnpm build"]
```

`match` is the words a command starts with. `cpus` and `runMinutes` are optional.

## What agents and people see

Every agent on a machine with grants gets one line telling it to use them, and the `work-grants` [skill](skills.md). You can
use a grant yourself in any terminal on that machine:

```bash
hundredfold grant run -- make test
hundredfold grant run --cpus 4 --time 90m -- make test
hundredfold grant run --shell 'cd web && make test'
```

Output and the exit code are the command's own. Hundredfold's own messages start with `hundredfold grant:`:

```text
hundredfold grant: waiting, 1st in line: 8 of 8 CPUs in use
hundredfold grant: started with 4 CPUs (dce288a85c4e511b)
```

- Requests start in the order they were made. Sessions with nothing running go first, until a request has waited ten
  minutes; then it is next.
- A grant may start with fewer CPUs than it asked for, down to half.
- `--cpus` cannot go above `grantCpus`. `--time` replaces `runMinutes`, and may be longer. `--wait` can only shorten the wait.
- An enforced grant tells the work its CPU count in `HUNDREDFOLD_GRANT_CPUS`, and sets the usual variables
  (`VITEST_MAX_WORKERS`, `CARGO_BUILD_JOBS`, `GOMAXPROCS`, `OMP_NUM_THREADS` and others) unless you have set them.

The **Work** page in the sidebar shows each machine's CPU over the last hour, day or week (not for command machines), what is running, what is waiting and
its place in line, and what ended. Open a grant to see it or cancel it. A gap in a graph means nothing was measured, not zero.
Measuring stops after 15 minutes with no agent or grant on a machine.

## Containers: the administrator's step

Docker starts containers outside every limit above, **even from inside a grant**. This includes databases your tests start and
the work of `docker build`. Without this step, containers can use every CPU, and the check and the Work page say
**containers not limited**.

The step puts all containers under one shared ceiling. Before you choose it:

- it needs an administrator, and Hundredfold never runs it;
- it applies to **every** container on the machine, including ones unrelated to Hundredfold;
- Docker restarts once, which stops running containers;
- a container that names its own parent group is not held by it.

> **Not written yet: the exact commands.**
> <!-- TODO(containers): the administrator's commands, how to check them, how to undo them, and whether image builds are covered. -->
> The commands will be added here once they are proven. Until then, treat containers as unlimited.

## Before you turn it on

**Stopping a session ends everything it started.** On an enforced machine with a session limit, stopping or deleting a
session ends all its processes, including a server the agent left running in the background. So does `/new` in a connected
chat, unless that chat is tied to a Todo. This does not happen with `sessionCpus: 0` or on a command machine. A stop (not a
deletion) also leaves them while a turn you typed into the session's terminal is still open.

**A message that interrupts stops a granted command.** It stops the running reply, and with it a command that is waiting or
running. This happens on every engine that can be interrupted, Claude and OpenCode included. Use **Queue** (the
default in the [chat box](chats.md#send-a-message-while-the-agent-is-working)). A message you send without that choice follows
`sessions.interruptOnNewMessage`, which is on by default. Messages from connected chat apps always queue.

**Nothing outlives its grant.** On an enforced machine, whatever a granted command leaves running is killed when the command
ends, detached processes included. [Containers](#containers-the-administrators-step) are separate: one started with
`docker run -d` stays, but one left attached, as with `docker run … &`, usually stops too. A `make` target that starts a
server in the background will find it gone.

**OpenCode 2.6 and later in server mode keeps its ten-minute limit on a command.** So a wait gives up after four minutes (the
agent asks again and keeps its place), and work that needs more than the time left is cut off.

**Only Claude and OpenCode wrap heavy commands by themselves.** On other engines the agent is only asked. On the enforced kind,
heavy work run without a grant is held to the session's small share: slow for that agent, but it does not take the granted
CPUs. A command is also left as typed when it ends in `&`, changes directory partway through, or is too complex to read safely.

**On a command machine only your command is signalled.** It must stop whatever it started elsewhere. Hundredfold sends an
interrupt, then after 30 seconds a terminate, then after 5 more a kill. If the interrupt was not enough, the grant says
`ended here, remote state unknown`.

**A grant typed by hand on a machine with no agent session** shows on the Work page only once a session next runs there.

**macOS and Windows** cannot enforce anything; use the command kind.

- On both, stopping a session does not end what it left running.
- On Windows, OpenCode does not wrap commands.
- On Windows, a session that crashes is not noticed, so its grant can stay until the command ends or reaches its time limit.

**It guards against forgetting, not against a determined agent**, which can still start work outside its limit. Only CPU is
limited, not memory or disk.

## When something is wrong

```bash
hundredfold grant check     # what this machine can enforce, and how to fix what is missing
hundredfold grant list      # what is running and waiting on this machine
hundredfold grant cancel <id>
```

(`<id>` is the first column of `grant list`.)

| Exit code | Meaning | What to do |
|---|---|---|
| 75 | Still waiting when the wait ran out. **Nothing ran** | Run the same command from the same directory within ten minutes to keep your place |
| 69 | This machine cannot run grants. **Nothing ran** | Read the message, then `grant check` |
| 124 | Stopped at the time limit | Run less, or give a longer `--time` |
| 130 | Cancelled | |

A command can exit with these numbers itself, so read the `hundredfold grant:` message. A command that was wrapped
automatically does not fail with 69: it runs without a grant and says so, and the machine is marked not working until
Hundredfold checks it again, usually within a minute while an agent is using it.

- **A request still listed after it gave up:** it is holding your place, for up to ten minutes. It does not hold up others.
- **"two gateways set different backends on this host":** two Hundredfold instances share the machine. Give them the same kind.
  Where their CPU numbers or `atOnce` differ, the smallest applies. Each keeps its own wait, time limit and command; a
  command typed by hand gets the shortest wait and time limit.
- **`hundredfold: command not found` in an agent:** install Hundredfold where that machine's `PATH` finds it.

More settings: [Configuration](configuration.md#work-grants). Commands: [Command line](cli.md).
