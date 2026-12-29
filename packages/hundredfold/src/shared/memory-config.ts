import { shouldRequireGatewayAuth } from "../gateway/auth.js";
import { resolveEnvVar } from "./env-ref.js";
import { logger } from "./logger.js";
import type { HundredfoldConfig } from "./config-types.js";

/** The `memory` block of config.yaml (specs/017-memory-stores/data-model.md, "Configuration"). */
export interface MemoryConfig {
  /** Off unless true. */
  enabled?: boolean;
  backend?: {
    /** The only kind today. */
    type?: "mem0";
    url?: string;
    /** Sensitive: redacted on GET /api/config, and a `${VAR}` it names is withheld from child processes. */
    apiKey?: string;
  };
}

type Settings = Pick<HundredfoldConfig, "gateway" | "memory">;

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Whether the config asks for memory, well or badly. An `enabled: "yes"` asks for it and is a problem. */
function asksForMemory(memory: unknown): boolean {
  if (memory === undefined || memory === null) return false;
  return !(isObject(memory) && (memory.enabled === undefined || memory.enabled === false));
}

function urlProblem(url: unknown): string | null {
  if (!isText(url)) return "memory.backend.url is missing";
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return "memory.backend.url must be an http or https address";
  // The address is served by the config API and written to logs, so it must carry no credential.
  return parsed.username || parsed.password ? "memory.backend.url must not carry a user name or password" : null;
}

/** The value is never echoed. */
function keyProblem(apiKey: unknown): string | null {
  if (!isText(apiKey)) return "memory.backend.apiKey is missing";
  return resolveEnvVar(apiKey) ? null : "memory.backend.apiKey names a variable that is not set";
}

function backendProblems(backend: unknown): string[] {
  const block = isObject(backend) ? backend : {};
  const type = block.type === undefined || block.type === "mem0" ? null : "memory.backend.type must be mem0";
  return [type, urlProblem(block.url), keyProblem(block.apiKey)].filter((problem): problem is string => problem !== null);
}

/** Why memory cannot run as configured. Empty when it can, and while the config does not ask for it. */
export function memoryProblems(config: Settings): string[] {
  const memory: unknown = config.memory;
  if (!asksForMemory(memory)) return [];
  if (!isObject(memory)) return ["memory must be a mapping"];
  return [
    ...(memory.enabled === true ? [] : ["memory.enabled must be a boolean"]),
    ...(shouldRequireGatewayAuth(config) ? [] : ["memory needs gateway sign-in, which gateway.authDisabled or gateway.authRequired turns off"]),
    ...backendProblems(memory.backend),
  ];
}

/** The switch every part of memory reads: asked for, and configured so that it can run. */
export function memoryOn(config: Settings): boolean {
  return asksForMemory(config.memory) && memoryProblems(config).length === 0;
}

const ENV_REFERENCE = /^\$(?:\{(.+)\}|(.+))$/;

/**
 * The variable the backend's key is read from, when config names one instead of holding it. Named whether or not
 * memory is on: the key opens every store, so a session must not inherit it while memory is switched off either.
 */
export function memoryKeyEnvNames(memory: unknown): string[] {
  const backend = isObject(memory) ? memory.backend : undefined;
  const apiKey = isObject(backend) ? backend.apiKey : undefined;
  const match = typeof apiKey === "string" ? ENV_REFERENCE.exec(apiKey) : null;
  return match ? [(match[1] ?? match[2])!] : [];
}

let lastWarned = "";

/** Say why memory is off, once per set of reasons. A problem keeps memory off; it never fails the config. */
export function warnAboutMemoryProblems(config: Settings): void {
  const problems = memoryProblems(config);
  const key = problems.join("\n");
  if (key === lastWarned) return;
  lastWarned = key;
  if (problems.length > 0) logger.warn(`config memory: memory is off because of problems: ${problems.join("; ")}`);
}
