import { spawn, execFile } from "node:child_process";
import type { ModelInfo } from "./types.js";
import { CLAUDE_KEYCHAIN_SERVICE, type ClaudeProfile } from "./claude-profile.js";
import { claudeControlRequest } from "./claude-cli-control.js";
import { buildEngineChildEnv } from "./child-env.js";

export const CLAUDE_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
/** The Claude Code family aliases: each resolves to the latest model of its family. */
export const CLAUDE_ALIAS_IDS = ["opus", "sonnet", "fable", "haiku"] as const;
/** The aliases the picker features by default; Haiku is listed, but not featured. */
export const CLAUDE_FEATURED_ALIAS_IDS: readonly (typeof CLAUDE_ALIAS_IDS)[number][] = ["opus", "sonnet", "fable"];
const CLAUDE_ALIAS_LABELS: Record<(typeof CLAUDE_ALIAS_IDS)[number], string> = {
  opus: "Opus (Latest)",
  sonnet: "Sonnet (Latest)",
  fable: "Fable (Latest)",
  haiku: "Haiku (Latest)",
};

export interface ClaudeModelDiscovery {
  defaultModel?: string;
  models: ModelInfo[];
  /** The CLI reported a signed-in account when it listed the models. Absent when the list was not read from the CLI. */
  authenticated?: boolean;
  /** The concrete model each family alias resolved to when the CLI listed them, so an alias can take its target's window. */
  aliasTargets?: Record<string, string>;
}

function cleanEffortLevels(levels: readonly string[] | undefined): string[] {
  if (!levels) return [];
  return Array.from(new Set(
    levels
      .map((level) => level.trim().toLowerCase())
      .filter((level) => /^[a-z][a-z0-9_-]*$/.test(level)),
  ));
}

export function normalizeClaudeEffortLevels(levels: readonly string[] | undefined): string[] {
  const clean = cleanEffortLevels(levels);
  return clean.length > 0 ? clean : [...CLAUDE_EFFORT_LEVELS];
}

export function knownClaudeModels(pinned?: string, effortLevels?: readonly string[]): ClaudeModelDiscovery {
  const levels = normalizeClaudeEffortLevels(effortLevels);
  const models = CLAUDE_ALIAS_IDS.map((id): ModelInfo => ({
    id,
    label: CLAUDE_ALIAS_LABELS[id],
    supportsEffort: true,
    effortLevels: [...levels],
  }));
  if (pinned && !models.some((m) => m.id === pinned)) {
    models.unshift({
      id: pinned,
      label: pinned,
      supportsEffort: true,
      effortLevels: [...levels],
    });
  }
  return { defaultModel: pinned || "opus", models };
}

function labelClaudeModel(displayName: string, id: string): string {
  const trimmed = displayName.trim() || id;
  return trimmed.replace(/^Claude\s+/i, "");
}

function claudeFamily(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.toLowerCase();
  if (v === "opus" || /\bopus\b/.test(v) || /-opus-/.test(v)) return "opus";
  if (v === "sonnet" || /\bsonnet\b/.test(v) || /-sonnet-/.test(v)) return "sonnet";
  if (v === "fable" || /\bfable\b/.test(v) || /-fable-/.test(v)) return "fable";
  if (v === "haiku" || /\bhaiku\b/.test(v) || /-haiku-/.test(v)) return "haiku";
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isAliasId(value: string): value is (typeof CLAUDE_ALIAS_IDS)[number] {
  return (CLAUDE_ALIAS_IDS as readonly string[]).includes(value);
}

/** The numbers in a concrete id that are version parts, not a date: `claude-opus-4-8` is [4, 8], `claude-haiku-4-5-20251001` is [4, 5]. */
function versionParts(id: string): number[] {
  return id.split("-").filter((part) => /^\d{1,4}$/.test(part)).map(Number);
}

/** Newest first; models of the same version keep the CLI's order. */
function compareVersionsDescending(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (right[i] ?? 0) - (left[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The catalogue's models with the context window a session on each reported to the status line, where one has. An
 * alias takes its target's window first, or its own if a session reported it only under the alias. A model no session has run on
 * keeps whatever window it already had (none, from the CLI). Applied when the registry is built rather than when the
 * catalogue is read, so a window learned after discovery reaches the meter without waiting for the next discovery.
 */
export function applyClaudeContextWindows(discovery: Pick<ClaudeModelDiscovery, "models" | "aliasTargets">, windows: ReadonlyMap<string, number>): ModelInfo[] {
  if (windows.size === 0) return discovery.models;
  return discovery.models.map((model) => {
    const target = discovery.aliasTargets?.[model.id];
    const window = (target ? windows.get(target) : undefined) ?? windows.get(model.id);
    return window === undefined || window === model.contextWindow ? model : { ...model, contextWindow: window };
  });
}

function modelFromCliEntry(id: string, label: string, entry: Record<string, unknown>, fallbackEffortLevels: readonly string[] | undefined): ModelInfo {
  const reported = cleanEffortLevels(Array.isArray(entry.supportedEffortLevels)
    ? entry.supportedEffortLevels.filter((level): level is string => typeof level === "string")
    : undefined);
  if (reported.length > 0) return { id, label, supportsEffort: true, effortLevels: reported };
  // The CLI says whether the model takes an effort setting at all; only then is the CLI's own list of levels the fallback.
  if (entry.supportsEffort === true) return { id, label, supportsEffort: true, effortLevels: normalizeClaudeEffortLevels(fallbackEffortLevels) };
  return { id, label, supportsEffort: false, effortLevels: [] };
}

/**
 * Map the `initialize` reply's `models` onto the picker's catalogue: the family
 * aliases first (in the order the picker has always had, labelled with the
 * CLI's own name for what each resolves to), then every concrete model id,
 * newest first. A family the CLI does not list keeps its offline entry.
 * The CLI states no context window, and none is made up here: a model has one only if `options.contextWindows`
 * (what the CLI reported to a session on that model) names it; see {@link applyClaudeContextWindows}.
 */
export function parseClaudeCliModels(response: unknown, options: { effortLevels?: readonly string[]; contextWindows?: ReadonlyMap<string, number> } = {}): ClaudeModelDiscovery {
  const entries = isRecord(response) && Array.isArray(response.models) ? response.models.filter(isRecord) : [];

  const aliases = new Map<string, ModelInfo>();
  const concrete = new Map<string, ModelInfo>();
  const aliasTargets: Record<string, string> = {};
  for (const entry of entries) {
    const value = text(entry.value);
    const resolved = text(entry.resolvedModel);
    const label = labelClaudeModel(text(entry.displayName), resolved || value);
    if (isAliasId(value)) {
      const first = !aliases.has(value);
      if (first) aliases.set(value, modelFromCliEntry(value, label, entry, options.effortLevels));
      if (first && resolved && resolved !== value) aliasTargets[value] = resolved;
      // An alias is also the concrete model it resolves to, which a session can be pinned to.
      if (resolved.startsWith("claude-") && !concrete.has(resolved)) {
        concrete.set(resolved, modelFromCliEntry(resolved, label, entry, options.effortLevels));
      }
    } else if (value.startsWith("claude-") && !concrete.has(value)) {
      concrete.set(value, modelFromCliEntry(value, label, entry, options.effortLevels));
    }
  }

  const offline = knownClaudeModels(undefined, options.effortLevels).models;
  const models: ModelInfo[] = CLAUDE_ALIAS_IDS.map((alias) => aliases.get(alias) ?? offline.find((m) => m.id === alias)!);
  const sorted = [...concrete.values()].sort((a, b) => compareVersionsDescending(a.id, b.id));
  const discovery: ClaudeModelDiscovery = { defaultModel: "opus", models: [...models, ...sorted], aliasTargets };
  return options.contextWindows ? { ...discovery, models: applyClaudeContextWindows(discovery, options.contextWindows) } : discovery;
}

export function claudeFallbackCandidates(models: ModelInfo[], failedModel: string | undefined): string[] {
  if (!failedModel || (CLAUDE_ALIAS_IDS as readonly string[]).includes(failedModel)) return [];
  const family = claudeFamily(failedModel);
  if (!family) return [];
  const sameFamilyConcrete = models.filter((m) => m.id.startsWith("claude-") && claudeFamily(`${m.id} ${m.label}`) === family);
  const idx = sameFamilyConcrete.findIndex((m) => m.id === failedModel);
  const candidates = idx >= 0 ? sameFamilyConcrete.slice(idx + 1).map((m) => m.id) : [];
  if ((CLAUDE_ALIAS_IDS as readonly string[]).includes(family)) candidates.push(family);
  return Array.from(new Set(candidates.filter((id) => id !== failedModel)));
}

export function parseClaudeEffortLevels(helpText: string): string[] {
  const effortIndex = helpText.search(/--effort\s+<level>/i);
  if (effortIndex < 0) return [];
  const effortChunk = helpText.slice(effortIndex, effortIndex + 500);
  const match = /\(([^()]+)\)/.exec(effortChunk);
  if (!match) return [];
  return cleanEffortLevels(match[1].split(","));
}

export async function discoverClaudeEffortLevels(bin: string): Promise<string[]> {
  const output = await new Promise<string>((resolve) => {
    let out = "";
    let done = false;
    const finish = (s: string) => {
      if (done) return;
      done = true;
      resolve(s);
    };
    try {
      const proc = spawn(bin, ["--help"], { env: buildEngineChildEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
      proc.stdout.on("data", (d: Buffer) => (out += d.toString()));
      proc.stderr.on("data", (d: Buffer) => (out += d.toString()));
      let killTimer: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => {
        try { proc.kill("SIGTERM"); } catch {}
        killTimer = setTimeout(() => {
          try { proc.kill("SIGKILL"); } catch {}
        }, 1000);
        finish(out);
      }, 5000);
      proc.on("close", () => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        finish(out);
      });
      proc.on("error", () => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        finish("");
      });
    } catch {
      finish("");
    }
  });
  return parseClaudeEffortLevels(output);
}

/** Reads the macOS login Keychain entry for a Claude login. Only the credential-status check reads it, locally, to say whether a login exists and has expired; it is never sent anywhere. */
export function readMacosKeychainCredentials(service: string = CLAUDE_KEYCHAIN_SERVICE): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "security",
      ["find-generic-password", "-s", service, "-w"],
      { timeout: 3_000 },
      (err, stdout) => resolve(err ? undefined : stdout.trim() || undefined),
    );
  });
}

/** The CLI could not list its models. The reason is a fixed word, never output the CLI printed. */
export class ClaudeCatalogReadError extends Error {
  constructor(readonly reason: string) {
    super(`the Claude CLI did not list its models (${reason})`);
    this.name = "ClaudeCatalogReadError";
  }
}

/**
 * Whether the CLI reported a signed-in account. A signed-out CLI still lists the
 * family aliases, so a model list alone says nothing about the login.
 */
function cliReportsLogin(response: Record<string, unknown>): boolean {
  const account = response.account;
  return isRecord(account) && (text(account.email) !== "" || text(account.subscriptionType) !== "");
}

/**
 * The model catalogue, read from the Claude Code CLI (`initialize` over
 * stream-json) rather than from Anthropic with the login's token: the gateway
 * never holds or sends that token. Throws when the CLI cannot answer, and the
 * caller falls back to {@link knownClaudeModels}.
 */
export async function discoverClaudeModels(options: {
  bin: string;
  profile?: ClaudeProfile;
  env?: NodeJS.ProcessEnv;
  effortLevels?: readonly string[];
  timeoutMs?: number;
}): Promise<ClaudeModelDiscovery> {
  const read = await claudeControlRequest({
    bin: options.bin,
    subtype: "initialize",
    profile: options.profile,
    env: options.env,
    timeoutMs: options.timeoutMs,
  });
  if (!read.ok) throw new ClaudeCatalogReadError(read.reason);
  // A reply with no model list is no catalogue, not an offline one: the caller keeps what it has.
  if (!Array.isArray(read.response.models) || read.response.models.length === 0) return { models: [] };
  return { ...parseClaudeCliModels(read.response, { effortLevels: options.effortLevels }), authenticated: cliReportsLogin(read.response) };
}
