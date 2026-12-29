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

/**
 * The folder of the slice Docker puts containers in by default; null where its configuration names none, and
 * undefined where there is a configuration that cannot be read.
 */
function parentSlice(paths: DockerPaths): string | null | undefined {
  try {
    const text = fs.readFileSync(paths.daemonConfig, "utf-8");
    const parent = text.trim() ? (JSON.parse(text) as Record<string, unknown>)["cgroup-parent"] : undefined;
    return typeof parent === "string" && /^[\w.-]+\.slice$/.test(parent) ? slicePath(paths.cgroupRoot, parent) : null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

export interface ContainerCeiling {
  /** The slice Docker's configuration puts containers in; null where it names none. */
  slice: string | null;
  /** The CPUs all containers share; null where they have no ceiling. */
  cpus: number | null;
  /** Whether Docker's own service, which does the work of an image build, is under the ceiling too. */
  builds: boolean;
  /** Whether a container runs outside that slice: one kept up over a restart, or one that names its own parent. */
  outside: boolean;
}

/** What a host with Docker has; null where it cannot be told. */
export function containerCeiling(paths: DockerPaths = DOCKER_PATHS): ContainerCeiling | null {
  if (process.platform !== "linux" || !hasDocker(paths)) return null;
  const folder = parentSlice(paths);
  if (folder === undefined) return null;
  const cpus = folder === null ? null : cpuLimit(folder);
  return {
    slice: folder === null ? null : path.basename(folder),
    cpus,
    builds: folder !== null && cpus !== null && fs.existsSync(path.join(folder, "docker.service")),
    outside: folder !== null && runsOutside(paths.cgroupRoot, folder),
  };
}

/**
 * Whether the system's Docker service has a group, as it does while it runs: in its usual slice or in `slice`. A user's
 * own rootless Docker is elsewhere.
 */
export function dockerServiceRuns(slice: string, paths: DockerPaths = DOCKER_PATHS): boolean {
  return ["system.slice", slice].some((name) => fs.existsSync(path.join(slicePath(paths.cgroupRoot, name), "docker.service")));
}

/** Whether any container's scope is under `dir` but not under `ceiling`, wherever it was put. */
function runsOutside(dir: string, ceiling: string): boolean {
  if (dir === ceiling) return false;
  return containerScopes(dir).length > 0 || folders(dir).some((name) => runsOutside(path.join(dir, name), ceiling));
}

/** True only when the ceiling holds image builds and no container is left outside it; null where it cannot be told. */
export function containersLimited(paths: DockerPaths = DOCKER_PATHS): boolean | null {
  const ceiling = containerCeiling(paths);
  return ceiling ? ceiling.builds && !ceiling.outside : null;
}

function folders(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

const containerScopes = (slice: string): string[] => folders(slice).filter((name) => name.startsWith("docker-") && name.endsWith(".scope"));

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
