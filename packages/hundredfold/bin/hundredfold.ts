#!/usr/bin/env node
import "../src/shared/adopt-legacy-env-entry.js";
import { Command } from "commander";
import { realpathSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };
import { assertNativeRuntime } from "../src/shared/runtime-guard.js";
import { loadInstances } from "../src/instances/directory.js";
import { resolveInstanceHome } from "../src/instances/create.js";
import { assertContainerPrimaryCommand } from "../src/cli/container-contract.js";
import { retargetInstanceEnv } from "../src/shared/sandbox-env.js";
import { dropInheritedBinding, parsePortOption } from "../src/cli/instance-env.js";
import { PRODUCT_NAME, productBanner } from "../src/shared/brand.js";
import { resolveHundredfoldHome } from "../src/shared/home.js";
import { assertCommandAllowedInHome } from "../src/cli/remote-stage-guard.js";
import { settleHomeForCommand } from "../src/cli/settle-home.js";
import { registerDoctorCommand } from "../src/cli/doctor-command.js";
import { grantRunMistake, registerGrantCommand } from "../src/cli/grant-command.js";
import { registerFallbackCommand } from "../src/cli/opencode-fallback-command.js";
import { appArgv } from "../src/cli/app-argv.js";

const program = new Command();
program
  .name("hundredfold")
  .description(`${PRODUCT_NAME} - lightweight AI gateway daemon`)
  .version(productBanner(pkg.version))
  .option("-i, --instance <name>", "Target a specific instance (default: hundredfold)");

/** A `--json` answer is all there is on stdout. Imported when called: the logger reads the home's paths, settled by then. */
async function keepStdoutForJson(command: Command): Promise<void> {
  if (command.opts().json) (await import("../src/shared/logger.js")).logToStderr();
}

/** The container's service start is marked for one `setup` or `start`, not for what they run. */
function spendContainerStartMark(command: string): void {
  if (
    process.env.HUNDREDFOLD_CONTAINER === "1"
    && process.env._HUNDREDFOLD_CONTAINER_SERVICE_START === "1"
    && (command === "setup" || command === "start")
  ) {
    delete process.env._HUNDREDFOLD_CONTAINER_SERVICE_START;
  }
}

// Pre-parse to set HUNDREDFOLD_HOME before any module imports resolve paths
program.hook("preAction", async (thisCommand, actionCommand) => {
  // `grant` reads no instance home, and hands its environment on to the work untouched.
  if (actionCommand.parent?.name() === "grant") return;
  const opts = thisCommand.opts();
  const command = actionCommand.name();
  assertContainerPrimaryCommand(command, opts.instance, process.env);
  spendContainerStartMark(command);
  // Verify the native addons load on this system BEFORE any command pulls one in,
  // so a binary that does not fit prints one clear instruction instead of a
  // cryptic boot crash. Runs for real commands only (not --version/--help).
  assertNativeRuntime();
  dropInheritedBinding(process.env);
  if (opts.instance) {
    retargetInstanceEnv({
      home: resolveInstanceHome(opts.instance, loadInstances(), os.homedir()),
      instance: opts.instance,
    });
  }
  // A home an older build created moves to this build's name (once, with its transcripts and stage
  // directories) before any command reads it.
  await settleHomeForCommand(command);
  await keepStdoutForJson(actionCommand);
  // A remote session's staged home leads to the gateway's live data: refuse the
  // commands that would start, stop, migrate or snapshot it from here.
  const commandPath: string[] = [];
  for (let c: Command | null = actionCommand; c && c !== program; c = c.parent) commandPath.unshift(c.name());
  try {
    assertCommandAllowedInHome(commandPath, resolveHundredfoldHome());
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
});

program
  .command("setup")
  .description(`Initialize ${PRODUCT_NAME} and install dependencies`)
  .option("--force", "Delete existing home dir and reinitialize from scratch")
  .option("-p, --port <port>", "Gateway port to record in this home's config.yaml", parsePortOption)
  .option("--team <id>", "Add a ready-made team: software-team")
  .action(async (opts) => {
    const { runSetup } = await import("../src/cli/setup.js");
    await runSetup(opts);
  });

program
  .command("start")
  .description("Start the gateway daemon")
  .option("--daemon", "Run in background, and return once the dashboard answers")
  .option("--no-wait", "With --daemon, return at once: for a service or script that does its own waiting")
  .option("-p, --port <port>", "Override the gateway port from config")
  .option("--take-port", "Take over a port owned by another Hundredfold instance")
  .option("--if-stopped", "Run in background without waiting, and do nothing if the gateway is already running or starting")
  .action(async (opts) => {
    const { runStart } = await import("../src/cli/start.js");
    await runStart({ daemon: opts.daemon, wait: opts.wait, port: opts.port ? parseInt(opts.port, 10) : undefined, takePort: opts.takePort, ifStopped: opts.ifStopped });
  });

program
  .command("stop")
  .description("Stop the gateway daemon")
  .option("-p, --port <port>", "Port to kill the process on (default: from config or 7777)")
  .option("--take-port", "Stop a process on the target port even when it belongs to another Hundredfold instance")
  .action(async (opts: { port?: string; takePort?: boolean }) => {
    const { runStop } = await import("../src/cli/stop.js");
    await runStop(opts.port ? parseInt(opts.port, 10) : undefined, { takePort: opts.takePort });
  });

program
  .command("restart")
  .description("Restart the gateway (detached — safe to run from inside a session)")
  .option("--take-port", "Take over a port owned by another Hundredfold instance")
  .action(async (opts: { takePort?: boolean }) => {
    const { runRestart } = await import("../src/cli/restart.js");
    await runRestart({ takePort: opts.takePort });
  });

program
  .command("status")
  .description("Show gateway status")
  .action(async () => {
    const { runStatus } = await import("../src/cli/status.js");
    await runStatus();
  });

program
  .command("pair")
  .description("Create a one-time code for pairing another browser")
  .option("--json", "Print raw JSON")
  .action(async (opts: { json?: boolean }) => {
    const { runPair } = await import("../src/cli/pair.js");
    await runPair(opts);
  });

program
  .command("unpair [deviceId]")
  .description("List paired browsers or unpair one by id")
  .option("--json", "Print raw JSON")
  .action(async (deviceId: string | undefined, opts: { json?: boolean }) => {
    const { runUnpair } = await import("../src/cli/pair.js");
    await runUnpair(deviceId, opts);
  });

const memory = program.command("memory").description("The operator's commands for agent memory");
memory.command("adopt <file.jsonl>").description("Adopt an existing memory bank, one entry a line, into a store")
  .requiredOption("--namespace <key>", "The bank's own key on the memory server")
  .option("--store <store>", "The store to adopt into", "company")
  .option("--dry-run", "Say what would happen, and change nothing")
  .action(async (file: string, opts: { namespace: string; store: string; dryRun?: boolean }) => {
    const { runMemoryAdopt } = await import("../src/cli/memory.js");
    await runMemoryAdopt(file, opts);
  });
memory.command("reindex").description("Put entries into the memory server again, after it lost its data")
  .option("--store <store>", "One store; every store without it")
  .action(async (opts: { store?: string }) => {
    const { runMemoryReindex } = await import("../src/cli/memory.js");
    await runMemoryReindex(opts);
  });

const operatorAccount = program.command("operator-account").description("Show or change which account is the operator's, from the gateway's machine");
const operatorAccountAction = (run: () => void | Promise<void>) => async () => {
  try {
    await run();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
};
operatorAccount.command("show").description("Show the operator's account, who chose it and when, and what was done to it")
  .option("--json", "Print raw JSON")
  .action(async (opts: { json?: boolean }) => operatorAccountAction(async () => (await import("../src/cli/operator-account.js")).runOperatorAccountShow(opts))());
operatorAccount.command("set <email>").description("Make an owner account the operator's, and confirm it where sign-in is on")
  .option("--yes", "Go ahead after the list of what closes without asking")
  .action(async (email: string, opts: { yes?: boolean }) => operatorAccountAction(async () => (await import("../src/cli/operator-account.js")).runOperatorAccountSet(email, opts))());
operatorAccount.command("unset").description("Share everything personal with every owner account again")
  .option("--yes", "Go ahead without asking")
  .action(async (opts: { yes?: boolean }) => operatorAccountAction(async () => (await import("../src/cli/operator-account.js")).runOperatorAccountUnset(opts))());
operatorAccount.command("recover [email]").description("Get the operator's account back in: make it an active owner again and print a one-time sign-in link")
  .option("--yes", "Go ahead without asking")
  .action(async (email: string | undefined, opts: { yes?: boolean }) => operatorAccountAction(async () => (await import("../src/cli/operator-account.js")).runOperatorAccountRecover(email, opts))());

program
  .command("limits")
  .description("Show engine rate limits, quota windows, and model capabilities")
  .option("-e, --engine <name>", "Only show one engine")
  .option("--json", "Print raw JSON")
  .option("--clear <key>", "Clear an engine's recorded limit (claude, claude:<profile> with a name from engines.claude.accounts, or a health key) after a reset the readout cannot see, instead of showing limits")
  .action(async (opts: { engine?: string; json?: boolean; clear?: string }) => {
    const { runLimits } = await import("../src/cli/limits.js");
    await runLimits(opts);
  });

program
  .command("ming-server")
  .description("Run the Ming speech server for voice mode, on a Linux machine with an NVIDIA card (installs it the first time)")
  .option("--host <address>", "Address to listen on; 0.0.0.0 to serve other machines (there is no key)", "127.0.0.1")
  .option("-p, --port <port>", "Port to listen on", "8791")
  .option("--dir <path>", "Where Ming is installed (default: models/ming in the instance home)")
  .action(async (opts: { host: string; port: string; dir?: string }) => {
    const { runMingServer } = await import("../src/cli/ming-server.js");
    process.exitCode = await runMingServer(opts);
  });

program
  .command("create <name>")
  .description("Create a new Hundredfold instance")
  .option("-p, --port <port>", "Set gateway port (auto-assigned if omitted)")
  .action(async (name: string, opts: { port?: string }) => {
    const { runCreate } = await import("../src/cli/create.js");
    await runCreate(name, opts.port ? parseInt(opts.port, 10) : undefined);
  });

program
  .command("list")
  .description("List all Hundredfold instances")
  .action(async () => {
    const { runList } = await import("../src/cli/list.js");
    await runList();
  });

program
  .command("remove <name>")
  .description("Remove a Hundredfold instance from the registry")
  .option("--force", "Also delete the instance home directory")
  .action(async (name: string, opts: { force?: boolean }) => {
    const { runRemove } = await import("../src/cli/remove.js");
    await runRemove(name, opts);
  });

program
  .command("nuke [name]")
  .description("Permanently delete a Hundredfold instance and all its data")
  .action(async (name?: string) => {
    const { runNuke } = await import("../src/cli/nuke.js");
    await runNuke(name);
  });

program
  .command("migrate")
  .description("Sync the skills Hundredfold ships into this instance and report what changed")
  .action(async () => {
    const { runMigrate } = await import("../src/cli/migrate.js");
    await runMigrate();
  });

registerDoctorCommand(program);
registerGrantCommand(program);
registerFallbackCommand(program);

// Remote-execution subcommands (hundredfold remote status|wake).
// An operator affordance only — a turn wakes and verifies its own remote host,
// so nothing here is on the path a session depends on.
{
  const remoteCmd = program
    .command("remote")
    .description("Inspect and wake hosts that run remote agents");

  remoteCmd
    .command("status [agent]")
    .description("Report what a turn would find on each remote host (never wakes one)")
    .action(async (employee?: string) => {
      const { remoteStatus } = await import("../src/cli/remote.js");
      await remoteStatus(employee);
    });

  remoteCmd
    .command("wake [agent]")
    .description("Bring a remote host up and wait for it, without queueing work")
    .action(async (employee?: string) => {
      const { remoteWake } = await import("../src/cli/remote.js");
      await remoteWake(employee);
    });
}

// Skills subcommands (hundredfold skills find|add|remove|list|update|restore)
{
  const skillsCmd = program
    .command("skills")
    .description("Manage skills from the skills.sh registry");

  skillsCmd
    .command("find [query]")
    .description("Search the skills.sh registry")
    .action(async (query?: string) => {
      const { skillsFind } = await import("../src/cli/skills.js");
      skillsFind(query);
    });

  skillsCmd
    .command("add <package>")
    .description("Install a skill from skills.sh")
    .action(async (pkg: string) => {
      const { skillsAdd } = await import("../src/cli/skills.js");
      skillsAdd(pkg);
    });

  skillsCmd
    .command("remove <name>")
    .description("Remove a skill from this instance")
    .action(async (name: string) => {
      const { skillsRemove } = await import("../src/cli/skills.js");
      skillsRemove(name);
    });

  skillsCmd
    .command("list")
    .description("List installed skills")
    .action(async () => {
      const { skillsList } = await import("../src/cli/skills.js");
      skillsList();
    });

  skillsCmd
    .command("update")
    .description("Re-install all skills to get latest versions")
    .action(async () => {
      const { skillsUpdate } = await import("../src/cli/skills.js");
      skillsUpdate();
    });

  skillsCmd
    .command("restore")
    .description("Install all skills listed in skills.json")
    .action(async () => {
      const { skillsRestore } = await import("../src/cli/skills.js");
      skillsRestore();
    });
}

// Custom apps (hundredfold app list|check|enable|disable|<id> ...). `appArgv` hands it every word after `app`.
program
  .command("app")
  .description("List, check, enable and call custom apps")
  .argument("[args...]", "See `hundredfold app help`")
  .action(async (args: string[]) => {
    const { runApp } = await import("../src/cli/app.js");
    process.exitCode = await runApp(args);
  });

// Backup subcommands (hundredfold backup run|list|verify|restore)
const withJson = (command: Command) => command.option("--json", "Print raw JSON");
const backupAction = (name: string) => async (...received: unknown[]) => {
  const command = received.pop() as Command;
  const handlers = await import("../src/cli/backup.js") as unknown as Record<string, (...args: unknown[]) => unknown>;
  await handlers[name]!(...received, command.opts());
};
const backup = program.command("backup").description("Snapshot and restore instance homes");
withJson(backup.command("run").description("Snapshot every registered instance home, then prune")
  .option("--root <dir>", "Where snapshots are written")
  .option("--retention-days <days>", "Days of snapshots to keep")
  .option("--max-total-gb <gb>", "Total size cap across every home")
  .option("--without-calendar-secrets", "Leave the calendar's Google tokens out; a restore must connect Google again"))
  .action(backupAction("runBackup"));
withJson(backup.command("list").description("List the snapshots on disk").option("--root <dir>", "Where snapshots are written"))
  .action(backupAction("runBackupList"));
withJson(backup.command("verify <snapshot>").description("Re-hash a snapshot against its manifest"))
  .action(backupAction("runBackupVerify"));
withJson(backup.command("restore <snapshot>").description("Rebuild a home from a snapshot")
  .requiredOption("--home <dir>", "Directory to rebuild")
  .option("--force", "Restore over a home that is not empty")).action(backupAction("runBackupRestore"));

export function buildProgram(): Command { return program; }
export function isDirectExecution(moduleUrl: string, argvPath: string | undefined): boolean {
  if (!argvPath) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argvPath);
  } catch {
    return false;
  }
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  const mistake = grantRunMistake(process.argv);
  if (mistake) {
    console.error(`hundredfold grant: ${mistake}`);
    process.exitCode = 2;
  } else {
    await program.parseAsync(appArgv(process.argv));
  }
}
