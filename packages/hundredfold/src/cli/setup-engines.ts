import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import yaml from "js-yaml";
import { claudeSignedOut, type ClaudeLaunchContext } from "../engines/claude-sign-in.js";
import { buildEngineChildEnv } from "../shared/child-env.js";
import { CLAUDE_ALTERNATE_AUTH_ENV } from "../shared/claude-cli-control.js";
import { patchConfigFile } from "../shared/config-document.js";
import { ENGINE_NAMES, engineBinaries, engineInstallHint, isKnownEngine, type EngineName } from "../shared/models.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { isInstalled } from "../shared/resolve-bin.js";
import { spawnableCommand } from "../shared/windows-spawn.js";
import type { SetupReport } from "./setup-port.js";

/** How to sign in to each engine's CLI. A CLI that answers `--version` may still be signed out. */
const SIGN_IN: Record<EngineName, string> = {
  claude: "run `claude auth login` (Hundredfold does not pass ANTHROPIC_API_KEY on to it)",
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

/**
 * Ask the CLIs that can answer. The answer comes from the CLI itself: setup never opens a credentials file. It is
 * asked with the environment and folder a session gets, not this shell's: the gateway drops an `ANTHROPIC_API_KEY`,
 * so one exported here would hide a Claude Code that is signed out for every session.
 */
export async function engineSignedIn(name: EngineName, bin: string): Promise<boolean | undefined> {
  const cwd = fs.existsSync(HUNDREDFOLD_HOME) ? HUNDREDFOLD_HOME : os.homedir();
  if (name === "claude") return !(await claudeSignedOut(bin, { env: buildEngineChildEnv(process.env, { scrubClaudeCode: true, denyExact: CLAUDE_ALTERNATE_AUTH_ENV }), cwd }));
  if (name === "codex") return !(await codexSignedOut(bin, { env: buildEngineChildEnv(process.env, { scrubClaudeCode: true, scrubCodex: true }), cwd }));
  return undefined;
}

function codexSignedOut(bin: string, launch: ClaudeLaunchContext): Promise<boolean> {
  const status = spawnableCommand(bin, ["login", "status"]);
  return new Promise((resolve) => {
    execFile(status.command, status.args, { timeout: 5_000, windowsHide: true, ...status.options, ...launch }, (_err, stdout, stderr) => {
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

type EngineConfig = { default?: string } & Record<string, { bin?: string } | undefined>;

/**
 * A home set up before any engine was installed starts on Claude, and so does its stock agent. Once another engine
 * is there and Claude is not, setting up again moves both. Each moves only when its own engine is missing, and the
 * agent only while it still has the engine and model it shipped with: anything else is the user's choice.
 */
export function replaceMissingEngine(
  { configPath, agentPath, shippedAgent }: { configPath: string; agentPath: string; shippedAgent: string },
  installed: readonly EngineName[],
  report: SetupReport,
): void {
  const engines = (readYaml(fs.readFileSync(configPath, "utf-8")) as { engines?: EngineConfig } | undefined)?.engines;
  const current = engines?.default;
  if (installed.length === 0 || !current || !isKnownEngine(current)) return;
  // One config.yaml gives its own path is not among the CLIs setup looked for by name.
  const usable = (name: EngineName) => installed.includes(name) || hasOwnBinary(name, engines[name]?.bin);

  const engine = usable(current) ? current : defaultSetupEngine(installed);
  if (engine !== current) {
    patchConfigFile(configPath, [{ path: ["engines", "default"], value: engine }]);
    report.ok(`Default engine is now ${engine}, because ${current} is not installed`);
  }
  if (!usable("claude")) moveStarterAgent(agentPath, shippedAgent, engine, report);
}

function hasOwnBinary(name: EngineName, bin: string | undefined): boolean {
  return bin !== undefined && bin !== engineBinaries()[name] && isInstalled(name, bin);
}

/** The starter agent ships on Claude. */
function moveStarterAgent(agentPath: string, shippedAgent: string, engine: EngineName, report: SetupReport): void {
  if (!fs.existsSync(agentPath)) return;
  const text = fs.readFileSync(agentPath, "utf-8");
  const target = (agent: string) => {
    const { engine: on, model } = (readYaml(agent) ?? {}) as { engine?: string; model?: string };
    return `${on}/${model}`;
  };
  if (target(text) !== target(shippedAgent)) return;
  fs.writeFileSync(agentPath, retargetStockAgent(text, engine));
  report.ok(`The starter agent now runs on ${engine}`);
}

function readYaml(text: string): unknown {
  try {
    return yaml.load(text);
  } catch {
    return undefined;
  }
}
