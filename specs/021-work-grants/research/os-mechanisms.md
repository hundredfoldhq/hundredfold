# Work grants research B: OS and container mechanisms for CPU limits

Scope: what Linux (cgroup v2, systemd), Docker, macOS and Windows offer to limit or de-prioritise a command's CPU,
and what an ordinary user can do without root. Research and probes only. Idea and rules: `README.md` in this directory.

**Probe host** (a shared 64-core build machine, busy with other sessions throughout): Linux 6.14, cgroup v2, systemd 257,
Docker 29.2 with the `systemd` cgroup driver, user lingering enabled, no `sudo` used. Burners were `while :; do :; done`
loops, at most 8 cores and 20 s each, units named `wg-probe-*`. Numbers are from one run each on a loaded host:
read them as proof of mechanism, not benchmarks. `<uid>` stands for the probing user's numeric id.

## Summary of the answers

1. A user can set `CPUWeight`, `CPUQuota`, `CPUWeight=idle`, memory and pids limits with no root. cpuset and io are
   accepted but silently do nothing. **Weights only compete between siblings**, so a low-weight grant under the user
   manager does **not** yield to ssh session scopes (probed). A named user slice gives all grants one quota ceiling (probed).
2. Scopes vanish when their last process exits; leftover children keep the scope alive; `systemctl --user stop` kills
   them all; state is recoverable by name after a gateway restart. `RuntimeMaxSec` is the safety net.
3. `docker run` inside a scope is not inherited. `--cgroup-parent=<name>.slice` works for a docker-group user without
   root, but puts the container in the **system** manager, outside the user manager, and leaves an empty slice behind
   that only root can remove. Limits on that slice need root once. `--cpus`/`--cpu-shares` need nothing and work.
4. PSI `cpu.some` is the better "is the host busy" signal; load average misleads on many-core hosts (probed).
5. `nice`/`chrt --idle` work without root but only against processes in the same scheduling group. macOS and Windows
   have partial, non-admin mechanisms (below).

## 1. cgroup v2 and systemd without root

**Answer.** On this host the user manager has `cpu`, `memory` and `pids` delegated and nothing else. Everything a grant
needs for CPU works as an ordinary user through `systemd-run --user`. cpuset and io do not work without a root step.

### What a user can set

The kernel gives the owner of a delegated subtree write access to its own children's files, not to the parent's
([cgroup-v2, delegation](https://docs.kernel.org/admin-guide/cgroup-v2.html#model-of-delegation)). systemd enables a
controller when a unit sets a property that uses it ([systemd.resource-control](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html)).
Probe: set each property on a throwaway scope as an ordinary user and read the files back.

```
$ cat /sys/fs/cgroup/user.slice/user-<uid>.slice/user@<uid>.service/cgroup.controllers
cpu memory pids
$ systemctl cat user@.service | grep Delegate
Delegate=pids memory cpu
$ for p in CPUWeight=50 CPUQuota=200% CPUWeight=idle MemoryMax=200M MemoryHigh=150M TasksMax=64 IOWeight=50 AllowedCPUs=60-61; do
>   systemd-run --user --scope --quiet --unit=wg-probe-prop -p "$p" true && echo "$p -> accepted"; done
(all eight: accepted, exit 0)
$ systemd-run --user --scope --quiet --unit=wg-probe-multi -p CPUWeight=50 -p CPUQuota=200% -p MemoryMax=300M -p TasksMax=64 -p IOWeight=50 \
>   bash -c 'for f in cpu.weight cpu.max memory.max pids.max io.weight cgroup.controllers; do echo "$f: $(cat $d/$f 2>&1)"; done'
cpu.weight: 50
cpu.max: 200000 100000
memory.max: 314572800
pids.max: 64
io.weight: cat: .../io.weight: No such file or directory
cgroup.controllers: cpu memory pids
$ systemd-run --user --scope --unit=wg-probe-cs -p AllowedCPUs=60-61 bash -c 'ls $d | grep -c cpuset; taskset -pc $$'
0
pid ...'s current affinity list: 0-63
```

So `IOWeight=` and `AllowedCPUs=` are **accepted without error and have no effect**: the controller is not in the
user manager's `cgroup.controllers`. A grant backend must read the file back, not trust the exit code.
Mark: the systemd manual does not say which controllers a user manager gets; this is observation. The default has
moved over time: an older write-up says a non-root user gets only `memory` and `pids` by default
([rootlesscontaine.rs](https://rootlesscontaine.rs/getting-started/common/cgroup2/)); this host's `user@.service` already
carries `Delegate=pids memory cpu`.

**One-off root step to add the rest** (same page, not run here): a drop-in `/etc/systemd/system/user@.service.d/delegate.conf`
with `[Service] Delegate=cpu cpuset io memory pids`, then `daemon-reload` and a re-login or reboot. cpuset needs
systemd 244 or later. **Unverified on this host**, since it needs root.

### Weights compete between siblings only: the key finding

`cpu.weight` is "relative to siblings" ([cgroup-v2, cpu.weight](https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files),
default 100, range 1 to 10000). Where grants sit in the tree decides what they compete with:

```
user-<uid>.slice                 (weight 100)
├── session-N.scope  (one per ssh login; weight 100 each)   <- engine processes started over ssh
├── session-M.scope
└── user@<uid>.service           (weight 100; root-owned file, not writable by the user)
    └── app.slice
        └── wg-probe-*.scope      <- grants created by systemd-run --user
```

Probe 1: two scopes, weights 100 and 20, same two cores (`taskset -c 60,61`), two burners each, 10 s window.

```
$ systemd-run --user --scope --unit=wg-probe-hi -p CPUWeight=100 taskset -c 60,61 ./burn2.sh 15 &
$ systemd-run --user --scope --unit=wg-probe-lo -p CPUWeight=20  taskset -c 60,61 ./burn2.sh 15 &
10s window: hi=16065ms lo=3982ms (2 cores = 20000ms max total)      # 80% / 20%, ideal 83% / 17%
```

Probe 2: a grant scope at weight 20 against a plain process in an ssh session scope, same two cores.

```
grant(w20)=11971ms  session-scope(w100)=8454ms
same with grant weight 100:  grant(w100)=11635ms  session-scope(w100)=8694ms
CPUWeight=idle grant vs session scope:  idle grant=9732ms  ssh-scope=10689ms
```

**The grant did not yield.** Weight 20 versus 100 made no difference, and `idle` did not either, because inside
`user@<uid>.service` the grant's only competitors are other things in that service. At the level where it meets the ssh
scopes, it is represented by `user@<uid>.service` at weight 100, exactly one ssh scope's worth. (Non-root cannot change
that weight: `stat -c '%U' .../user@<uid>.service/cpu.weight` is `root`.) Consequence: with the engine started over ssh,
a user-manager grant cannot be made to yield to sessions without root. The only unprivileged guarantee is a **quota**,
which does hold:

```
$ systemd-run --user --scope --unit=wg-probe-cap -p CPUQuota=200% bash -c '4 burners; sample cpu.stat over 5s'
4 burners, 5s window: 10023ms (200% => ~10000ms); nr_throttled 70 throttled_usec 14008813
```

Likely root-side fixes, **unverified** (need root): set `CPUWeight=` on `user@<uid>.service` (every user-manager
unit then yields to sessions, so the gateway itself should not live there), or start the engine processes inside
the user manager too, so grants and engines are siblings under `app.slice`.

### A ceiling for all grants

Slice names nest on dashes ([systemd.slice](https://www.freedesktop.org/software/systemd/man/latest/systemd.slice.html)):
`--slice=wg-probe-grants.slice` creates `wg.slice/wg-probe.slice/wg-probe-grants.slice`, not a flat slice. The ceiling
is set on the slice with `set-property`, which an ordinary user may do for user-manager units. `--slice` plus
`-p CPUQuota=` on the *scope* limits only that scope (probed: the slice showed `CPUQuotaPerSecUSec=infinity`).

```
$ systemd-run --user --scope --unit=wg-probe-q1 --slice=wg-probe-grants.slice taskset -c 60,61 ./burn2.sh 15 &   (and q2 likewise)
$ systemctl --user set-property wg-probe-grants.slice CPUQuota=100%
$ cat .../wg.slice/wg-probe.slice/wg-probe-grants.slice/cpu.max
100000 100000
slice usage over 8s=8046ms (cap 100% => ~8000ms; unlimited would be ~16000)
```

Pick a **dash-free** slice name for the real thing (for example `hundredfoldgrants.slice`) to avoid creating a chain of
parent slices. This ceiling also only competes inside `user@<uid>.service`; see above for the ssh-sibling limit.

### Linger

User units survive logout only with linger on (`loginctl show-user <uid> -p Linger` printed `Linger=yes` here).
Without it the user manager stops with the last session and takes the scopes with it. Linger is enabled with
`loginctl enable-linger`, which an ordinary user may run for themself on most distributions (unverified here; the
`user@.service` page does not document it: [user@.service](https://www.freedesktop.org/software/systemd/man/latest/user@.service.html)).
Without a user manager at all (no systemd, containers, macOS) none of this exists; see section 5.

## 2. Lifecycle

**Answer.** A scope is a plain wrapper around process groups: it is removed when the last process leaves it, and
`systemctl --user stop` ends the whole tree. Nothing supervises the command after `systemd-run --scope` replaces
itself with it, so a dead gateway leaves running grants running. Use `RuntimeMaxSec=` and `cgroup.kill`.

Probes (all with `systemd-run --user --scope`):

```
normal exit (`true`)              -> is-active: inactive          (scope gone at once)
SIGKILL the command               -> is-active: inactive
child left behind (setsid sleep)  -> parent exits, is-active: active, cgroup.procs lists the child
  ... systemctl --user stop wg-probe-orphan.scope  -> inactive, child gone
-p RuntimeMaxSec=3 sleep 30       -> "Terminated", exit=143; scope left "failed" until `systemctl --user reset-failed`
launching shell killed (setsid bash -c 'systemd-run --user --scope ... sleep 25 &' ; kill -KILL the launcher)
                                  -> scope still active, sleep still running
--collect --unit=wg-probe-svc -p RuntimeMaxSec=20 sleep 25 (transient service, not scope) -> parent is systemd
```

- With `--scope` the caller *is* the supervisor only until `exec`; afterwards the command's parent is whoever
  started `systemd-run`. If that process (the gateway) dies, the scope and its children keep running.
  Transient **services** (`systemd-run --user --collect`) are owned by the manager and are the better fit when a
  grant must end even if the gateway is gone.
- A killed command leaves no scope; a `RuntimeMaxSec` kill leaves a `failed` unit that must be reset.
- `cgroup.kill` (write `1`) SIGKILLs the whole subtree, including stragglers
  ([cgroup-v2](https://docs.kernel.org/admin-guide/cgroup-v2.html#core-interface-files)).
- **After a restart**, find grants by name, not by pid: `systemctl --user list-units --all 'wg-*'`. Usage:
  `systemctl --user show <unit> -p CPUUsageNSec` or the `usage_usec` and `nr_throttled` lines of the unit's
  `cpu.stat`; contention: its `cpu.pressure`. Observed file for a fresh scope: `some avg10=0.00 ... total=7` and a
  `full` line. Scope names embedding the grant id make the mapping trivial.
- Per-grant accounting needs `CPUAccounting`; here `DefaultCPUAccounting=yes`, and the CPU controller is on
  whenever a limit is set.

## 3. Docker and Podman

**Answer.** Docker's daemon runs as root and creates the container cgroup itself. A client scope has no say.
What works for the Docker CLI, tested as a docker-group user with no root:

| Mechanism | Result (probed) | Needs root? |
|---|---|---|
| `docker run` inside a scope | container lands in `system.slice/docker-<id>.scope`; **not inherited** | no |
| `--cpus=1.5` | `cpu.max` = `150000 100000` | no |
| `--cpu-shares=64` | `cpu.weight` = 12 (shares 1024 map to weight 100) | no |
| `--cgroup-parent=wg-probe-sys.slice` | works; container under `/wg.slice/wg-probe.slice/wg-probe-sys.slice/` at the cgroup root | no, but see below |
| `--cgroup-parent=<user manager slice path>` | rejected: `invalid slice name: user.slice/user-<uid>...` | n/a |
| Compose `cpus:`, `cgroup_parent:`, `labels:` | all applied | no |
| `docker build` (BuildKit) | `RUN` steps ran under `system.slice/system.slice:docker:<id>`, not under my scope | no |

```
$ systemd-run --user --scope --unit=wg-probe-dk -p CPUWeight=20 docker run -d --name wg-probe-a alpine sleep 20
$ find /sys/fs/cgroup -maxdepth 4 -name "docker-$id.scope"
/sys/fs/cgroup/system.slice/docker-7aa8....scope
$ docker run -d --name wg-probe-b --cgroup-parent=wg-probe-sys.slice alpine sleep 20
$ find /sys/fs/cgroup -maxdepth 4 -name "docker-$id.scope"
/sys/fs/cgroup/wg.slice/wg-probe.slice/wg-probe-sys.slice/docker-cc77....scope
$ docker run --cgroup-parent=user.slice/user-<uid>.slice/user@<uid>.service/app.slice alpine sleep 20
docker: Error response from daemon: ... runc create failed: invalid slice name: user.slice/user-<uid>.slice/user@...
$ docker run -d --cpus=1.5 --cpu-shares=64 --label wg.grant=g-probe-1 --cgroup-parent=wg-probe-sys.slice alpine sleep 15
cpu.max: 150000 100000  cpu.weight: 12
$ docker ps --filter label=wg.grant=g-probe-1 --format '{{.Names}} {{.Label "wg.grant"}}'
wg-probe-e g-probe-1
$ systemctl set-property wg-probe-sys.slice CPUWeight=10
Failed to set unit properties on wg-probe-sys.slice: Interactive authentication required.
```

What this shows, with sources:

- With the systemd driver the value must be a slice name and dashes encode the path
  ([dockerd, `--cgroup-parent`](https://docs.docker.com/reference/cli/dockerd/); default is `system.slice`). The slice
  is created in the **system** manager, so a docker-group user can create slices at will (docker-group access is
  root-equivalent). Those slices are **not** the user-manager slices of section 1, and they compete at the cgroup
  root against `system.slice` and `user.slice`.
- **Leftover:** the four slice units created by my two `--cgroup-parent` probes (`wg.slice`, `wg-probe.slice`,
  `wg-probe-sys.slice`, `wg-probe-grants.slice`) stay loaded and active after their containers are removed and cannot
  be stopped without root (`Failed to stop wg-probe-sys.slice: Interactive authentication required.`). They are empty.
  A design must therefore use **one** pre-agreed slice name, never a name per grant, or empty slices accumulate until reboot.
- **Limits on that slice need root once**: a unit file or drop-in `wg-grants.slice` with `CPUWeight=`/`CPUQuota=`
  written by root gives every Docker grant one shared ceiling, and `--cgroup-parent=wg-grants.slice` can then be
  applied by an ordinary docker-group user. The same name, `--cgroup-parent`, is available as a daemon-wide default
  (`daemon.json` key `cgroup-parent`), which affects every container and is a host change: not probed.
- `--cpus` and `--cpu-shares` are per container and need nothing, but each container is limited alone: ten test
  containers each at `--cpus=1` still use ten CPUs. They do not add up to a grant.
  ([resource constraints](https://docs.docker.com/engine/containers/resource_constraints/): `--cpus=1.5` equals period
  100000 and quota 150000; `--cpu-shares` is relative, default 1024, only applies when CPU is contended.)
- **Finding a grant's containers**: label them (`--label wg.grant=<id>`, filterable with `docker ps --filter label=`,
  probed) or find the cgroup path under the shared slice. Neither can be forced on a container the test run
  starts by itself. Tools that call the Docker API directly (testcontainers) choose their own `HostConfig`; whether
  they accept a default cgroup parent is **unverified**. Setting the daemon default cgroup parent or an environment-level
  wrapper is the only way that reaches them unmodified.
- **Compose** accepts `cpus` and `cgroup_parent` per service (probed). The Compose reference pages I fetched did not
  list the attributes, so no primary link beyond the probe: **unverified in docs**.
- **BuildKit**: the legacy `--cpu-quota` flag printed no warning and the build steps ran in the build daemon's cgroup,
  outside my scope. The documented way is per-step limits through `--resource` and `--cgroup-parent` on `buildx build`
  ([buildx build](https://docs.docker.com/reference/cli/docker/buildx/build/); it needs a BuildKit daemon with per-step
  resource limits, not probed).
- **Rootless Docker**: tooling is installed here (`dockerd-rootless-setuptool.sh`, `rootlesskit`) but I did not install
  it. cgroup support there needs cgroup v2 and systemd ([troubleshooting](https://docs.docker.com/engine/security/rootless/troubleshoot/):
  `--cpus` is ignored on cgroup v1), and the daemon runs inside the user manager, so its containers would sit under
  `user@<uid>.service` and inherit the same delegated controllers (cpu here). Whether containers then inherit a grant
  scope or must use `--cgroup-parent` is **unverified**.
- **Podman**: not installed on the probe host. Not researched: **unverified**.

## 4. Pressure

**Answer.** Use PSI `cpu some avg10` as the "busy" signal, with load average only as a fallback.

PSI reports the share of time at least one runnable task waited for a CPU, over 10, 60 and 300 second windows
([PSI](https://docs.kernel.org/accounting/psi.html)). System-wide `cpu full` is undefined and reads zero. The same file
exists per cgroup (`cpu.pressure`), including a grant's own scope. Unprivileged users may read it and may create
poll triggers on cgroup files (window a multiple of 2 s).

```
$ zcat /proc/config.gz | grep PSI ; cat /proc/cmdline | grep -o 'psi=[01]'
CONFIG_PSI=y   # CONFIG_PSI_DEFAULT_DISABLED is not set     (no psi= on the command line)
before:          some avg10=1.44 ...  | load 15.76 13.97 8.49
8 burners pinned to 8 idle cores for 10 s:
during (10s):    some avg10=0.53 ...  | load 16.95 14.29 8.65      # no change in pressure
6 burners pinned to 2 cores for 10 s (oversubscribed):
during:          some avg10=6.29 avg60=2.49 ...                     # clear signal
20s after:       some avg10=0.99
```

On a 64-core host a load average of 16 meant "a quarter busy": PSI stayed near 1 to 2% because nothing waited. PSI
rose to 6% as soon as runnable tasks outnumbered the cores they could use. Load average counts runnable plus
uninterruptible tasks and does not know the core count, so a threshold needs `load / nproc`.

- **Thresholds in real systems:** I found no primary source for a CPU "busy" figure: **unverified**. Treat any
  threshold as a setting to tune on the target host; the probe above shows 1 to 2% idle-ish and 6% oversubscribed.
- **Where PSI is unavailable:** `/proc/pressure/cpu` is missing if the kernel lacks `CONFIG_PSI`, or it is compiled
  in but off by default (`CONFIG_PSI_DEFAULT_DISABLED`, enabled with a `psi=1` boot parameter; the kernel page does not
  state this; OpenWrt's build options show the config symbol: **unverified for Raspberry Pi OS**, a web search found nothing
  specific). The check is cheap: read `/proc/pressure/cpu`; if it is absent or `ENOENT`, fall back to
  `loadavg[0] / nproc` (and `loadavg[1]`) and say so on the Work page.
- A grant's own `cpu.pressure` also measures how much a throttled grant is waiting, which is a useful per-grant
  number for the page.

## 5. Weaker mechanisms and other platforms

### Linux without cgroups

| Tool | What it does | Limit |
|---|---|---|
| `nice -n 19` | lowers scheduling weight | only competes **within the same autogroup/cgroup**: [sched(7)](https://man7.org/linux/man-pages/man7/sched.7.html) says nice has no effect relative to processes in other sessions; a cgroup placement other than root overrides autogroup |
| `chrt --idle 0` | SCHED_IDLE; runs only when nothing else wants the CPU | same autogroup limit; unprivileged use worked (probe below); nice value is ignored for it |
| `taskset` | pins CPUs | does not limit share; can only reduce the cores a command gets |
| `ionice -c3` | idle I/O class | needs the BFQ or CFQ-family scheduler to matter; **unverified** which applies here |

```
$ taskset -c 62 nice -n 19 <burner> &   taskset -c 62 <burner> &     # same core, 8 s
plain:  TIME 00:00:07     nice 19:  TIME 00:00:00 (rounded)
$ taskset -c 62 chrt --idle 0 <burner> &   taskset -c 62 <burner> &
plain:  TIME 00:00:07     SCHED_IDLE (IDL):  TIME 00:00:00 (rounded)
$ cat /proc/sys/kernel/sched_autogroup_enabled
1
```

Both yield completely on a shared core when the competitor is in the same session. They do **not** cap a grant's
total share and they do not stop a command from taking all idle cores. Good as a belt under the cgroup braces, and the
only Linux mechanism on a machine with no systemd user manager.

### macOS (half a page)

- `taskpolicy -b <cmd>` sets the Darwin background level (`PRIO_DARWIN_BG`) and I/O throttling for the command and its
  children ([taskpolicy man page](https://www.unix.com/man_page/osx/1/taskpolicy/); the page documents `-b`, `-d`, `-g`).
- Apple's QoS classes (user-interactive, user-initiated, utility, background) are set by the program itself, not from
  outside ([Apple energy guide](https://developer.apple.com/library/archive/documentation/Performance/Conceptual/power_efficiency_guidelines_osx/PrioritizeWorkAtTheTaskLevel.html)).
- Needs no admin rights. It is a priority class, not a quota: no `CPUQuota` equivalent. Not probed (the host is Linux):
  **unverified** beyond the man page.

### Windows (half a page)

- A **Job Object** groups processes, caps CPU through `JOBOBJECT_CPU_RATE_CONTROL_INFORMATION` (hard cap or weight),
  working set and process count, records accounting after processes exit, and kills the whole tree on close with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` ([Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)).
- Jobs nest from Windows 8, and once a process is in a job the association cannot be removed. Creating and assigning
  a job needs no administrator right for processes you own (Microsoft's page does not say otherwise; **unverified**).
- This is the nearest equivalent to a grant scope. Not probed.

## What this means for the design

- **Treat the ceiling as the only guarantee without root.** `CPUQuota` held in probes (10.0 s of 10 s at 200%, 8.0 s at a
  100% slice); a low weight did not make a user-manager grant yield to ssh sessions. Say so in the spec instead of
  promising "yields to sessions".
- **Offer a one-off root setup as an upgrade, not a requirement:** a `user@.service` drop-in to add cpuset and io, and
  a `CPUWeight` on `user@<uid>.service` (unverified) so grants yield to ssh sessions. Check each by reading the file
  back: `AllowedCPUs=` and `IOWeight=` succeeded silently with no effect.
- **Prefer transient services to scopes for grants** (`systemd-run --user --collect --unit=wg-<grantid>`): they
  outlive a crashed gateway as scopes do, but carry `RuntimeMaxSec`, show up in `list-units`, and can be stopped by
  name. Always set `RuntimeMaxSec` on a grant, and `reset-failed` after a timed-out one.
- **Reconcile at gateway start:** list `wg-*` units, match to the grant records, and stop or adopt the rest. The unit
  name carries the grant id, so no pid file is needed.
- **Use one dash-free slice name for all grants** and set its quota once with `set-property`; dashes create nested
  slices, and system-side slices created through Docker cannot be removed without root.
- **Docker grants need one root-created slice** (a unit file with weight/quota). After that an ordinary docker-group
  user can start containers with `--cgroup-parent=<that slice>`. Always add `--label wg.grant=<id>`. `--cpus` alone
  limits one container, not a grant. Containers started by tools that hide their `docker run` flags need the daemon
  default instead, which is a host change and should be offered, not done.
- **The user-slice ceiling and the Docker-slice ceiling are separate budgets** (one under the user manager, one at the
  cgroup root). The spec must either state that or define a single total as the sum of two quotas.
- **Signal "busy" from PSI** (`some avg10` of `/proc/pressure/cpu`), with `loadavg / nproc` as the stated fallback when
  the file is missing. Record which one was used on each host, because they disagree by an order of magnitude on
  many-core machines.
- **Cooperative mode keeps `nice`/`chrt --idle` as a courtesy only**: effective within one session, not across them.
  On macOS use `taskpolicy -b`; on Windows a Job Object is the real answer.
- **Probe hygiene for the next researcher:** `--cgroup-parent` with any name leaves system slices behind; a host
  administrator should remove `wg.slice`, `wg-probe.slice`, `wg-probe-sys.slice` and `wg-probe-grants.slice` once
  (`sudo systemctl stop`) if they are still listed by `systemctl list-units 'wg*'`.

## Cleanup check

```
$ systemctl --user list-units --all 'wg*' --no-legend           (empty)
$ docker ps -a --filter name=wg-probe --format '{{.Names}}'     (empty)
$ docker images | grep wg-probe; docker network ls | grep wg-probe  (empty)
$ systemctl list-units --all 'wg*' --no-legend                  (system manager)
  wg-probe-grants.slice  loaded active active Slice /wg/probe/grants
  wg-probe-sys.slice     loaded active active Slice /wg/probe/sys
  wg-probe.slice         loaded active active Slice /wg/probe
  wg.slice               loaded active active Slice /wg
```

No processes, scopes, services, containers, images or networks remain. The four empty system slices above are the one
thing probing left behind; they could not be removed without root.
