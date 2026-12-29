/** Docker starts containers outside every user's limits: whether this host has a ceiling on them, and where. */

import fs from "node:fs";
import path from "node:path";
import { cpuLimit, cpuUsageUs, slicePath } from "./systemd.js";

const CGROUP_ROOT = "/sys/fs/cgroup";

export interface DockerPaths {
  socket: string;
  daemonConfig: string;
  cgroupRoot: string;
}

export const DOCKER_PATHS: DockerPaths = {
  socket: "/var/run/docker.sock",
  daemonConfig: "/etc/docker/daemon.json",
  cgroupRoot: CGROUP_ROOT,
};

export function hasDocker(paths: DockerPaths = DOCKER_PATHS): boolean {
  return fs.existsSync(paths.socket) || fs.existsSync(paths.daemonConfig);
}

/** The folder of the slice Docker puts containers in by default, when its configuration names one. */
function parentSlice(paths: DockerPaths): string | null {
  try {
    const parent = (JSON.parse(fs.readFileSync(paths.daemonConfig, "utf-8")) as Record<string, unknown>)["cgroup-parent"];
    return typeof parent === "string" && /^[\w.-]+\.slice$/.test(parent) ? slicePath(paths.cgroupRoot, parent) : null;
  } catch {
    return null;
  }
}

/** True or false for a host with Docker; null where it cannot be told. */
export function containersLimited(paths: DockerPaths = DOCKER_PATHS): boolean | null {
  if (process.platform !== "linux" || !hasDocker(paths)) return null;
  const slice = parentSlice(paths);
  return slice !== null && cpuLimit(slice) !== null;
}

function containerScopes(systemSlice: string): string[] {
  try {
    return fs.readdirSync(systemSlice).filter((name) => name.startsWith("docker-") && name.endsWith(".scope"));
  } catch {
    return [];
  }
}

/**
 * CPU milliseconds used so far by containers, by the group they are counted in: the parent slice where
 * there is one, else each container's own scope. Null where they cannot be counted.
 */
export function containerUsageMs(paths: DockerPaths = DOCKER_PATHS): Record<string, number> | null {
  if (process.platform !== "linux" || !hasDocker(paths)) return null;
  const parent = parentSlice(paths);
  const systemSlice = path.join(paths.cgroupRoot, "system.slice");
  const groups = parent ? [parent] : containerScopes(systemSlice).map((name) => path.join(systemSlice, name));
  return Object.fromEntries(groups.flatMap((dir) => {
    const usage = cpuUsageUs(dir);
    return usage === null ? [] : [[path.basename(dir), usage / 1000]];
  }));
}
