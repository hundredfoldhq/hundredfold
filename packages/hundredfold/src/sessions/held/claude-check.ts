import { hasMainAgentSentinel } from "../../engines/main-agent-sentinel.js";

/**
 * The check of every request a held Claude Code session sends to its model, made by the gateway's proxy before the
 * request goes on (engines/sse-pty-proxy.ts). The proxy tells the conversation's requests from the engine's small ones
 * by the mark the gateway puts in the system prompt itself.
 *
 *   with the mark     exactly the session's list of tools. One more is loose. One fewer, or none at all, is only
 *                     "missing": that is what a server that has not yet handed its tools over looks like.
 *   without the mark  one of the engine's small requests: it passes only with no tools.
 *   unreadable        refused, as loose.
 */

export type HeldRequestVerdict =
  | { ok: true }
  | { ok: false; kind: "missing" | "loose"; reason: string };

/** `/v1/messages` is the one route that runs a model; the others carry no tools to run. */
function carriesConversation(url: string | undefined): boolean {
  return (url ?? "").split("?")[0] === "/v1/messages";
}

function systemHasMark(system: unknown): boolean {
  if (typeof system === "string") return hasMainAgentSentinel(system);
  if (Array.isArray(system)) {
    return system.some((block) => typeof (block as { text?: unknown })?.text === "string" && hasMainAgentSentinel((block as { text: string }).text));
  }
  return false;
}

/** The tool names of a request, or undefined when the list cannot be read. */
function toolNames(tools: unknown): string[] | undefined {
  if (tools === undefined || tools === null) return [];
  if (!Array.isArray(tools)) return undefined;
  const names: string[] = [];
  for (const tool of tools) {
    const name = (tool as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || name === "") return undefined;
    names.push(name);
  }
  return names;
}

/** The request's body as the two things the check reads of it, or why it cannot be read. */
function readRequest(body: Buffer): { system: unknown; names: string[] } | string {
  let json: { tools?: unknown; system?: unknown } | null;
  try {
    json = JSON.parse(body.toString("utf-8")) as { tools?: unknown; system?: unknown } | null;
  } catch {
    return "a request could not be read";
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return "a request could not be read";
  const names = toolNames(json.tools);
  return names ? { system: json.system, names } : "a request's list of tools could not be read";
}

export function checkHeldClaudeRequest(url: string | undefined, body: Buffer, expected: readonly string[]): HeldRequestVerdict {
  if (!carriesConversation(url)) return { ok: true };
  const read = readRequest(body);
  if (typeof read === "string") return { ok: false, kind: "loose", reason: read };
  const { system, names } = read;
  if (!systemHasMark(system)) {
    return names.length === 0 ? { ok: true } : { ok: false, kind: "loose", reason: "a request the gateway did not mark carried tools" };
  }
  const allowed = new Set(expected);
  if (names.some((name) => !allowed.has(name))) return { ok: false, kind: "loose", reason: "a request carried a tool outside the session's list" };
  const offered = new Set(names);
  if (expected.some((name) => !offered.has(name))) return { ok: false, kind: "missing", reason: "a request did not carry all of the gateway's tools" };
  return { ok: true };
}
