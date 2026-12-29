/** `grant check`: what this host can enforce, what is missing, and the command that fixes it. */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { containerCeiling, DOCKER_PATHS, dockerServiceRuns, hasDocker, type ContainerCeiling, type DockerPaths } from "./containers.js";
import { DOCKER_SLICE, dockerFix } from "./docker-step.js";
import { readPolicies, writeHostHealth } from "./host-state.js";
import { bootId, type GrantHost } from "./host.js";
import { defaultContainerCpus, effectivePolicy } from "./policy.js";
import { holdSessionsLimit } from "./sessions-limit.js";
import { systemdEnv, userCgroupRoot } from "./systemd.js";
import { grantUnitNames, type CheckItem, type CheckReport, type EffectivePolicy, type HostHealth } from "./types.js";
import { isRunnable } from "./work.js";

const item = (id: CheckItem["id"], ok: boolean, detail: string, fix: CheckItem["fix"] = null): CheckItem =>
  ({ id, ok, detail, fix: ok ? null : fix });

function run(command: string, args: string[], env: NodeJS.ProcessEnv): string {
  return execFileSync(command, args, { encoding: "utf-8", env, stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 }).trim();
}

function firstLine(error: unknown): string {
  const { stderr, message } = error as { stderr?: string; message: string };
  return (stderr?.trim() || message).split("\n")[0];
}

function systemdItem(host: GrantHost): { item: CheckItem; root: string | null } {
  if (process.platform !== "linux") {
    return { item: item("linux-systemd", false, "only Linux with systemd can enforce limits; use the command backend"), root: null };
  }
  try {
    return { item: item("linux-systemd", true, "the systemd user manager answers"), root: userCgroupRoot(host.env) };
  } catch (error) {
    return { item: item("linux-systemd", false, `no systemd user manager: ${firstLine(error)}`), root: null };
  }
}

function cgroupItem(): CheckItem {
  return item("cgroup-v2", fs.existsSync("/sys/fs/cgroup/cgroup.controllers"), "control groups version 2");
}

const DELEGATE_CPU = [
  "sudo mkdir -p /etc/systemd/system/user@.service.d",
  "printf '[Service]\\nDelegate=cpu memory pids\\n' | sudo tee /etc/systemd/system/user@.service.d/hundredfold-delegate.conf",
  "sudo systemctl daemon-reload",
];

function delegationItem(root: string | null): CheckItem {
  let controllers = "";
  try {
    controllers = root ? fs.readFileSync(path.join(root, "cgroup.controllers"), "utf-8") : "";
  } catch {
    // Unreadable reads as not delegated.
  }
  const ok = controllers.split(/\s+/).includes("cpu");
  return item("cpu-delegation", ok, ok ? "the CPU controller is delegated to users" : "users are not given the CPU controller", {
    admin: true, commands: DELEGATE_CPU, note: "Log out of every session and in again afterwards.",
  });
}

/** Starts a scope of one CPU and reads its limit back from inside. */
function limitsItem(host: GrantHost): CheckItem {
  const units = grantUnitNames(host.unitPrefix);
  try {
    const found = run("systemd-run", [
      "--user", "--scope", "--quiet", "--collect", `--slice=${units.grantsSlice}`,
      `--unit=${host.unitPrefix}-check-${crypto.randomBytes(4).toString("hex")}.scope`, "-p", "CPUQuota=100%",
      "--", "sh", "-c", 'cat "/sys/fs/cgroup$(sed -n "s/^0:://p" /proc/self/cgroup)/cpu.max"',
    ], systemdEnv(host.env));
    const [quota, period] = found.split(" ");
    const ok = quota !== "max" && Number(quota) <= Number(period);
    return item("limits-hold", ok, ok ? "a scope's CPU limit is in force" : `a scope's CPU limit was not applied (cpu.max: ${found})`);
  } catch (error) {
    return item("limits-hold", false, `a scope could not be started: ${firstLine(error)}`);
  }
}

function lingeringItem(host: GrantHost): CheckItem {
  let linger = "";
  try {
    linger = run("loginctl", ["show-user", os.userInfo().username, "-p", "Linger", "--value"], systemdEnv(host.env));
  } catch {
    // A user with no login and no lingering is one logind does not know.
  }
  const ok = linger === "yes";
  return item("lingering", ok, ok ? "user services outlive the last login" : "user services stop when the last login ends", {
    admin: false, commands: ["loginctl enable-linger"], note: null,
  });
}

function ceilingFound(ceiling: ContainerCeiling & { cpus: number }): string {
  if (!ceiling.builds) return "containers share a CPU ceiling, but image builds are not limited";
  if (ceiling.outside) return "containers share a CPU ceiling, but some running containers are outside it";
  return "containers share one CPU ceiling";
}

/** What was found, naming both numbers where the ceiling is not the one in force. */
function containersDetail(ceiling: ContainerCeiling | null, containerCpus: number | null): string {
  if (!ceiling) return "whether containers are limited cannot be told";
  if (ceiling.cpus === null) return "containers are not limited";
  const found = ceilingFound({ ...ceiling, cpus: ceiling.cpus });
  if (containerCpus === null || ceiling.cpus === containerCpus) return found;
  return `${found} (the ceiling is ${ceiling.cpus} CPUs, containerCpus in force is ${containerCpus})`;
}

/** The administrator's step where it can work, else what a person has to do. */
function containersFix(ceiling: ContainerCeiling | null, containerCpus: number | null, hostCpus: number): NonNullable<CheckItem["fix"]> {
  if (!ceiling) {
    return { admin: true, commands: [], note: "Docker's settings file is there but cannot be read, or is not JSON. Once it can be, check again." };
  }
  if (ceiling.builds && ceiling.outside) {
    return { admin: false, commands: [], note: "Restart each container that is outside the ceiling. One that names its own parent stays outside." };
  }
  if (ceiling.slice && ceiling.slice !== DOCKER_SLICE) {
    const first = ceiling.cpus === null ? "give that slice a CPU ceiling and " : "";
    return { admin: true, commands: [], note: `Docker already puts its containers in ${ceiling.slice}. Its administrator has to ${first}move docker.service into it.` };
  }
  const given = containerCpus || defaultContainerCpus(hostCpus);
  // The step refuses a ceiling that is not below the machine's CPUs.
  if (hostCpus < 2) {
    return { admin: true, commands: [], note: "A ceiling for containers has to be below the machine's CPUs, so a machine with one CPU cannot use this step." };
  }
  if (given >= hostCpus) {
    return { admin: true, commands: [], note: `A ceiling for containers has to be below the ${hostCpus} CPUs of this machine, and they are given ${given}. Set containerCpus lower, then check again.` };
  }
  return dockerFix(given, !containerCpus);
}

/** `containerCpus` is the limit in force on containers; none means the step offers their default share. */
export function containersItem(containerCpus: number | null, hostCpus: number, paths: DockerPaths = DOCKER_PATHS): CheckItem {
  if (!hasDocker(paths)) return item("containers-limited", true, "no Docker on this host");
  const ceiling = containerCeiling(paths);
  // With the step in place and Docker stopped, its service is not under the ceiling, and nothing needs setting up again.
  if (ceiling?.slice === DOCKER_SLICE && !dockerServiceRuns(DOCKER_SLICE, paths)) {
    return item("containers-limited", false, "Docker is not running",
      { admin: true, commands: [], note: "Whether containers are limited can be told only while Docker runs. Start Docker, then check again. If Docker does not start since the ceiling was set, see 'Undo it' in docs/work-grants.md." });
  }
  const ok = ceiling !== null && ceiling.builds && !ceiling.outside;
  return item("containers-limited", ok, containersDetail(ceiling, containerCpus),
    containersFix(ceiling, containerCpus, hostCpus));
}

function commandItems(host: GrantHost, command: string[] | null): CheckItem[] {
  if (!command) return [item("command-found", false, "no external command is set")];
  const ok = isRunnable(command[0], host.env);
  return [item("command-found", ok, ok ? `found ${command[0]}` : `${command[0]} was not found, or cannot be run`)];
}

/** The scope's limit, and the sessions' ceiling where there is a policy that sets one. */
function limitsAndCeiling(host: GrantHost, sessionsCpus: number | null): CheckItem {
  const scope = limitsItem(host);
  if (!scope.ok || sessionsCpus === null) return scope;
  try {
    const problem = holdSessionsLimit(host, sessionsCpus);
    return problem ? item("limits-hold", false, problem) : scope;
  } catch (error) {
    return item("limits-hold", false, `the sessions' CPU limit could not be set: ${firstLine(error)}`);
  }
}

function enforcedItems(host: GrantHost, sessionsCpus: number | null, containerCpus: number | null): CheckItem[] {
  const systemd = systemdItem(host);
  if (!systemd.root) return [systemd.item];
  const limits = limitsAndCeiling(host, sessionsCpus);
  return [systemd.item, cgroupItem(), delegationItem(systemd.root), limits, lingeringItem(host), containersItem(containerCpus, host.cpus)];
}

/** A host with no policy is checked for what it could enforce. */
export function checkHost(
  host: GrantHost,
  policy: (Pick<EffectivePolicy, "backend" | "command"> & { sessionsCpus?: number | null; containerCpus?: number | null }) | null,
): CheckReport {
  const backend = policy?.backend ?? "enforced";
  const items = backend === "command" ? commandItems(host, policy?.command ?? null) : enforcedItems(host, policy?.sessionsCpus ?? null, policy?.containerCpus ?? null);
  return { ok: items.every((found) => found.ok || found.id === "containers-limited"), backend, cpus: host.cpus, items };
}

/** The check of a host whose policies cannot be used: whatever it could enforce, no grant can start. */
export function checkUnusable(host: GrantHost, reason: string): CheckReport {
  const report = checkHost(host, null);
  const others = report.items.filter((found) => found.id !== "limits-hold");
  return { ...report, ok: false, items: [...others, item("limits-hold", false, reason)] };
}

/** What a check was made against: a different set of policies is checked again. */
export function policyFingerprint(stateDir: string): string {
  return crypto.createHash("sha256").update(JSON.stringify([...readPolicies(stateDir)])).digest("hex");
}

/** Checks the host against the policies on it and records the result. */
export function checkAndRecord(host: GrantHost): { report: CheckReport; health: HostHealth } {
  const report = checkHost(host, effectivePolicy(readPolicies(host.stateDir), host.cpus, null));
  const failed = report.items.find((found) => !found.ok && found.id !== "containers-limited");
  const health: HostHealth = {
    state: report.ok ? "ready" : "not-working",
    reason: failed?.detail ?? null,
    checkedAt: Date.now(),
    bootId: bootId(),
    policy: policyFingerprint(host.stateDir),
  };
  writeHostHealth(host.stateDir, health);
  return { report, health };
}
