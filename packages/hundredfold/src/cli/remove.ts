import fs from "node:fs";
import { loadInstances, saveInstances } from "./instances.js";
import { NAMES, isDefaultInstanceName, sameInstanceName } from "../shared/codename.js";
import { shownGatewaysOf } from "../gateway/home-gateway.js";
import { refuseIfStillRunning } from "./possible-gateways.js";

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

/** Exits, with nothing removed, while the instance's gateway runs or may run, saying how to get past that. */
function refuseIfRunning(name: string, home: string): void {
  const [pid] = shownGatewaysOf(home);
  // `stop` only stops what is shown to be the gateway, so the rest is for the reader to settle.
  if (pid === undefined) return refuseIfStillRunning(name, home);
  const remedy = signalRefused(pid)
    ? `Its process ${pid} belongs to another user: stop it as that user, then run this command again.`
    : `Stop it first with: hundredfold -i ${name} stop`;
  console.error(`${RED}Error:${RESET} Instance "${name}" is still running. ${remedy}`);
  process.exit(1);
}

function signalRefused(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function runRemove(name: string, opts: { force?: boolean }): Promise<void> {
  if (isDefaultInstanceName(name)) {
    console.error(`${RED}Error:${RESET} Cannot remove the default "${NAMES.codename}" instance.`);
    process.exit(1);
  }

  const instances = loadInstances();
  const index = instances.findIndex((i) => sameInstanceName(i.name, name));

  if (index === -1) {
    console.error(`${RED}Error:${RESET} Instance "${name}" not found.`);
    process.exit(1);
  }

  const instance = instances[index];

  refuseIfRunning(name, instance.home);

  // Remove from registry
  instances.splice(index, 1);
  saveInstances(instances);

  if (opts.force && fs.existsSync(instance.home)) {
    fs.rmSync(instance.home, { recursive: true, force: true });
    console.log(`${GREEN}Instance "${name}" removed.${RESET} Home directory ${DIM}${instance.home}${RESET} deleted.`);
  } else {
    console.log(`${GREEN}Instance "${name}" removed from registry.${RESET}`);
    if (fs.existsSync(instance.home)) {
      console.log(`  ${YELLOW}Note:${RESET} Home directory ${DIM}${instance.home}${RESET} still exists. Use --force to delete it.`);
    }
  }
}
