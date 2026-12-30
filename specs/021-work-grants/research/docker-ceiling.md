# A CPU ceiling for Docker containers (T020, FR-019, US6)

**It works, but not as designed.** A slice set as Docker's `cgroup-parent` holds every container but **not the default
builder**: `docker build` `RUN` steps escape it completely. With one more file, a drop-in that moves `docker.service`
into the same slice, they are held too. That is the step below. It was run from start to finish on a fresh machine.

Not held, even so: containers and builds that name their own parent group, containers with a realtime scheduling
class, and the work `containerd` does to pull and unpack images ([the list](#what-is-not-held)).

## How it was tested

A throwaway virtual machine: Ubuntu 25.04, kernel 6.14, systemd 257, cgroup v2, Docker 29.2.1 (systemd cgroup driver,
containerd 2.2.1 image store), Compose 5.0.2, buildx 0.31.1. 4 CPUs, **ceiling 2**.

The machine was **emulated in software** (QEMU TCG, no KVM). The ceiling is kept by the guest's own kernel, so what is
held and what is not carries over; every time and speed here is far slower than real hardware.

CPU time is read from `cpu.stat` inside the guest: the whole machine's, and the ceiling slice's. Each container ran one
busy loop per CPU. Each figure is one 30 second window, so 60 CPU-seconds are allowed under the ceiling and 120 is the
whole machine. Containers were started by an ordinary user in the `docker` group.

The tables of starts and restarts were measured with the step applied by an earlier `do.sh` that wrote the same files;
the final scripts check more, and `undo.sh` can be rerun. The command blocks below, as printed, were then run in order on
a clean machine of the same kind.

## Numbers

| Start | Without the step | With: in the slice | With: whole machine | Allowed |
|---|---|---|---|---|
| `docker run` | 121.5 | 60.5 | 61.7 | 60.4 |
| `docker run` inside a script | 120.6 | 60.4 | 61.4 | 60.4 |
| the script inside a 1-CPU user scope (a grant) | 120.7 | 60.4 | 61.5 | 60.4 |
| Compose, 2 replicas | 120.7 | 60.4 | 61.5 | 60.4 |
| Engine API, create and start | 121.2 | 60.5 | 61.2 | 60.6 |
| `docker build` (default builder) | 119.8 | 60.6 | 62.2 | 60.5 |
| `docker build`, legacy builder | 119.6 | 60.5 | 63.1 | 60.5 |
| `docker buildx build`, `docker-container` builder | 120.7 | 60.6 | 62.6 | 60.5 |
| 4 × `docker run` at once | 120.8 | 60.4 | 61.5 | 60.4 |
| a build, 3 × `docker run` and Compose at once (60 s) | 240.5 | 120.4 | 123.5 | 120.4 |
| `docker run --cgroup-parent=` | 120.7 | **0.1** | **120.2** | 60.5 |
| Compose `cgroup_parent:` | 120.2 | **0.2** | **120.7** | 60.4 |
| `docker build --cgroup-parent=` | 121.1 | **0.5** | **121.0** | 60.7 |
| realtime class (`--cap-add SYS_NICE`, 3 loops) | 91.3 | **92.8** | **95.3** | 60.5 |

A container started from inside a grant is not held to the grant's CPUs, only to the containers' ceiling.

## The step

It applies to **every container on the machine**, agents' or not, and it **restarts Docker once** (see
[below](#restart-and-reboot) for what that stops). Docker's daemon runs under the same ceiling.

It was tested with rootful Docker from Docker's packages, the systemd cgroup driver and cgroup v2.

The three scripts are also files, so that docs, the gateway and an administrator copy one source:
[`do.sh`](docker-ceiling/do.sh), [`check.sh`](docker-ceiling/check.sh), [`undo.sh`](docker-ceiling/undo.sh).

`do.sh` changes nothing and says why when `CEILING_CPUS` is not a whole number below the machine's CPU count, Docker
is not answering, Docker uses another cgroup driver or version, `docker.service` runs somewhere unexpected,
`daemon.json` already names another parent, `dockerd` is started with `--cgroup-parent` or with a `--config-file`
other than `/etc/docker/daemon.json`, or the `alpine` image cannot be had. It says "done" only after reading back the
slice's limit, where `docker.service` runs and where a new container lands; otherwise it says `NOT CONFIRMED` and
exits 1. If Docker does not restart, it says so and exits 1.

Docker's unit refuses a fourth start within a minute and is then left `failed`. `daemon-reload` does not clear that
count, so both scripts run `systemctl reset-failed` before they restart.

### Look first

The last line lists running containers with their restart policy, which decides what comes back.

```bash
sudo docker info --format '{{.CgroupDriver}} {{.CgroupVersion}} {{.SecurityOptions}}'
systemctl show docker.service -p ControlGroup
sudo cat /etc/docker/daemon.json
sudo docker ps -q | sudo xargs -r docker inspect --format '{{.Name}} restart={{.HostConfig.RestartPolicy.Name}} parent={{.HostConfig.CgroupParent}}'
```

### Do

Change `CEILING_CPUS` to the number of CPUs all containers may use together. Everything else is typed as it is. The old
`daemon.json` is kept as `daemon.json.before-ceiling`; its other settings stay. If Docker does not start afterwards,
run [Undo](#undo).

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

### Check

No `sudo` and no `docker` group needed. It prints; read it against the comments.

```bash
S=/sys/fs/cgroup/hundredfoldcontainers.slice
cat $S/cpu.max                                    # the ceiling: N00000 100000. "max" or no file: none
grep cgroup-parent /etc/docker/daemon.json        # "cgroup-parent": "hundredfoldcontainers.slice"
systemctl show docker.service -p ControlGroup     # /hundredfoldcontainers.slice/docker.service
find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "$S/*"    # containers outside the ceiling: nothing
grep usage_usec $S/cpu.stat                       # CPU time used by everything under the ceiling
```

To see it hold, with the machine otherwise quiet and a ceiling below its CPU count (starts two containers from
`alpine`). The figure should be close to the ceiling; near 0 means that container is not under it:

```bash
S=/sys/fs/cgroup/hundredfoldcontainers.slice
sudo docker run --rm --cgroupns=host alpine cat /proc/self/cgroup     # 0::/hundredfoldcontainers.slice/docker-<id>.scope
sudo docker run -d --rm --name ceiling-check alpine sh -c 'for i in $(seq $(nproc)); do timeout 40 sh -c "while :; do :; done" & done; wait'
sleep 10; a=$(awk '/^usage_usec/{print $2}' $S/cpu.stat); sleep 20; b=$(awk '/^usage_usec/{print $2}' $S/cpu.stat)
awk -v u=$((b - a)) 'BEGIN{printf "CPUs used by all containers: %.2f\n", u / 20e6}'     # close to the ceiling; near 0: not held
sudo docker rm -f ceiling-check
```

### Change the number

Docker and the containers keep running. (Here: 1 CPU.) systemd applies it a moment after these return, so read it
back with [Check](#check) after a few seconds, not straight away.

```bash
sudo sed -i 's/^CPUQuota=.*/CPUQuota=100%/' /etc/systemd/system/hundredfoldcontainers.slice
sudo systemctl daemon-reload
```

### Undo

Restarts Docker once more. It can be run again, and after a run that stopped half way: it restarts Docker only if one
is still owed (noted in `/run/hundredfold-ceiling.restart-owed`).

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

## Failures tried

On machines of the same kind, with the real Docker. Some rows were run before the last change to the scripts, which
added the refusals for the CPU count and for Docker not running, the message for a failed restart, and `reset-failed`.

| Case | Result |
|---|---|
| `daemon.json` naming another parent, `CEILING_CPUS=2.5`, `dockerd --cgroup-parent` | refused, nothing changed |
| the `cgroupfs` cgroup driver; `docker.service` already in another slice | refused, nothing changed |
| `dockerd --config-file=` another file, given directly or through a variable | refused, nothing changed |
| no `alpine` image and no way to pull it (registry unreachable) | refused; `daemon.json`, the units and `dockerd`'s start time unchanged |
| the same flag naming `/etc/docker/daemon.json` | accepted |
| `CEILING_CPUS` of 4 or 999 on the 4-CPU machine | refused, nothing changed |
| Docker not running | `do.sh` refused, nothing changed |
| Docker made to fail on restart, during `do.sh` or `undo.sh` | said so, exit 1; `undo.sh` finished once the cause was removed |
| three restarts in a minute, then a fourth | refused; accepted after `reset-failed`, still refused after `daemon-reload` |
| a second file overriding the slice with `CPUQuota=300%` | `NOT CONFIRMED` |
| `live-restore` with containers already running | "done", then how many are not held |
| `undo.sh` run twice | the second run did not restart Docker |
| `undo.sh` stopped at five points along the way, then run again | complete each time |

An earlier `do.sh` did not look for `--config-file`: with it, it printed "done" and a new container landed in
`system.slice`.

## Restart and reboot

**Without `live-restore`** the step's restart stops every running container. What comes back is Docker's ordinary
behaviour: a plain restart with no step gave the same result for every row. Whatever comes back, or is started later, is
inside the ceiling; nothing has to be recreated. `undo.sh` behaves the same way on the way out.

| Container running before | After the restart |
|---|---|
| `--restart no` | stays stopped |
| `--restart always` | back, inside the ceiling |
| `--restart unless-stopped` | back, inside the ceiling |
| `--restart on-failure`, exits 0 when told to stop | stays stopped |
| `--restart on-failure`, exits non-zero when told to stop | back, inside the ceiling |
| `unless-stopped`, stopped by hand earlier | stays stopped |
| `always`, stopped by hand earlier | **starts**, inside the ceiling |
| created, never started | stays created |
| `docker-container` builder | back, inside the ceiling |

**With `live-restore`** running containers are not restarted and are **not moved**: a busy one used 120.8 CPU-seconds
where 60.5 were allowed, the same as before the step. After `docker restart` it used 60.3. The same goes for a running
`docker-container` builder. Containers still inside the slice when the step is undone run unlimited (119.7 of the slice
with no limit) until `docker restart` moves each back to `system.slice`. The slice left behind has no limit and is gone
after a reboot.

**If containers are slow to stop.** Docker gives its whole shutdown 15 seconds. The step does not cause this: a plain
restart with no step, three rounds with eight `--restart always` containers that ignore `TERM` and keep every CPU busy,
ran past it each time (`Force shutdown daemon` in the journal). In two of the rounds some did not come back, and
`docker start` answered `task ... already exists`. The step's restart is exposed to the same. Also once, in one of three
`do` restarts with containers that stop on `TERM`, a `--restart no` container showed exit 255 and one that exits 0 came
back; two more rounds of `do`, a plain restart, and a `daemon-reload` plus restart were all clean. All of this is on the
emulated machine; none of it was tried on real hardware.

**Reboot.** The step survives it: `cpu.max`, `daemon.json` and the daemon's place in the slice were the same, a
container with `--restart always` came back, and `docker run` and `docker build` used 60.3 of 60.4 CPU-seconds.

**Changing the number** on a running busy container moved it from 60.4 of 60.5 CPU-seconds to 30.2 of 30.2. It was not
restarted.

## What an ordinary user can see

Checked as `nobody`, with no `sudo` and no `docker` group: the ceiling (`cpu.max`), the CPU used (`cpu.stat`),
throttling (`nr_throttled`), pressure (`cpu.pressure`), the line in `daemon.json` (the step keeps the file's mode; a
new file is 0644) and where `docker.service` runs.

Call containers limited only when all four hold, and unknown when `daemon.json` cannot be read:

1. `/sys/fs/cgroup/hundredfoldcontainers.slice/cpu.max` starts with a number, not `max`;
2. `systemctl show docker.service -p ControlGroup` is under `/hundredfoldcontainers.slice/`, which means Docker has
   been restarted since the drop-in was written;
3. `daemon.json` has `"cgroup-parent": "hundredfoldcontainers.slice"`. This line is what places containers: the first
   two stay true without it;
4. there is no `docker-*.scope` cgroup outside the slice.

What this does not detect: the file on disk is not necessarily what the running `dockerd` loaded; a build or a
realtime container that escapes is not seen by rule 4; and rule 4 also trips on a container that names its own parent,
although every other container is held.

The slice's `cpu.stat` includes Docker's own daemon and default-builder steps.

## What is not held

- **A container that names its own parent**: `docker run --cgroup-parent=`, Compose `cgroup_parent:`, the API's
  `HostConfig.CgroupParent`.
- **A build that names its own parent**: `docker build --cgroup-parent=`.
- **A realtime scheduling class.** A container with `--cap-add SYS_NICE` (a capability `--privileged` also gives) that
  runs `chrt -f` is counted in the slice but not throttled: 92.8 CPU-seconds where 60.5 were allowed.
- **Pulling and unpacking images.** `containerd.service` is outside the slice. While `docker pull python:3.13` ran under
  the step, `containerd` used 802 CPU-seconds and the slice (almost all `dockerd`) 330.
- **With `live-restore`, containers already running** when the step is done, until each is restarted. That includes an
  existing `docker-container` builder.
- **Anything not started by Docker**: `ctr`, `nerdctl`, Podman, a second Docker daemon.

This is not a security boundary: whoever can use the Docker socket can name another parent.

**Not tested**: rootless Docker, Docker Desktop, the snap package, user namespace remapping, Swarm, Kubernetes, GPU
containers.

## The step as designed, and why it was not chosen

The design's step is the slice and `cgroup-parent` alone. It is the fallback if `docker.service` must stay where it is,
with the default builder named as not held. It was measured while exploring (8 CPUs, ceiling 4), not from the blocks
above.

- With it, a `docker build` `RUN` step used about 7 CPUs against a ceiling of 4, none of it charged to the slice.
  `docker run`, in a script, inside a 1-CPU scope, Compose, the Engine API, the legacy builder and the
  `docker-container` builder were held, and `--cgroup-parent` was not. The other rows of the table were not measured
  with it.
- The builder's steps get a cgroup named `<parent>:docker:<id>` created beside `docker.service`, not inside the parent.
  The paths seen: `system.slice/system.slice:docker:<id>` with no step, `system.slice/hundredfoldcontainers.slice:docker:<id>`
  with the designed step, `hundredfoldcontainers.slice/hundredfoldcontainers.slice:docker:<id>` with the drop-in. That
  this is `runc` resolving a relative path is an inference, not checked in the source.
- The drop-in's price is that `dockerd` now shares the ceiling with the containers. `CPUWeight=1000` pays most of it.

### What daemon calls cost with the ceiling full

The chosen step, medians of five calls, 4 CPUs and ceiling 2, five containers each wanting every CPU, emulated:

| | `docker ps` | `docker exec` | `docker run --rm` |
|---|---|---|---|
| no step, idle | 0.6 s | 0.8 s | 3.9 s |
| no step, full load | 3.3 s | 1.3 s | 6.1 s |
| with the step, idle | 0.7 s | 0.9 s | 4.8 s |
| with the step, full load | 2.8 s | 2.2 s | 7.7 s |

So `docker ps` slows from under 1 s to about 3 s when every CPU is wanted, with or without the step; `exec` and `run`
slow somewhat more with it. The weight was chosen
from single samples taken while exploring (8 CPUs, ceiling 4, five containers):

| | `docker ps` | `docker run` | stop and remove |
|---|---|---|---|
| designed step (`dockerd` outside) | 4.7 s | 12.7 s | 3.6 s |
| `dockerd` inside, default weight | 10.5 s | 21.7 s | 4.7 s |
| `dockerd` inside, `CPUWeight=1000` | 6.2 s | 11.4 s | 3.9 s |

## What this means for the design

- A grant cannot hold the containers its work starts: there is one ceiling for all containers, separate from grants.
- FR-019 can be met. The administrator's step is the block above, not `cgroup-parent` alone, so R7 and the
  `containers-limited` fix need the drop-in.
- Report "containers limited" from the four readings above, and the ceiling from `cpu.max`.
- The warning shown before the step should add that Docker's daemon shares the ceiling, and that with `live-restore`
  running containers stay unlimited until restarted.
- Settings and the docs should name the exceptions: own parent, realtime class, image pulls, `live-restore` survivors.
- Image pulls could probably be held by moving `containerd.service` into the slice too. Not tried: other things may use
  that `containerd`.
