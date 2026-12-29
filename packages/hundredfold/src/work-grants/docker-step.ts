/**
 * The administrator's Docker step a check offers for containers that are not limited, with the number of CPUs filled
 * in. The three scripts are the ones tried on a real Docker; a change to them has to be tried again. Hundredfold never
 * runs them.
 */
import { defaultContainerCpus } from "./policy.js";
import type { CheckReport } from "./types.js";

const DO_STEP = String.raw`sudo CEILING_CPUS=2 sh -eu <<'CEILING'
slice=hundredfoldcontainers.slice
json=$(realpath -m /etc/docker/daemon.json)
dropin=/etc/systemd/system/docker.service.d/hundredfold-ceiling.conf

# Stop unless this is the kind of install that was tested.
case $CEILING_CPUS in ''|0*|*[!0-9]*) echo "CEILING_CPUS must be a whole number of CPUs"; exit 1;; esac
[ "$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')" = "systemd 2" ] ||
  { echo "Docker does not use the systemd cgroup driver on cgroup v2; nothing was changed"; exit 1; }
cg=$(systemctl show docker.service -p ControlGroup --value)
case $cg in
  /system.slice/docker.service|/$slice/docker.service) ;;
  *) echo "docker.service runs in '$cg', not where this step expects it; nothing was changed"; exit 1;;
esac
if systemctl show docker.service -p ExecStart --value | grep -q -e --cgroup-parent; then
  echo "dockerd is started with --cgroup-parent already; nothing was changed"; exit 1
fi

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
systemctl restart docker
echo "done: all containers now share $CEILING_CPUS CPUs"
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

python3 -I - "$json" "$slice" <<'PY'
import json, os, sys
path, name = sys.argv[1], sys.argv[2]
if os.path.exists(path):
    conf = json.loads(open(path).read().strip() or "{}")
    if conf.get("cgroup-parent") == name:
        del conf["cgroup-parent"]
        if conf or os.path.exists(path + ".before-ceiling"):
            with open(path, "w") as f:
                json.dump(conf, f, indent=2)
                f.write("\n")
        else:
            os.remove(path)
PY
rm -f /etc/systemd/system/docker.service.d/hundredfold-ceiling.conf
rmdir /etc/systemd/system/docker.service.d 2>/dev/null || true
systemctl disable $slice
rm -f /etc/systemd/system/$slice
systemctl daemon-reload
systemctl restart docker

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

function dockerFix(cpus: number) {
  return {
    admin: true,
    commands: [doStep(cpus), CHECK_STEP, UNDO_COMMENTED],
    note: `The first block gives all containers ${cpus} CPUs between them and restarts Docker, which stops the containers that are running. The lines after it only read. The undo is last, commented out.`,
  };
}

/** `containerCpus` is the host's own limit on containers; none means its default share. */
export function withDockerStep(report: CheckReport, containerCpus: number | null): CheckReport {
  const cpus = containerCpus && containerCpus > 0 ? containerCpus : defaultContainerCpus(report.cpus);
  return {
    ...report,
    items: report.items.map((item) => (item.id === "containers-limited" && !item.ok ? { ...item, fix: dockerFix(cpus) } : item)),
  };
}
