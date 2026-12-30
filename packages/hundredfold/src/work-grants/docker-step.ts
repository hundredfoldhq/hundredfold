/**
 * The administrator's Docker step a check offers for containers that are not limited, with the number of CPUs filled
 * in. The three scripts are the ones tried on a real Docker; a change to them has to be tried again. Hundredfold never
 * runs them.
 */
import type { CheckItem } from "./types.js";

/** The slice the step makes. It can do nothing for a host whose Docker already uses another. */
export const DOCKER_SLICE = "hundredfoldcontainers.slice";

const DO_STEP = String.raw`sudo CEILING_CPUS=2 sh -eu <<'CEILING'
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
CPUQuota=${"${"}CEILING_CPUS}00%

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
  "${"${"}CEILING_CPUS}00000 100000|/$slice/docker.service|0::/$slice/docker-"*) ;;
  *) echo "NOT CONFIRMED: limit '$max', dockerd in '$cg', a new container in '$seen'. Run the undo commands."; exit 1;;
esac
echo "done: new containers now share $CEILING_CPUS CPUs"
outside=$(find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "/sys/fs/cgroup/$slice/*" | wc -l)
[ "$outside" = 0 ] ||
  echo "NOT held: $outside running container(s) outside the ceiling. Restart each; one naming its own parent stays outside."
CEILING`;

const doStep = (cpus: number): string => DO_STEP.replace("CEILING_CPUS=2 ", `CEILING_CPUS=${cpus} `);

const CHECK_STEP = String.raw`# What to look at afterwards. These lines only read.
S=/sys/fs/cgroup/hundredfoldcontainers.slice
cat $S/cpu.max                                    # the ceiling: N00000 100000. "max" or no file: none
grep cgroup-parent /etc/docker/daemon.json        # "cgroup-parent": "hundredfoldcontainers.slice"
systemctl show docker.service -p ControlGroup     # /hundredfoldcontainers.slice/docker.service
find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "$S/*"    # containers outside the ceiling: nothing
grep usage_usec $S/cpu.stat                       # CPU time used by everything under the ceiling`;

const UNDO_STEP = String.raw`sudo sh -eu <<'CEILING'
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
CEILING`;

/**
 * A page copies all the commands at once, so the undo is commented out: pasted with the rest, it would take back what
 * the first block just did.
 */
const UNDO_COMMENTED = ["# To undo, run the lines below without their leading \"# \". Docker restarts again.", ...UNDO_STEP.split("\n")]
  .map((line, index) => (index === 0 ? line : `# ${line}`))
  .join("\n");

const note = (cpus: number): string =>
  `The first block gives all containers ${cpus} CPUs between them and restarts Docker. It may download the small alpine image and runs one short container to confirm the result. The restart stops running containers, or with live-restore leaves them outside the ceiling until each is restarted. The lines after it only read. The undo is last, commented out.`;

const defaultNote = (cpus: number): string =>
  `${cpus} is the default share, offered until the host has its first settings: if containerCpus is set to something else, change the number on the first line of the script.`;

/** `isDefault` says that no limit in force gave the number, so the settings may hold another. */
export const dockerFix = (cpus: number, isDefault = false): NonNullable<CheckItem["fix"]> => ({
  admin: true,
  commands: [doStep(cpus), CHECK_STEP, UNDO_COMMENTED],
  note: isDefault ? `${note(cpus)} ${defaultNote(cpus)}` : note(cpus),
});
