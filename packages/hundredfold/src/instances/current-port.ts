import path from "node:path";
import { readGatewayInfo, recordedByAnotherHome } from "../gateway/gateway-info.js";
import { readGatewayFileBinding } from "../shared/gateway-file-binding.js";
import { resolveHomeIdentity } from "../shared/home.js";
import type { Instance, InstanceAccessUrls } from "./directory.js";

export function isPort(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 65_535;
}

/** Another user's process (EPERM) is a reused pid, not this home's gateway. */
function isAlive(pid: unknown): boolean {
  if (!Number.isSafeInteger(pid) || (pid as number) <= 0) return false;
  try {
    process.kill(pid as number, 0);
    return true;
  } catch {
    return false;
  }
}

/** The port the home's gateway is serving on, if one is running. A record copied from another home names that home's gateway. */
function runningPort(home: string): number | undefined {
  const info = readGatewayInfo(path.join(home, "gateway.json"));
  if (!info || recordedByAnotherHome(info, resolveHomeIdentity(home)) || !isAlive(info.pid)) return undefined;
  return isPort(info.port) ? info.port : undefined;
}

function configuredPort(home: string): number | undefined {
  const { port } = readGatewayFileBinding(path.join(home, "config.yaml"));
  return isPort(port) ? port : undefined;
}

/** An address learned while the instance was on `port` leads nowhere once it has left; one on a proxy's own port still holds. */
function withoutUrlsOnPort(urls: InstanceAccessUrls, port: number): InstanceAccessUrls | undefined {
  const kept = Object.entries(urls).filter(([, url]) => new URL(url).port !== String(port));
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * The entry with the port its instance is on now. A running gateway's own port comes first: it
 * keeps serving there until it restarts, whatever config.yaml has been changed to since, and
 * `--port` or HUNDREDFOLD_PORT may have chosen it. A home that records no port keeps the stored one.
 */
export function withCurrentPort(instance: Instance): Instance {
  const port = runningPort(instance.home) ?? configuredPort(instance.home) ?? instance.port;
  if (port === instance.port) return instance;
  const { accessUrls, ...entry } = instance;
  const kept = accessUrls && withoutUrlsOnPort(accessUrls, instance.port);
  return { ...entry, port, ...(kept ? { accessUrls: kept } : {}) };
}
