import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { loadInstances, saveInstances } from "./instances.js";
import { readGatewayInfo } from "../gateway/gateway-info.js";
import { isGatewayCommandLine, psField, recordsListener } from "../gateway/port-holder.js";
import { readProcessHundredfoldHome } from "../gateway/process-home.js";
import { NAMES, isDefaultInstanceName, sameInstanceName } from "../shared/codename.js";
import { resolveHomeIdentity } from "../shared/paths.js";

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
    try {
      process.kill(pid, 0);
    } catch {
      return true; // process is gone
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/** The pid in the home's PID file, when some process has that number now. */
function livePidFromFile(home: string): number | undefined {
  try {
    const pid = parseInt(fs.readFileSync(path.join(home, "gateway.pid"), "utf-8").trim(), 10);
    // 0 and below name process groups, this command's own included.
    if (!(pid > 0)) return undefined;
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

/**
 * Whether `pid` is shown to be the gateway of the instance at `home`. The number alone is not:
 * the PID file outlives a crash, and after a reboot it belongs to whatever started since.
 */
async function isGatewayOfHome(pid: number, home: string): Promise<boolean> {
  const env = readProcessHundredfoldHome(pid);
  if (env.status === "found") {
    if (env.identity !== resolveHomeIdentity(home)) return false;
    // Everything the instance's agents start inherits its home, so the command has to agree.
    if (isGatewayCommandLine(psField(pid, "command"))) return true;
  }
  // Where the environment or command line cannot be read (Windows), or names no home: the
  // gateway's own record has to name this pid, and this pid has to hold the recorded port.
  const info = readGatewayInfo(path.join(home, "gateway.json"));
  if (!info || !recordsListener(home, { pid, port: info.port })) return false;
  const { lookupPidOnPort } = await import("../gateway/lifecycle.js");
  const owner = lookupPidOnPort(info.port, info.host);
  return owner.status === "found" && owner.pid === pid;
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
 * Stops the instance's gateway, if its PID file names it. `announced` is the pid the warning said
 * would be stopped. Exits, with nothing deleted, when that cannot be done.
 */
async function stopInstanceGateway(name: string, home: string, announced?: number): Promise<void> {
  const pid = livePidFromFile(home);
  if (pid === undefined || !(await isGatewayOfHome(pid, home))) {
    if (announced === undefined || !isAlive(announced)) return;
    console.error(`${RED}Error:${RESET} Process ${announced} can no longer be shown to be this instance's gateway, so it was not stopped. Aborting — nothing was deleted. Run the command again.`);
    process.exit(1);
  }

  console.log(`\n${YELLOW}Instance "${name}" is running. Stopping it first...${RESET}`);
  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
  // Wait until the process is actually dead — deleting the home directory
  // while the gateway is still shutting down would rip files out from
  // under it mid-write.
  const stopped = await waitForPidExit(pid);
  if (!stopped) {
    console.error(`${RED}Error:${RESET} Gateway process ${pid} is still running after 10s. Aborting — nothing was deleted. Stop it manually, then retry.`);
    process.exit(1);
  }
  console.log(`  Stopped.`);
}

/**
 * Says, before the user confirms, what confirming will do to the process in the PID file.
 * Returns the pid it said would be stopped.
 */
async function describeRunningProcess(name: string, home: string): Promise<number | undefined> {
  const pid = livePidFromFile(home);
  if (pid === undefined) return;
  if (await isGatewayOfHome(pid, home)) {
    console.log(`  ${YELLOW}Instance "${name}" is running and will be stopped first.${RESET}\n`);
    return pid;
  } else {
    console.log(`  ${YELLOW}gateway.pid names process ${pid}, which is not shown to be this instance's gateway, so it will not be stopped.${RESET}`);
    console.log(`  ${YELLOW}If the instance is still running, stop it before you confirm.${RESET}\n`);
  }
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
  const announced = await describeRunningProcess(name, instance.home);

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
