import crypto from "node:crypto";
import fs from "node:fs";
import { gatewayBaseUrl, readGatewayInfo, type GatewayInfo } from "./gateway-info.js";
import { readProcessIdentity } from "./recorded-process.js";

// Apart from the readers in gateway-info.ts: shared/paths.ts loads those, so nearly every module
// does, and only the gateway that writes the record needs to look at processes.

export function writeGatewayInfo(
  file: string,
  opts: { port: number; host?: string; pid: number; secret?: string; token?: string; home?: string },
): GatewayInfo {
  const previous = readGatewayInfo(file);
  const host = opts.host ?? previous?.host;
  const info: GatewayInfo = {
    port: opts.port,
    host,
    // Keep the URL for the container healthcheck; it is descriptive output,
    // never authority used by local CLI commands.
    url: gatewayBaseUrl({ port: opts.port, host }),
    pid: opts.pid,
    secret: opts.secret ?? previous?.secret ?? crypto.randomBytes(24).toString("hex"),
    token: opts.token ?? previous?.token,
    ptyPids: [],
    identities: identitiesOf([opts.pid]),
    ...(opts.home ? { home: opts.home } : {}),
  };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
  return info;
}

/** A pid already in `recorded` keeps the identity it was recorded with: whoever has the number now may be another. */
function identitiesOf(pids: number[], recorded: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(pids.flatMap((pid) => {
    const identity = recorded[pid] ?? readProcessIdentity(pid);
    return identity ? [[String(pid), identity]] : [];
  }));
}

export function updateGatewayPtyPids(file: string, ptyPids: number[]): void {
  const info = readGatewayInfo(file);
  if (!info) return;
  info.identities = identitiesOf([info.pid, ...ptyPids], info.identities);
  info.ptyPids = ptyPids;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}
