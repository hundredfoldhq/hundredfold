import { execFile } from "node:child_process";
import { claudeSignedOut } from "../engines/claude-sign-in.js";
import { ENGINE_NAMES, engineBinaries, engineInstallHint, type EngineName } from "../shared/models.js";
import { spawnableCommand } from "../shared/windows-spawn.js";
import type { SetupReport } from "./setup-port.js";

/** How to sign in to each engine's CLI. A CLI that answers `--version` may still be signed out. */
const SIGN_IN: Record<EngineName, string> = {
  claude: "run `claude auth login`",
  codex: "run `codex login`",
  antigravity: "run `agy` once and sign in",
  grok: "run `grok` once, or set XAI_API_KEY",
  pi: "sign in with the Pi CLI, or configure a local model for it",
  hermes: "run `hermes` once, or configure your API key",
  opencode: "run `opencode auth login` (its free models need no sign-in)",
  musecode: "run `muse login`, or set META_API_KEY",
};

export interface EngineProbe {
  /** The CLI's path when it is installed, looked up the way the gateway does. */
  whichBin(bin: string): string | null;
  /** What `<bin> --version` prints, or null when it fails. */
  version(bin: string): string | null;
  /** Whether the engine's CLI says it is signed in; undefined for one that cannot be asked. */
  signedIn(name: EngineName, bin: string): Promise<boolean | undefined>;
}

/** Look for every engine Hundredfold can run, say what was found, and return the installed ones. */
export async function reportEngines(probe: EngineProbe, report: SetupReport): Promise<EngineName[]> {
  const bins = engineBinaries();
  const installed: EngineName[] = [];
  const unsure: EngineName[] = [];
  for (const name of ENGINE_NAMES) {
    const found = probe.whichBin(bins[name]);
    if (!found) continue;
    installed.push(name);
    const version = probe.version(found);
    if (!version) report.warn(`${name}: found at ${found}, but \`${bins[name]} --version\` failed`);
    else report.ok(`${name}: ${version.split("\n")[0]} (${found})`);
    const signedIn = await probe.signedIn(name, found);
    if (signedIn === false) report.warn(`${name}: installed but not signed in, so its first message will fail. To sign in, ${SIGN_IN[name]}`);
    else if (signedIn === undefined) unsure.push(name);
  }
  const missing = ENGINE_NAMES.filter((name) => !installed.includes(name));
  if (installed.length === 0) reportNoEngine(missing, report);
  else if (missing.length > 0) report.info(`Also supported, not installed: ${missing.join(", ")}`);
  if (unsure.length > 0) reportUnsure(unsure, report);
  return installed;
}

/** Ask the CLIs that can answer. The answer comes from the CLI itself: setup never opens a credentials file. */
export async function engineSignedIn(name: EngineName, bin: string): Promise<boolean | undefined> {
  if (name === "claude") return !(await claudeSignedOut(bin));
  if (name === "codex") return !(await codexSignedOut(bin));
  return undefined;
}

function codexSignedOut(bin: string): Promise<boolean> {
  const status = spawnableCommand(bin, ["login", "status"]);
  return new Promise((resolve) => {
    execFile(status.command, status.args, { timeout: 5_000, windowsHide: true, ...status.options }, (_err, stdout, stderr) => {
      resolve(/^not logged in/im.test(`${stdout}\n${stderr}`));
    });
  });
}

function reportNoEngine(missing: EngineName[], report: SetupReport): void {
  report.warn("No AI engine CLI found. The gateway will start, but no agent can run until you install and sign in to one of these:");
  for (const name of missing) report.info(`${name}: ${engineInstallHint(name)}`);
}

function reportUnsure(names: EngineName[], report: SetupReport): void {
  report.info("Setup cannot tell whether these are signed in, and one that is not fails on its first message. If you have not used it yet:");
  for (const name of names) report.info(`${name}: ${SIGN_IN[name]}`);
}

/** The engine a new home starts on: Claude when it is installed or nothing is, else the first one that is. */
export function defaultSetupEngine(installed: readonly EngineName[]): EngineName {
  return installed.includes("claude") ? "claude" : installed[0] ?? "claude";
}

/**
 * The stock agent names Claude and a Claude model. In a home whose engine is another one nobody could
 * start it, so it takes that engine, and that engine's own default model.
 */
export function retargetStockAgent(yaml: string, engine: EngineName): string {
  if (engine === "claude") return yaml;
  return yaml.replace(/^engine: claude\r?\n(?:model: .*\r?\n)?/m, `engine: ${engine}\n`);
}
