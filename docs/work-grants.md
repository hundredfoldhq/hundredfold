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

Sessions that started while work grants were off are not limited until they next start. The machine's card says how many.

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

- take the work as its last arguments, run it and wait for it to end (a shell line arrives as `bash -c '<line>'`, or as `sh -c` on Windows and where there is no bash);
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

The list applies to agents, for wrapped commands and for grants they ask for themselves. A grant you type in your own terminal
uses the machine's defaults, unless you give `--cpus` or `--time`.

## What agents and people see

Every agent on a machine with grants gets one line telling it to use them, and the `work-grants` [skill](skills.md). You can
use a grant yourself in any terminal on that machine:

```bash
hundredfold grant run -- make test
hundredfold grant run --cpus 4 --time 90m -- make test
hundredfold grant run --shell 'cd web && make test'
```

A `--shell` line runs in your own shell if that is bash or zsh, otherwise in bash, or `sh` where there is no bash. On a command
machine it is always bash or `sh`, so a line written for zsh may behave differently there.

A grant does not have your shell's functions and aliases. For a function, load it from a file that holds only functions, not
`~/.bashrc`. For an alias, type the command it stands for.

```bash
hundredfold grant run --shell 'source ./functions.sh; my_tests'
```

Without such a file, run `bash -ic '<line>'` with no grant: it does not queue. **Never put `bash -ic` inside a grant**: after a
cancel it goes on with the next step.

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

The step puts all containers under one shared ceiling. `docker build` is covered too, because Docker's own service goes under
the same ceiling, with a higher weight so that `docker` keeps answering. Before you choose it:

- it needs an administrator, and Hundredfold never runs it;
- it applies to **every** container on the machine, including ones unrelated to Hundredfold;
- **Docker restarts once, which stops running containers.** Only those with a restart policy come back by themselves, and with
  `on-failure` only if they ended with an error. One with `always` that you had stopped by hand starts again. Look at your
  containers afterwards;
- with Docker's `live-restore` setting, running containers keep running, but outside the ceiling until each is restarted.

It was tested with Docker's own packages on Ubuntu, and needs systemd, cgroup v2 and `python3`. It was not tested with rootless
Docker, Docker Desktop or the snap package.

### Set the ceiling

Change the `2` on the first line to your `containerCpus`: a whole number, lower than the machine's CPU count.
`hundredfold grant check` prints the same commands with the number filled in, and the undo commented out. Run them in a real
terminal, where `sudo` can ask for your password.

```bash
sudo CEILING_CPUS=2 sh -eu <<'CEILING'
slice=hundredfoldcontainers.slice
json=$(realpath -m /etc/docker/daemon.json)
dropin=/etc/systemd/system/docker.service.d/hundredfold-ceiling.conf

# Stop unless this is the kind of install that was tested.
case $CEILING_CPUS in ''|0*|*[!0-9]*) echo "CEILING_CPUS must be a whole number of CPUs"; exit 1;; esac
[ "$CEILING_CPUS" -lt "$(nproc --all)" ] ||
  { echo "CEILING_CPUS must be below the $(nproc --all) CPUs of this machine; nothing was changed"; exit 1; }
docker version >/dev/null 2>&1 ||
  { echo "Docker is not answering; nothing was changed. After a failed run, use the undo commands first."; exit 1; }
[ "$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')" = "systemd 2" ] ||
  { echo "Docker does not use the systemd cgroup driver on cgroup v2; nothing was changed"; exit 1; }
cg=$(systemctl show docker.service -p ControlGroup --value)
case $cg in
  /system.slice/docker.service|/$slice/docker.service) ;;
  *) echo "docker.service runs in '$cg', not where this step expects it; nothing was changed"; exit 1;;
esac
# dockerd must be reading the file this edits, and not be given the parent some other way.
pid=$(systemctl show docker.service -p MainPID --value)
args="$(systemctl show docker.service -p ExecStart --value) $(tr '\0' ' ' < /proc/$pid/cmdline)"
case $args in *--cgroup-parent*) echo "dockerd is started with --cgroup-parent already; nothing was changed"; exit 1;; esac
for f in $(printf '%s\n' "$args" | grep -oE -e '--config-file[= ]+[^ ;]+' | sed -E 's/^--config-file[= ]+//'); do
  [ "$(realpath -m "$f")" = "$json" ] ||
    { echo "dockerd reads its settings from $f, not $json; nothing was changed"; exit 1; }
done
# The result is confirmed with a small container, so have its image before changing anything.
docker image inspect alpine >/dev/null 2>&1 || docker pull -q alpine >/dev/null ||
  { echo "cannot get the alpine image used to confirm the result; nothing was changed"; exit 1; }

# Write the new daemon.json beside the old one, keeping every other key, and have Docker check it.
mkdir -p "$(dirname "$json")"
python3 -I - "$json" "$slice" <<'PY'
import json, os, shutil, sys
path, name = sys.argv[1], sys.argv[2]
exists = os.path.exists(path)
text = open(path).read() if exists else ""
conf = json.loads(text) if text.strip() else {}
have = conf.get("cgroup-parent")
if have not in (None, name):
    sys.exit(f"daemon.json already has cgroup-parent {have!r}; nothing was changed")
if exists and have is None:
    shutil.copy2(path, path + ".before-ceiling")
conf["cgroup-parent"] = name
with open(path + ".new", "w") as f:
    json.dump(conf, f, indent=2)
    f.write("\n")
os.chmod(path + ".new", os.stat(path).st_mode & 0o777 if exists else 0o644)
PY
dockerd --validate --config-file "$json.new"

cat > /etc/systemd/system/$slice <<UNIT
[Unit]
Description=CPU ceiling for Docker containers

[Slice]
CPUQuota=${CEILING_CPUS}00%

[Install]
WantedBy=slices.target
UNIT
mkdir -p "$(dirname $dropin)"
cat > $dropin <<UNIT
[Service]
Slice=$slice
CPUWeight=1000
UNIT
systemctl daemon-reload
systemctl enable --now $slice
mv "$json.new" "$json"
# Docker refuses a fourth start within a minute unless its count is cleared.
systemctl reset-failed docker.service docker.socket 2>/dev/null || true
systemctl restart docker || { echo "Docker did not restart. Run the undo commands."; exit 1; }

# Say "done" only once it has been read back: the limit, where dockerd runs, and where a new container lands.
max=$(cat /sys/fs/cgroup/$slice/cpu.max 2>/dev/null || true)
cg=$(systemctl show docker.service -p ControlGroup --value)
seen=$(docker run --rm --cgroupns=host alpine cat /proc/self/cgroup </dev/null || true)
case "$max|$cg|$seen" in
  "${CEILING_CPUS}00000 100000|/$slice/docker.service|0::/$slice/docker-"*) ;;
  *) echo "NOT CONFIRMED: limit '$max', dockerd in '$cg', a new container in '$seen'. Run the undo commands."; exit 1;;
esac
echo "done: new containers now share $CEILING_CPUS CPUs"
outside=$(find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "/sys/fs/cgroup/$slice/*" | wc -l)
[ "$outside" = 0 ] ||
  echo "NOT held: $outside running container(s) outside the ceiling. Restart each; one naming its own parent stays outside."
CEILING
```

It may download the small `alpine` image, and runs one short container to confirm the result. **`done` means it was
confirmed.** If it says `NOT CONFIRMED`, or that Docker did not restart, run the undo commands. Your old Docker settings are
kept as `daemon.json.before-ceiling`.

Changing `containerCpus` later does not move the ceiling. `grant check` says when the two differ.

### Look at it

These lines only read. Compare what they print with the comments.

```bash
S=/sys/fs/cgroup/hundredfoldcontainers.slice
cat $S/cpu.max                                    # the ceiling: N00000 100000. "max" or no file: none
grep cgroup-parent /etc/docker/daemon.json        # "cgroup-parent": "hundredfoldcontainers.slice"
systemctl show docker.service -p ControlGroup     # /hundredfoldcontainers.slice/docker.service
find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "$S/*"    # containers outside the ceiling: nothing
grep usage_usec $S/cpu.stat                       # CPU time used by everything under the ceiling
```

### Undo it

Docker restarts once more.

```bash
sudo sh -eu <<'CEILING'
slice=hundredfoldcontainers.slice
json=$(realpath -m /etc/docker/daemon.json)
dropin=/etc/systemd/system/docker.service.d/hundredfold-ceiling.conf
owed=/run/hundredfold-ceiling.restart-owed

# Docker is owed a restart if any part of the step is still here. The marker remembers that if this run is cut short.
cg=$(systemctl show docker.service -p ControlGroup --value)
if [ -e $dropin ] || [ -e /etc/systemd/system/$slice ] || grep -qs "\"$slice\"" "$json" || [ "$cg" = "/$slice/docker.service" ]; then
  touch $owed
fi

python3 -I - "$json" "$slice" <<'PY'
import json, os, shutil, sys
path, name = sys.argv[1], sys.argv[2]
if os.path.exists(path):
    conf = json.loads(open(path).read().strip() or "{}")
    if conf.get("cgroup-parent") == name:
        del conf["cgroup-parent"]
        if conf or os.path.exists(path + ".before-ceiling"):
            with open(path + ".new", "w") as f:
                json.dump(conf, f, indent=2)
                f.write("\n")
            shutil.copymode(path, path + ".new")
            os.replace(path + ".new", path)
        else:
            os.remove(path)
PY
rm -f $dropin
rmdir /etc/systemd/system/docker.service.d 2>/dev/null || true
systemctl disable $slice 2>/dev/null || true
rm -f /etc/systemd/system/slices.target.wants/$slice /etc/systemd/system/$slice
systemctl daemon-reload
if [ -e $owed ]; then
  # Docker refuses a fourth start within a minute unless its count is cleared.
  systemctl reset-failed docker.service docker.socket 2>/dev/null || true
  systemctl restart docker ||
    { echo "Docker did not restart (see journalctl -u docker). Fix that, then run the undo commands again."; exit 1; }
  rm $owed
fi

# Removing the file already lifted the ceiling. Stop the slice only if no container is left in it
# (with live-restore some are, until they are next restarted).
if grep -qs '^populated 0' /sys/fs/cgroup/$slice/cgroup.events; then systemctl stop $slice; fi
echo "done: the ceiling is gone"
CEILING
```

### What it does not hold

- A container or build that names its own parent group.
- A container that uses realtime scheduling, which needs `--cap-add SYS_NICE` or `--privileged`.
- Pulling and unpacking images.
- Containers that Docker did not start, such as Podman's.
- With `live-restore`, containers that were already running, until each is restarted.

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

**Only Claude and OpenCode wrap heavy commands by themselves.** On other engines the agent is only asked. On these two, a heavy
command is still left as typed, and does not queue:

- **When you have permission rules of your own.** The engine could not see a command inside a grant, so your rules win: one
  such rule turns wrapping off for the whole session. On Claude that is any deny or ask rule, file rules such as "never read
  `.env`" included, except rules only for MCP tools, web search, skills or subagents. On OpenCode it is a deny or ask rule for
  the shell, for files outside the project or for every tool. These rules are common: **if nothing queues, look here first**.
- In a Claude session that is not in bypass-permissions mode, for a message typed into Claude's
  [CLI view](cli-terminal.md), and in every Claude session while `engines.claude.autoApproveSafetyPrompts` is `false`.
- On Windows.
- In a Claude session with [Claude's sandbox](https://code.claude.com/docs/en/sandboxing) on. It goes by the command's name to
  tell what to leave out, and a grant would hide that name.
- When the line holds a server or a watch, such as `make dev`, `tsc --watch` or `pnpm build && pnpm start`. These do not
  end, so agents are told to start a server in a call of its own. A heavy-command rule of yours that names one, such as
  `make dev`, still wraps it.
- When Hundredfold is no longer where the session was told it is, as after an upgrade that moved it.
- When the line has an unquoted `**`, ends in `&`, or is too complex to read safely.
- When the line changes directory, unless it starts with `cd <dir> &&` and has only `&&` and `|` after that. So
  `cd web && make test` is wrapped, and `cd web; make test` is not.

An agent can still ask for a grant itself. On the enforced kind, heavy work run without one is held to the session's small
share: slow for that agent, but it does not take the granted CPUs.

**Wrapping goes by the machine's last answer.** After Hundredfold restarts, nothing is wrapped on a machine until it has
answered once. A later check-in that fails or is late changes nothing, so a busy machine keeps its queue even while the
Work page shows it as unreachable.

**On opencode 1.x, a wrapped command skips one question.** For a message you type into its CLI view, opencode does not ask
about files outside the project that a wrapped command uses. A deny or ask rule of your own for those files still keeps the
command as typed.

**On a command machine only your command is signalled.** It must stop whatever it started elsewhere. Hundredfold sends an
interrupt, then after 30 seconds a terminate, then after 5 more a kill. If the interrupt was not enough, the grant says
`ended here, remote state unknown`.

**A grant typed by hand on a machine with no agent session** shows on the Work page only once a session next runs there.

**macOS and Windows** cannot enforce anything; use the command kind.

- On both, stopping a session does not end what it left running.
- On Windows, heavy commands are not wrapped; an agent can still ask for a grant itself.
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
- **`unknown command 'grant'` in an agent:** that machine has an older Hundredfold. Upgrade it there.

More settings: [Configuration](configuration.md#work-grants). Commands: [Command line](cli.md).
