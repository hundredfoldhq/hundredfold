import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ResolvedMcpConfig, McpServerStdioConfig } from "../shared/types.js";
import { resolveHundredfoldHome, resolveMcpSessionCapabilityKeyFile } from "../shared/home.js";
import { mcpFlag, mcpFlagAliases, toolCallMarker, wireHeader } from "../shared/wire-names.js";
import { findBuiltinMcp } from "./builtin-name.js";
import { createPrivateFile, replacePrivateFile } from "../shared/durable-write.js";
import { KEPT_DOMAINS } from "../shared/legacy/names.js";

/** Names the toolset a hundredfold server serves in place of the company belt
 *  (toolsets.ts `toolsFor`). The gateway puts it on the server's spec; nothing
 *  the model can reach sets it. */
export const MCP_TOOLSET_ARG = mcpFlag("toolset");
export const MCP_SESSION_ID_ARG = mcpFlag("session-id");
export const MCP_HOME_ARG = mcpFlag("home");
export const MCP_GATEWAY_URL_ARG = mcpFlag("gateway-url");
/** A server launched by an earlier build reads its flags under that build's spelling, so both are recognised. */
const MCP_BOOTSTRAP_ARGS = new Set(["session-id", "home", "gateway-url"].flatMap((suffix) => mcpFlagAliases(suffix)));

/** Remove per-session bootstrap flags before writing a process-global MCP config. */
export function stripMcpBootstrapArgs(args: readonly string[] = []): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (MCP_BOOTSTRAP_ARGS.has(args[index])) {
      index += 1;
      continue;
    }
    out.push(args[index]);
  }
  return out;
}

/**
 * GRS-017a — the caller-identity seam.
 *
 * The built-in `hundredfold` MCP server is spawned per session by the engine; for the
 * gateway to know WHICH session is calling (parent auto-linkage on spawn, the
 * no-self / hop-budget guards on lateral sends, own-descendant
 * scoping on stop), the session's id rides:
 *
 *   manager.route() ── HUNDREDFOLD_SESSION_ID + HUNDREDFOLD_SESSION_CAPABILITY env on the hundredfold server spec (this module)
 *     → MCP server ctx (server.ts reads the env)
 *     → `x-hundredfold-caller-session` + `x-hundredfold-session-capability` headers on every gateway call (toolkit.ts)
 *     → the session routes read the header (api.ts)
 *
 * The session id is descriptive; the capability is the server-minted proof that
 * this particular built-in MCP process was provisioned for that session. It is
 * defense-in-depth for local, single-user Hundredfold: it prevents a prompt-injected
 * tool caller from spoofing another session's id on scoped writes. It is not an
 * internet auth boundary; the operator/global-token path remains unchanged.
 *
 * BEST-EFFORT DOES NOT MEAN FAIL-OPEN (GRS-017 codex finding 2). The MCP tools
 * always run ON BEHALF OF a session, so a tool call whose identity/capability
 * got LOST (an engine stripping env from the server) must be REFUSED for scoped
 * session operations — never routed down the no-header operator path, which is
 * genuinely unrestricted. To tell the two apart, every tool request carries
 * {@link TOOL_CALL_HEADER}: marker + bound identity → scoped session call;
 * marker WITHOUT a valid bound identity → fail closed; no marker →
 * operator/UI/internal, unchanged. The gateway side of this rule lives in
 * `gateway/session-comm-guards.ts#resolveCallerIdentity`.
 */

/** Env var carrying the calling session's id into the hundredfold MCP server process. */
export const HUNDREDFOLD_SESSION_ID_ENV = "HUNDREDFOLD_SESSION_ID";

/** Env var carrying the per-session capability into that session's hundredfold MCP server. */
export const HUNDREDFOLD_SESSION_CAPABILITY_ENV = "HUNDREDFOLD_SESSION_CAPABILITY";

// A header that proves who is asking belongs in shared/credential-headers.ts too, so that it is never written down.
/** Header carrying the calling session's id on gateway requests. */
export const CALLER_SESSION_HEADER = wireHeader("caller-session");

/** Header carrying the per-session capability on gateway requests. */
export const CALLER_SESSION_CAPABILITY_HEADER = wireHeader("session-capability");

/** Header a session's own shell or command names itself with, beside the gateway's token and without proof. It widens
 *  nothing: what it is for is said in `gateway/named-session.ts`. */
export const NAMED_SESSION_HEADER = wireHeader("session-id");

/** Header marking a gateway request as originating from a hundredfold MCP TOOL call
 *  (sent unconditionally by the toolkit's gatewayRequest). Presence is the
 *  signal; the value is documentation. */
export const TOOL_CALL_HEADER = wireHeader("tool-call");
export const TOOL_CALL_HEADER_VALUE = toolCallMarker();

/** Per-tools/call correlation authored by the built-in Session-bound MCP server. */
export const ACTIVITY_OPERATION_HEADER = wireHeader("activity-operation");
export const ACTIVITY_TOOL_HEADER = wireHeader("activity-tool");

/** The shared refusal for a tool call that lost its identity — thrown by the
 *  tool handlers (local pre-check) and returned as the routes' 403 body
 *  (substrate backstop, so even a buggy/old tool build cannot fail open). */
export const UNIDENTIFIED_TOOL_CALL_ERROR =
  "caller identity unavailable — this hundredfold MCP server was launched without HUNDREDFOLD_SESSION_ID/HUNDREDFOLD_SESSION_CAPABILITY " +
  "(the engine may be stripping it from the MCP server env), so a scoped session operation " +
  "cannot be authorized. Session tools fail closed rather than inherit the operator's " +
  "unrestricted access: fix the engine's env wiring (or launch the server with " +
  "HUNDREDFOLD_SESSION_ID and HUNDREDFOLD_SESSION_CAPABILITY), or perform the operation as the operator via the web UI / HTTP API.";

const SESSION_CAPABILITY_KEY_BYTES = 32;
const SESSION_CAPABILITY_DOMAIN = KEPT_DOMAINS.sessionCapability;
const BASE64URL_256_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function invalidKey(keyFile: string): Error {
  return new Error(`Invalid MCP session capability key at ${keyFile} (delete the file and a new one is written)`);
}

function decodeKey(raw: string, keyFile: string): Buffer {
  const encoded = raw.trim();
  if (!BASE64URL_256_PATTERN.test(encoded)) throw invalidKey(keyFile);
  const key = Buffer.from(encoded, "base64url");
  if (key.length !== SESSION_CAPABILITY_KEY_BYTES) throw invalidKey(keyFile);
  return key;
}

function readSessionCapabilityKey(keyFile: string): Buffer {
  return decodeKey(fs.readFileSync(keyFile, "utf-8"), keyFile);
}

/**
 * Where news of the key goes. The gateway hands in its logger: importing it here
 * would freeze the instance home for everything that imports this module.
 */
export type SessionKeyLog = Pick<Console, "warn" | "error">;
let keyLog: SessionKeyLog = console;

/** Nothing, or only zero bytes: what a power cut leaves of a write that never reached the disk. */
const HOLDS_NO_KEY = /^\0*$/;

/** The key file's text, or undefined when there is no file. */
function readKeyFileIfPresent(keyFile: string): string | undefined {
  try {
    return fs.readFileSync(keyFile, "utf-8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

function writeNewKey(keyFile: string, replacingEmpty: boolean): void {
  const keyDir = path.dirname(keyFile);
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(keyDir, 0o700); } catch {}

  const content = `${crypto.randomBytes(SESSION_CAPABILITY_KEY_BYTES).toString("base64url")}\n`;
  if (!replacingEmpty) {
    // False means another gateway process won the first-creation race. Its key is
    // the authority for both processes; never overwrite or silently rotate it.
    createPrivateFile(keyFile, content);
    return;
  }
  replacePrivateFile(keyFile, content);
  keyLog.warn(`The MCP session capability key at ${keyFile} was empty, as a power cut can leave it. Wrote a new one.`);
}

function ensureSessionCapabilityKey(keyFile: string): Buffer {
  const stored = readKeyFileIfPresent(keyFile);
  if (stored === undefined) writeNewKey(keyFile, false);
  else if (HOLDS_NO_KEY.test(stored)) writeNewKey(keyFile, true);
  const key = readSessionCapabilityKey(keyFile);
  fs.chmodSync(keyFile, 0o600);
  return key;
}

/**
 * Write or repair the key as the gateway starts, so that a bad one is in the log
 * before a session meets it. Never stops the start.
 */
export function prepareSessionCapabilityKey(log: SessionKeyLog, keyFile = resolveMcpSessionCapabilityKeyFile()): void {
  keyLog = log;
  try {
    ensureSessionCapabilityKey(keyFile);
  } catch (err: unknown) {
    keyLog.error(`Sessions cannot use the gateway's tools: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function deriveSessionCapability(sessionId: string, key: Buffer): Buffer {
  return crypto
    .createHmac("sha256", key)
    .update(SESSION_CAPABILITY_DOMAIN, "utf-8")
    .update(sessionId, "utf-8")
    .digest();
}

/**
 * Return the gateway-side capability for a session. The per-instance key is
 * persisted, but never propagated to engine children; only the derived,
 * session-scoped capability leaves the gateway. Determinism keeps warm/resumed
 * MCP servers valid across gateway process replacement.
 */
export function ensureSessionCapability(sessionId: string, keyFile = resolveMcpSessionCapabilityKeyFile()): string {
  if (!sessionId) throw new Error("Cannot derive an MCP session capability without a session id");
  return deriveSessionCapability(sessionId, ensureSessionCapabilityKey(keyFile)).toString("base64url");
}

/**
 * The capability for a session from a key that ALREADY exists at `keyFile`, or
 * undefined when it is absent, unreadable or malformed. Never creates the key:
 * only the gateway mints it ({@link ensureSessionCapability}). A key created
 * anywhere else is one the gateway does not hold, so whatever it signs is
 * refused — which is how a department-scoped remote session, whose stage
 * deliberately has no path to the gateway's home, lost every tool call.
 */
export function deriveExistingSessionCapability(sessionId: string, keyFile: string): string | undefined {
  if (!sessionId) return undefined;
  try {
    return deriveSessionCapability(sessionId, readSessionCapabilityKey(keyFile)).toString("base64url");
  } catch {
    return undefined;
  }
}

export function verifySessionCapability(sessionId: string, capability: string, keyFile = resolveMcpSessionCapabilityKeyFile()): boolean {
  if (!sessionId || !BASE64URL_256_PATTERN.test(capability)) return false;
  try {
    const expected = deriveSessionCapability(sessionId, readSessionCapabilityKey(keyFile));
    const candidate = Buffer.from(capability, "base64url");
    if (candidate.toString("base64url") !== capability) return false;
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch {
    // Missing, unreadable, or malformed authority state must never fall back to
    // operator access. The caller resolver treats false as unidentified-tool.
    return false;
  }
}

/**
 * Return a copy of a resolved MCP server set with the session's id and bound
 * capability added to the built-in `hundredfold` server's env. Never mutates the input
 * (the resolver's output may be shared/cached by callers). No-op when the set
 * has no stdio `hundredfold` server (gateway MCP disabled, or a URL-based custom
 * server shadowing is impossible — the name is reserved).
 */
export function attachSessionIdentity(
  resolved: ResolvedMcpConfig,
  sessionId: string,
  /** More of the session's own environment for the server: a department-scoped session's marker and roots. */
  extraEnv: Record<string, string> = {},
): ResolvedMcpConfig {
  const builtin = findBuiltinMcp(resolved.mcpServers);
  if (!builtin || !("command" in builtin.spec)) return resolved;
  const stdio = builtin.spec as McpServerStdioConfig;
  const capability = ensureSessionCapability(sessionId);
  const gatewayUrl = stdio.env?.HUNDREDFOLD_GATEWAY_URL;
  return {
    ...resolved,
    mcpServers: {
      ...resolved.mcpServers,
      [builtin.name]: {
        ...stdio,
        args: [
          ...(stdio.args ?? []),
          MCP_SESSION_ID_ARG, sessionId,
          MCP_HOME_ARG, resolveHundredfoldHome(),
          ...(gatewayUrl ? [MCP_GATEWAY_URL_ARG, gatewayUrl] : []),
        ],
        env: {
          ...(stdio.env ?? {}),
          [HUNDREDFOLD_SESSION_ID_ENV]: sessionId,
          [HUNDREDFOLD_SESSION_CAPABILITY_ENV]: capability,
          ...extraEnv,
        },
      },
    },
  };
}
