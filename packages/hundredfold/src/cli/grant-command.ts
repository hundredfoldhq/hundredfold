import type { Command } from "commander";
import { commandIndex } from "./app-argv.js";

const exit = async (status: number | Promise<number>) => {
  process.exitCode = await status;
};
const grants = () => import("../work-grants/cli.js");

/**
 * `grant run` with a command and no `--` before it. Refused before anything is parsed: the command's own options
 * would be read as ours, so that `grant run node --version` prints our version.
 */
export function grantRunLacksSeparator(argv: readonly string[]): boolean {
  const at = commandIndex(argv);
  if (argv[at] !== "grant" || argv[at + 1] !== "run") return false;
  const words = argv.slice(at + 2);
  if (words.includes("--") || words.some((word) => word === "--shell" || word.startsWith("--shell="))) return false;
  return !["-h", "--help"].includes(words[0] ?? "");
}

/** `grant run|list|cancel|check|sync`: heavy commands take turns on this machine (work grants). */
export function registerGrantCommand(program: Command): void {
  const grant = program.command("grant").description("Run heavy commands in turn, within this machine's CPU budget");
  grant
    .command("run")
    .description("Wait for a turn, run a command and exit with its status")
    .argument("[command...]", "The command and its arguments, after --")
    .option("--cpus <n>", "CPUs to ask for")
    .option("--time <duration>", "Run limit, such as 90m")
    .option("--wait <duration>", "Give up waiting for a turn sooner, such as 10m; never later than this machine's own limit")
    .option("--shell <line>", "Run one shell line instead of a command")
    .option("--auto", "Run the command as typed when this host cannot run grants")
    .action(async (words: string[], flags) => exit((await grants()).run(words, flags)));
  grant
    .command("list")
    .description("Show what is running and waiting on this machine")
    .option("--json", "Print raw JSON")
    .action(async (flags) => exit((await grants()).list(flags)));
  grant
    .command("cancel <id>")
    .description("End a waiting or running grant")
    .action(async (id: string) => exit((await grants()).cancel(id)));
  grant
    .command("check")
    .description("Show what this machine can enforce, and what is missing")
    .option("--json", "Print raw JSON")
    .action(async (flags) => exit((await grants()).check(flags)));
  grant
    .command("sync")
    .description("For the gateway: take a policy as JSON on standard input, answer with state, grants and load")
    .action(async () => exit((await grants()).sync()));
}
