import type { HundredfoldConfig, SessionTitlesConfig } from "./config-types.js";

/**
 * `sessions.titles` read into effective settings. Kept apart from the title call itself (sessions/title-generation.ts)
 * because config loading needs it too: the variable `apiKey` names is taken out of the gateway's environment when the
 * config loads (config.ts, child-env.ts), so no process the gateway starts inherits a metered key.
 */

export const DEFAULT_CLAUDE_TITLE_MODEL = "claude-haiku-5-5";
export const DEFAULT_OPENROUTER_TITLE_MODEL = "anthropic/claude-haiku-5.5";
const DEFAULT_TIMEOUT_MS = 8_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 30_000;
/** `${NAME}` and nothing else: a key is never written into config.yaml, only the variable that holds it. */
const ENV_REFERENCE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

export type TitleProvider = "claude" | "openrouter";

export interface ResolvedTitleConfig {
  provider: TitleProvider;
  model: string;
  timeoutMs: number;
  /** The variable `apiKey` names. Undefined when `apiKey` is absent or is not a `${VAR}` reference. */
  apiKeyEnv?: string;
  /** `apiKey` is set but is not a `${VAR}` reference: it is ignored, never sent. */
  apiKeyIgnored?: boolean;
}

/** The effective settings, or undefined when titles are off. An unknown provider reads as off, not as a guess. */
export function resolveTitleConfig(config: Pick<HundredfoldConfig, "sessions">): ResolvedTitleConfig | undefined {
  const raw: SessionTitlesConfig = config.sessions?.titles ?? {};
  const provider = raw.provider ?? "claude";
  if (provider !== "claude" && provider !== "openrouter") return undefined;
  const fallbackModel = provider === "claude" ? DEFAULT_CLAUDE_TITLE_MODEL : DEFAULT_OPENROUTER_TITLE_MODEL;
  return { provider, model: nonEmpty(raw.model) ?? fallbackModel, timeoutMs: clampedTimeout(raw.timeoutMs), ...apiKeySetting(raw.apiKey) };
}

function apiKeySetting(apiKey: unknown): Pick<ResolvedTitleConfig, "apiKeyEnv" | "apiKeyIgnored"> {
  const name = typeof apiKey === "string" ? ENV_REFERENCE.exec(apiKey.trim())?.[1] : undefined;
  if (name) return { apiKeyEnv: name };
  return apiKey === undefined || apiKey === null || apiKey === "" ? {} : { apiKeyIgnored: true };
}

/**
 * The variable `sessions.titles.apiKey` names, for the gateway to withhold from every child it starts. Empty while
 * titles are off, so a variable an unused block names stays the operator's ordinary variable.
 */
export function titleKeyEnvNames(sessions: unknown): string[] {
  if (!isRecord(sessions)) return [];
  const name = resolveTitleConfig({ sessions } as Pick<HundredfoldConfig, "sessions">)?.apiKeyEnv;
  return name ? [name] : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function clampedTimeout(value: unknown): number {
  const timeout = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeout)));
}
