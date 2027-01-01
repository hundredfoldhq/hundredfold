import path from "node:path";
import { readGatewayInfo } from "../gateway/gateway-info.js";
import { isGatewayPidOfHome, readPidFile } from "../gateway/home-gateway.js";

const RED = "\x1b[31m";
const RESET = "\x1b[0m";

/** The processes that may be the instance's gateway, each with the files in its home that name it. */
function possibleGateways(home: string): Map<number, string[]> {
  const named = [
    ["gateway.pid", readPidFile(home)],
    ["gateway.json", readGatewayInfo(path.join(home, "gateway.json"))?.pid],
  ] as const;
  const found = new Map<number, string[]>();
  for (const [file, pid] of named) {
    // What follows gives the home up, so a process that cannot be read counts as running.
    if (pid === undefined || !isGatewayPidOfHome(home, pid, { ifUnreadable: true })) continue;
    found.set(pid, [...(found.get(pid) ?? []), path.join(home, file)]);
  }
  return found;
}

/**
 * Exits, with nothing changed, when something may be the instance's gateway and cannot be shown to be.
 * `stop` is no way out: it signals only what is shown to be the gateway. So this says what to check.
 */
export function refuseIfStillRunning(name: string, home: string): void {
  const found = possibleGateways(home);
  if (found.size === 0) return;
  console.error(`${RED}Error:${RESET} Instance "${name}" may still be running, so nothing was deleted.`);
  for (const [pid, files] of found) {
    console.error(`  Process ${pid}, named by ${files.join(" and ")}, cannot be shown to be its gateway, so it was not signalled.`);
    console.error(`  If it is this instance's gateway, stop it. If it is not, delete ${files.join(" and ")}. Then run this command again.`);
  }
  process.exit(1);
}
