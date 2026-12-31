import fs from "node:fs";
import { loadInstances, saveInstances } from "./instances.js";
import { NAMES, isDefaultInstanceName, sameInstanceName } from "../shared/codename.js";
import { isHomeGatewayRunning } from "../gateway/home-gateway.js";

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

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

  // --force deletes the home, so a gateway that cannot be read just now counts as running.
  if (isHomeGatewayRunning(instance.home, { ifUnreadable: true })) {
    console.error(`${RED}Error:${RESET} Instance "${name}" is still running. Stop it first with: hundredfold -i ${name} stop`);
    process.exit(1);
  }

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
