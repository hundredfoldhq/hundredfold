import { ENGINE_NAMES, engineBinaries, engineInstallHint, type EngineName } from "../shared/models.js";
import type { SetupReport } from "./setup-port.js";

/** How to sign in to each engine's CLI. A CLI that answers `--version` may still be signed out. */
const SIGN_IN: Record<EngineName, string> = {
  claude: "run `claude` once and use /login",
  codex: "run `codex` once and sign in",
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
}

/** Look for every engine Hundredfold can run, say what was found, and return the installed ones. */
export function reportEngines(probe: EngineProbe, report: SetupReport): EngineName[] {
  const bins = engineBinaries();
  const installed: EngineName[] = [];
  for (const name of ENGINE_NAMES) {
    const found = probe.whichBin(bins[name]);
    if (!found) continue;
    installed.push(name);
    const version = probe.version(found);
    if (version) report.ok(`${name}: ${version.split("\n")[0]} (${found})`);
    else report.warn(`${name}: found at ${found}, but \`${bins[name]} --version\` failed`);
  }
  const missing = ENGINE_NAMES.filter((name) => !installed.includes(name));
  if (installed.length === 0) reportNoEngine(missing, report);
  else reportSignIn(installed, missing, report);
  return installed;
}

function reportNoEngine(missing: EngineName[], report: SetupReport): void {
  report.warn("No AI engine CLI found. The gateway will start, but no agent can run until you install and sign in to one of these:");
  for (const name of missing) report.info(`${name}: ${engineInstallHint(name)}`);
}

function reportSignIn(installed: EngineName[], missing: EngineName[], report: SetupReport): void {
  if (missing.length > 0) report.info(`Also supported, not installed: ${missing.join(", ")}`);
  report.warn("Installed does not mean signed in, and an engine that is signed out fails on its first message. If you have not used it yet:");
  for (const name of installed) report.info(`${name}: ${SIGN_IN[name]}`);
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
