import fs from "node:fs";
import readline from "node:readline";
import { loadInstances, saveInstances } from "./instances.js";
import { readPidFile, shownGatewaysOf } from "../gateway/home-gateway.js";
import { refuseIfStillRunning } from "./possible-gateways.js";
import { NAMES, isDefaultInstanceName, sameInstanceName } from "../shared/codename.js";

const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Poll until the process is gone (signal 0 throws ESRCH). Returns false on timeout. */
async function waitForPidExit(pid: number, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops the instance's gateway. `announced` are the pids the warning said would be stopped. Exits, with
 * nothing deleted, when that cannot be done.
 */
async function stopInstanceGateway(name: string, home: string, announced: number[]): Promise<void> {
  const gateways = shownGatewaysOf(home);
  const lost = announced.find((pid) => !gateways.includes(pid) && isAlive(pid));
  if (lost !== undefined) {
    console.error(`${RED}Error:${RESET} Process ${lost} can no longer be shown to be this instance's gateway, so it was not stopped. Aborting — nothing was deleted. Run the command again.`);
    process.exit(1);
  }

  for (const pid of gateways) {
    console.log(`\n${YELLOW}Instance "${name}" is running. Stopping it first...${RESET}`);
    try {
      process.kill(pid, "SIGTERM");
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === "EPERM") {
        console.error(`${RED}Error:${RESET} Gateway process ${pid} belongs to another user, so it cannot be stopped from here. Aborting — nothing was deleted. Stop it as that user, then retry.`);
        process.exit(1);
      }
      if (code !== "ESRCH") throw err;
    }
    // Wait until the process is actually dead — deleting the home directory
    // while the gateway is still shutting down would rip files out from
    // under it mid-write.
    if (!(await waitForPidExit(pid))) {
      console.error(`${RED}Error:${RESET} Gateway process ${pid} is still running after 10s. Aborting — nothing was deleted. Stop it manually, then retry.`);
      process.exit(1);
    }
    console.log(`  Stopped.`);
  }
  refuseIfStillRunning(name, home);
}

/**
 * Says, before the user confirms, what confirming will do to a running gateway. Returns the pids it said
 * would be stopped.
 */
function describeRunningProcess(name: string, home: string): number[] {
  const gateways = shownGatewaysOf(home);
  if (gateways.length > 0) {
    console.log(`  ${YELLOW}Instance "${name}" is running and will be stopped first.${RESET}\n`);
    return gateways;
  }
  refuseIfStillRunning(name, home);
  const pid = readPidFile(home);
  // 0 and below name process groups, this command's own included.
  if (pid !== undefined && pid > 0 && isAlive(pid)) {
    console.log(`  ${YELLOW}gateway.pid names process ${pid}, which is not shown to be this instance's gateway, so it will not be stopped.${RESET}`);
    console.log(`  ${YELLOW}If the instance is still running, stop it before you confirm.${RESET}\n`);
  }
  return [];
}

export async function runNuke(name?: string): Promise<void> {
  const instances = loadInstances().filter((i) => !isDefaultInstanceName(i.name));

  if (instances.length === 0) {
    console.log(`No removable instances found. The default "${NAMES.codename}" instance cannot be nuked.`);
    return;
  }

  // If no name provided, show list and let user pick
  if (!name) {
    console.log("\nAvailable instances:\n");
    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      const homeDisplay = inst.home.replace(process.env.HOME || process.env.USERPROFILE || "", "~");
      console.log(`  ${DIM}${i + 1}.${RESET} ${inst.name} ${DIM}(${homeDisplay})${RESET}`);
    }
    console.log("");

    const choice = await ask("Select instance to nuke (number or name): ");

    // Try as number first
    const num = parseInt(choice, 10);
    if (!isNaN(num) && num >= 1 && num <= instances.length) {
      name = instances[num - 1].name;
    } else {
      name = choice;
    }
  }

  if (isDefaultInstanceName(name)) {
    console.error(`${RED}Error:${RESET} Cannot nuke the default "${NAMES.codename}" instance.`);
    process.exit(1);
  }

  const allInstances = loadInstances();
  const index = allInstances.findIndex((i) => sameInstanceName(i.name, name!));

  if (index === -1) {
    console.error(`${RED}Error:${RESET} Instance "${name}" not found.`);
    process.exit(1);
  }

  const instance = allInstances[index];
  const homeDisplay = instance.home.replace(process.env.HOME || process.env.USERPROFILE || "", "~");

  // Show warning
  console.log(`\n${RED}${BOLD}⚠  WARNING: THIS ACTION CANNOT BE UNDONE${RESET}\n`);
  console.log(`  This will permanently delete:`);
  console.log(`    • Instance "${name}" from the registry`);
  console.log(`    • All data in ${DIM}${homeDisplay}${RESET}`);
  console.log(`      ${DIM}(config, sessions, skills, org, logs — everything)${RESET}\n`);
  const announced = describeRunningProcess(name, instance.home);

  const confirmation = await ask(`Type "${BOLD}${name}${RESET}" to confirm: `);

  if (confirmation !== name) {
    console.log("\nAborted. Nothing was deleted.");
    return;
  }

  // Looked at again: the prompt may have waited a long time.
  await stopInstanceGateway(name, instance.home, announced);

  // Remove from registry
  allInstances.splice(index, 1);
  saveInstances(allInstances);

  // Delete home directory
  if (fs.existsSync(instance.home)) {
    fs.rmSync(instance.home, { recursive: true, force: true });
  }

  console.log(`\n${RED}Instance "${name}" has been nuked.${RESET} ${DIM}${homeDisplay}${RESET} deleted.`);
}
