import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import yaml from "js-yaml";
import { CONFIG_PATH } from "./paths.js";
import { ConfigDocumentError, rewriteConfigText, writeConfigFile } from "./config-document.js";
import { parseConfigYaml } from "./config-yaml.js";
import { applyLegacyFallbackMigration, validateEngineFallbackChains, validateEngineFallbackModelMaps } from "./engine-fallback.js";
import { validateClaudeAccounts } from "./claude-accounts-config.js";
import { warnDuplicates, type DuplicateTolerance } from "./fallback-chain-load.js";
import { opencodeSubscriptionProblems, opencodeUsageLimitsProblems } from "./opencode-usage-limits-config.js";
import { validateOpencodeAccounts, stagedOpencodeAccounts } from "./opencode-accounts-config.js";
import { configEnvReferences } from "./config-env-references.js";
import { setOpencodeAccountKeyEnv, setVoiceKeyEnv } from "./child-env.js";
import { rememberOpencodeAccounts } from "./opencode-subscription.js";
import { autoCompactProblems } from "./auto-compact-config.js";
import { contextConfigProblems } from "./context-config.js";
import { voiceKeyEnvNames, warnAboutVoiceProblems } from "./voice-config.js";
import { titleKeyEnvNames } from "./session-titles-config.js";
import { sessionFallbackConfigProblems } from "./session-fallback-config.js";
import type { HundredfoldConfig } from "./types.js";
import { todoRecoveryProblems } from "./todo-recovery-config.js";
import { todoDepartmentsProblems } from "./todo-departments-config.js";
import { calendarConfigProblems, calendarSecretEnvNames } from "./calendar-config.js";
import { remoteMcpProblems } from "./remote-mcp-config.js";
import { proxyTrustProblems } from "./proxy-trust-config.js";
import { warnAboutHookProblems } from "./board-hooks-config.js";
import { nameAliases } from "./codename.js";

type ClaudeEngineConfig = HundredfoldConfig["engines"]["claude"];

const DEFAULT_MAX_LIVE_PTYS = 8;

export function normalizeClaudeEngineConfig(raw: ClaudeEngineConfig): Required<Pick<ClaudeEngineConfig, "maxLivePtys">> & ClaudeEngineConfig {
  return {
    ...raw,
    maxLivePtys: raw.maxLivePtys ?? DEFAULT_MAX_LIVE_PTYS,
  };
}

/** The sections the gateway reads without asking whether they are there. A config may leave them out. */
const SECTIONS_FILLED_IN = ["gateway", "connectors", "logging"] as const;

/** Give each of those sections an empty mapping when config.yaml has none, so every default applies. */
function fillMissingSections(config: HundredfoldConfig): void {
  const sections = config as unknown as Record<string, unknown>;
  for (const section of SECTIONS_FILLED_IN) sections[section] ??= {};
}

/**
 * Shape validation for a config.yaml document, on the way in at startup and on
 * the way out of PUT /api/config. Returns a list of problems (empty = valid).
 * Near-minimal: the fields whose absence/wrong type would crash the gateway at
 * startup, plus the engine fallback chains — a chain naming an engine that does
 * not exist would otherwise fail silently, by never firing. Everything else is
 * left to downstream defaults. On the write path that line is exactly right — it
 * accepts everything the loader accepts, and nothing that would leave the
 * operator with a config.yaml the gateway can no longer boot from.
 */
export function validateConfigShape(config: unknown, options: { tolerateDuplicates?: DuplicateTolerance } = {}): string[] {
  if (config === null || config === undefined) {
    return ["file is empty or parsed to null — expected a YAML mapping"];
  }
  if (typeof config !== "object" || Array.isArray(config)) {
    return [`expected a YAML mapping, got ${Array.isArray(config) ? "an array" : typeof config}`];
  }

  const problems: string[] = [];
  const c = config as Record<string, any>;

  problems.push(...contextConfigProblems(c.context), ...sessionFallbackConfigProblems(c.sessions), ...validateKnowledgeShape(c.knowledge));
  problems.push(...calendarConfigProblems(c.calendar));

  if (c.gateway !== undefined) {
    if (typeof c.gateway !== "object" || c.gateway === null || Array.isArray(c.gateway)) {
      problems.push("gateway must be a mapping");
    } else {
      if (c.gateway.port !== undefined && typeof c.gateway.port !== "number") {
        problems.push(`gateway.port must be a number (got ${typeof c.gateway.port})`);
      }
      if (c.gateway.host !== undefined && typeof c.gateway.host !== "string") {
        problems.push(`gateway.host must be a string (got ${typeof c.gateway.host})`);
      }
      if (c.gateway.notesEnabled !== undefined && typeof c.gateway.notesEnabled !== "boolean") {
        problems.push(`gateway.notesEnabled must be a boolean (got ${typeof c.gateway.notesEnabled})`);
      }
      if (c.gateway.allowFileCustomPaths !== undefined && typeof c.gateway.allowFileCustomPaths !== "boolean") {
        problems.push(`gateway.allowFileCustomPaths must be a boolean (got ${typeof c.gateway.allowFileCustomPaths})`);
      }
      if (c.gateway.allowFileOpen !== undefined && typeof c.gateway.allowFileOpen !== "boolean") {
        problems.push(`gateway.allowFileOpen must be a boolean (got ${typeof c.gateway.allowFileOpen})`);
      }
      // An empty value (`authRequired:`) reads as a missing key, which leaves sign-in on.
      if (![undefined, null, "", true, false].includes(c.gateway.authRequired)) {
        problems.push(`gateway.authRequired must be a boolean (got ${typeof c.gateway.authRequired})`);
      }
      if (![undefined, null, "", true, false].includes(c.gateway.authDisabled)) {
        problems.push(`gateway.authDisabled must be a boolean (got ${typeof c.gateway.authDisabled})`);
      }
      if (c.gateway.insecureAllowUnauthenticatedNetwork !== undefined && typeof c.gateway.insecureAllowUnauthenticatedNetwork !== "boolean") {
        problems.push(`gateway.insecureAllowUnauthenticatedNetwork must be a boolean (got ${typeof c.gateway.insecureAllowUnauthenticatedNetwork})`);
      }
      if (c.gateway.resumeInterruptedSessions !== undefined && typeof c.gateway.resumeInterruptedSessions !== "boolean") {
        problems.push(`gateway.resumeInterruptedSessions must be a boolean (got ${typeof c.gateway.resumeInterruptedSessions})`);
      }
      if (c.gateway.todoDefaultSprint !== undefined && typeof c.gateway.todoDefaultSprint !== "boolean") {
        problems.push(`gateway.todoDefaultSprint must be a boolean (got ${typeof c.gateway.todoDefaultSprint})`);
      }
      problems.push(...proxyTrustProblems(c.gateway));
      problems.push(...todoRecoveryProblems(c.gateway.todoRecovery));
      problems.push(...todoDepartmentsProblems(c.gateway.todoDepartments));
      problems.push(...remoteMcpProblems(c.gateway.remoteMcp));
    }
  }

  if (typeof c.engines !== "object" || c.engines === null || Array.isArray(c.engines)) {
    problems.push("engines must be a mapping with at least an engines.claude entry");
  } else {
    if (c.engines.default !== undefined && typeof c.engines.default !== "string") {
      problems.push("engines.default must be a string");
    }
    if (typeof c.engines.claude !== "object" || c.engines.claude === null || Array.isArray(c.engines.claude)) {
      problems.push("engines.claude must be a mapping");
    }
    problems.push(...validateEngineFallbackChains(c.engines, options.tolerateDuplicates), ...validateClaudeAccounts(c.engines, undefined, options.tolerateDuplicates));
    problems.push(...validateEngineFallbackModelMaps(c.engines));
    problems.push(...opencodeUsageLimitsProblems(c.engines), ...opencodeSubscriptionProblems(c.engines), ...validateOpencodeAccounts(c.engines, configEnvReferences(c)), ...autoCompactProblems(c.engines));
  }

  // `voice` is deliberately not checked here: its problems keep voice off, they do not fail the config (FR-025).
  // `realtime` is a retired block and is not checked either: it is accepted whatever it holds.

  return problems;
}

function validateKnowledgeShape(knowledge: unknown): string[] {
  if (knowledge === undefined || knowledge === null) return [];
  if (typeof knowledge !== "object" || Array.isArray(knowledge)) return ["knowledge must be a mapping"];
  const problems: string[] = [];
  for (const key of ["guidance", "missHint"] as const) {
    const value = (knowledge as Record<string, unknown>)[key];
    if (value !== undefined && typeof value !== "string") {
      problems.push(`knowledge.${key} must be a string (got ${typeof value})`);
    }
  }
  return problems;
}

export function loadConfig(): HundredfoldConfig {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(
      `Hundredfold config not found at ${CONFIG_PATH}. Run "hundredfold setup" first.`
    );
  }
  const config = parseConfig(fs.readFileSync(CONFIG_PATH, "utf-8"));
  warnAboutHookProblems(config.hooks);
  warnAboutVoiceProblems(config.voice);
  warnAboutRemovedEngineBlocks(config);
  // Every other process the gateway starts drops these variables (child-env.ts).
  setOpencodeAccountKeyEnv(stagedOpencodeAccounts(config).map((account) => account.keyEnv!));
  rememberOpencodeAccounts(config);
  // Likewise the voice provider keys, the calendar's OAuth secret and the chat titles' API key: the gateway resolves
  // them itself (voiceKeyEnvironment), no child gets them.
  setVoiceKeyEnv([...voiceKeyEnvNames(config.voice), ...calendarSecretEnvNames(config.calendar), ...titleKeyEnvNames(config.sessions)]);
  return config;
}

/**
 * The text of a config.yaml as the gateway would load it, or a throw saying why it would not.
 * It changes nothing in this process, so a read may describe a file the gateway has not reloaded yet.
 */
export function parseConfig(raw: string): HundredfoldConfig {
  let parsed: unknown;
  try {
    parsed = parseConfigYaml(raw);
  } catch (err) {
    throw new Error(`Invalid YAML in ${CONFIG_PATH}: ${(err as Error).message}`);
  }
  const problems = validateConfigShape(parsed, { tolerateDuplicates: warnDuplicates() });
  if (problems.length > 0) {
    throw new Error(
      `Invalid config at ${CONFIG_PATH}:\n  - ${problems.join("\n  - ")}`
    );
  }
  const config = parsed as HundredfoldConfig;
  fillMissingSections(config);
  config.engines.claude = normalizeClaudeEngineConfig(config.engines.claude);
  applyLegacyFallbackMigration(config);
  applyGatewayEnvOverrides(config);
  return config;
}

// Warn once per removed engine block: loadConfig() runs again on every config
// hot-reload, so one stale block would otherwise repeat through the gateway lifetime.
const warnedRemovedEngineBlocks = new Set<string>();

/**
 * A block for an engine this build no longer ships is ignored, not fatal: the
 * engine is simply not registered, so nothing reads the block. The operator still
 * deserves one line telling them it is dead weight and where it is.
 */
function warnAboutRemovedEngineBlocks(config: HundredfoldConfig): void {
  const engines = config.engines as unknown as Record<string, unknown>;
  if (engines.freebuff === undefined || warnedRemovedEngineBlocks.has("freebuff")) return;
  warnedRemovedEngineBlocks.add("freebuff");
  console.warn("Ignoring engines.freebuff in config.yaml: the Freebuff engine was removed in 0.34.0. Delete the block.");
}

/** The gateway keys HUNDREDFOLD_HOST/HUNDREDFOLD_PORT may name. */
export interface GatewayBinding {
  host?: string;
  port?: number;
}

// Warn once per bad value: gatewayEnvOverrides() is reached from loadConfig(), which
// polling paths call repeatedly (waitForPortFree every 200ms, reloadConfig on every
// write), so one typo otherwise floods the boot log.
const warnedPortValues = new Set<string>();

/**
 * The binding the environment names. A container has to bind 0.0.0.0 — its own loopback is
 * not the published port — but that is a fact about this process, not a choice the user
 * recorded, and config.yaml outlives it on a volume. saveConfigAtomic keeps it out.
 */
export function gatewayEnvOverrides(env: NodeJS.ProcessEnv = process.env): GatewayBinding {
  const overrides: GatewayBinding = {};

  const host = env.HUNDREDFOLD_HOST?.trim();
  if (host) overrides.host = host;

  const rawPort = env.HUNDREDFOLD_PORT?.trim();
  if (rawPort) {
    const port = Number(rawPort);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      overrides.port = port;
    } else if (!warnedPortValues.has(rawPort)) {
      warnedPortValues.add(rawPort);
      console.warn(`Ignoring HUNDREDFOLD_PORT=${JSON.stringify(rawPort)}: not a valid port number.`);
    }
  }

  return overrides;
}

/** Resolve the environment's binding onto a loaded config, in place. */
export function applyGatewayEnvOverrides(config: HundredfoldConfig, env: NodeJS.ProcessEnv = process.env): void {
  const overrides = gatewayEnvOverrides(env);
  if (Object.keys(overrides).length === 0) return;
  config.gateway = { ...config.gateway, ...overrides };
}

/** The binding config.yaml itself records, ignoring the environment. Only well-typed
 *  values are returned, so a hand-broken file cannot be written back verbatim. */
export function gatewayFileBinding(configPath = CONFIG_PATH): GatewayBinding {
  try {
    const parsed = parseConfigYaml(fs.readFileSync(configPath, "utf-8")) as { gateway?: unknown } | null;
    const gateway = parsed?.gateway;
    if (!gateway || typeof gateway !== "object" || Array.isArray(gateway)) return {};
    const { host, port } = gateway as { host?: unknown; port?: unknown };
    return {
      ...(typeof host === "string" && host.trim() ? { host } : {}),
      ...(typeof port === "number" && Number.isInteger(port) ? { port } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Replace any gateway value that came from HUNDREDFOLD_HOST/HUNDREDFOLD_PORT with what config.yaml
 * holds, so no writer can persist this process's binding. A value that differs from the
 * environment's is a deliberate edit and is left alone.
 */
export function withoutGatewayEnvValues<T>(
  config: T,
  opts: { env?: NodeJS.ProcessEnv; file?: GatewayBinding } = {},
): T {
  if (!config || typeof config !== "object" || Array.isArray(config)) return config;
  const current = (config as { gateway?: unknown }).gateway;
  if (!current || typeof current !== "object" || Array.isArray(current)) return config;

  const overrides = gatewayEnvOverrides(opts.env);
  const keys = (Object.keys(overrides) as (keyof GatewayBinding)[])
    .filter((key) => (current as Record<string, unknown>)[key] === overrides[key]);
  if (keys.length === 0) return config;

  const onFile = opts.file ?? gatewayFileBinding();
  const gateway = { ...(current as Record<string, unknown>) };
  for (const key of keys) {
    if (onFile[key] === undefined) delete gateway[key];
    else gateway[key] = onFile[key];
  }
  return { ...config, gateway };
}

/**
 * The top-level keys a config write may carry. A key `HundredfoldConfig` declares but this
 * omits cannot be saved back, so alignment is the compiler's job: `Record<keyof
 * HundredfoldConfig, true>` fails the build both ways, on a missing key and an excess one.
 */
const CONFIG_TOP_LEVEL_KEY_SET: Record<keyof HundredfoldConfig, true> = {
  hundredfold: true, gateway: true, engines: true, models: true, connectors: true,
  logging: true, mcp: true, plugins: true, budgets: true, sessions: true,
  cron: true, notifications: true, workflows: true, portal: true, context: true, knowledge: true,
  stt: true, talk: true, realtime: true, voice: true, remote: true, terminal: true, hooks: true, calendar: true,
};
export const CONFIG_TOP_LEVEL_KEYS = [...new Set([...Object.keys(CONFIG_TOP_LEVEL_KEY_SET), ...nameAliases((n) => n.codename)])]; // the instance block under either codename: a save must not drop an older file's

/**
 * Take out what `parseConfig` adds to a loaded config that config.yaml does not hold, so that a
 * save built from a loaded config writes only what somebody chose: the sections it fills in, the
 * default PTY cap, and the chain it derives from the legacy fallback pair. A key the file holds
 * with nothing in it (`logging:` over commented-out lines) keeps holding nothing.
 */
export function withoutLoadedDefaults<T>(config: T, onFile: unknown): T {
  if (!isRecord(config) || !isRecord(onFile)) return config;
  const next: Record<string, unknown> = { ...config };
  for (const section of SECTIONS_FILLED_IN) {
    const value = next[section];
    if (isRecord(value) && Object.keys(value).length === 0) asOnFile(next, onFile, section);
  }
  const engines = next.engines;
  if (!isRecord(engines) || !isRecord(engines.claude)) return next as T;
  const stored = isRecord(onFile.engines) && isRecord(onFile.engines.claude) ? onFile.engines.claude : {};
  const claude: Record<string, unknown> = { ...engines.claude };
  if (claude.maxLivePtys === DEFAULT_MAX_LIVE_PTYS && stored.maxLivePtys == null) asOnFile(claude, stored, "maxLivePtys");
  if (stored.fallback === undefined && isDerivedChain(claude.fallback, next.sessions as HundredfoldConfig["sessions"])) delete claude.fallback;
  return { ...next, engines: { ...engines, claude } } as T;
}

/** Give `key` back what the file has for a key that holds nothing: the empty key itself, or no key. */
function asOnFile(target: Record<string, unknown>, onFile: Record<string, unknown>, key: string): void {
  if (onFile[key] === null) target[key] = null;
  else if (onFile[key] === undefined) delete target[key];
}

/** Whether this is the chain the loader makes of the legacy fallback pair. */
function isDerivedChain(chain: unknown, sessions: HundredfoldConfig["sessions"]): boolean {
  return sessions?.rateLimitStrategy === "fallback" && isDeepStrictEqual(chain, [sessions.fallbackEngine ?? "codex"]);
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** config.yaml as plain data, or undefined when there is no file. Throws when there is one that does not parse. */
function readOnFile(configPath: string): { raw: string; value: unknown } | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    return { raw, value: parseConfigYaml(raw) };
  } catch (err) {
    throw new ConfigDocumentError(`config.yaml is not valid YAML, so it was not overwritten: ${(err as Error).message}`);
  }
}

/**
 * Persist a whole config object to config.yaml, editing only what differs from the file so that
 * comments, key order and formatting survive (config-splice.ts). Returns the text the file then
 * holds. A file that does not parse is never overwritten.
 *
 * Every writer of a config object passes through withoutGatewayEnvValues here rather than
 * remembering to call it: the leak it prevents was found in two handlers and missed in a third.
 */
export function saveConfigAtomic(config: unknown, configPath: string = CONFIG_PATH): string {
  const onFile = readOnFile(configPath);
  const chosen = withoutLoadedDefaults(withoutGatewayEnvValues(config, { file: gatewayFileBinding(configPath) }), onFile?.value);
  const text = onFile ? rewriteConfigText(onFile.raw, chosen) : yaml.dump(chosen, { lineWidth: -1 });
  if (text !== onFile?.raw) writeConfigFile(configPath, text);
  return text;
}
