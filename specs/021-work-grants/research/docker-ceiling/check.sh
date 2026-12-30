S=/sys/fs/cgroup/hundredfoldcontainers.slice
cat $S/cpu.max                                    # the ceiling: N00000 100000. "max" or no file: none
grep cgroup-parent /etc/docker/daemon.json        # "cgroup-parent": "hundredfoldcontainers.slice"
systemctl show docker.service -p ControlGroup     # /hundredfoldcontainers.slice/docker.service
find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "$S/*"    # containers outside the ceiling: nothing
grep usage_usec $S/cpu.stat                       # CPU time used by everything under the ceiling
