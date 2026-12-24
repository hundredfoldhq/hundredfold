// packages/hundredfold/src/mcp/env-scrub.ts
import { fileURLToPath } from "node:url";
import type { McpServerConfig, McpServerStdioConfig } from "../shared/types.js";
import { isBuiltinMcpName } from "./builtin-name.js";

/* The built-in gateway server (mcp/builtin-name.ts, whose reserved names no custom server can
 * occupy) is exempt from scrubbing: its inherited token is the proven auth path. */

/**
 * GRS-018 hardening (§3a) — env-scrub wrap for THIRD-PARTY MCP servers.
 *
 * The gateway boot exports HUNDREDFOLD_GATEWAY_TOKEN onto its own process.env so every
 * engine child (the employee request path) inherits it — load-bearing, HELD.
 * But the vendor CLIs that spawn MCP stdio servers pass their FULL environment
 * to those servers (empirically: claude forwards 77 keys incl. the token, grok
 * 78 — see GRS-018-credential-scope-analysis.md). A third-party server process
 * (npm supply chain) then holds a gateway credential it never needed.
 *
 * We can't change the vendor CLI's spawn policy, and we must NOT strip the
 * ENGINE process env (that breaks the employee curl path). The one point hundredfold
 * controls uniformly is the resolved server SPEC. So every non-builtin stdio
 * server's `command` is replaced with a tiny node launcher ({@link
 * SCRUB_ENTRY_BASENAME}) that deletes HUNDREDFOLD_GATEWAY_TOKEN from its own env and
 * then execs the real command — the child third-party server never sees the
 * token. The builtin `hundredfold` server is EXEMPT: its inherited token is the proven
 * auth path (GRS-018 item 2), and it is hundredfold's own trusted code.
 *
 * The non-secret HUNDREDFOLD_GATEWAY_URL is deliberately NOT stripped (some servers
 * legitimately want a local URL, and it carries no secret).
 *
 * Belt-and-braces across engines: claude reads the wrapped spec from its
 * --mcp-config file; grok already spawns MCP servers with a filtered env (so the
 * wrap is redundant but harmless there); hermes filters too. codex spawns them with
 * a clean env, and there the launcher is what gives a server its own configured env
 * ({@link withLauncherEnvFile}), so codex depends on it. Keeping
 * ONE wrapped shape in the resolver means the guarantee holds no matter which
 * engine consumes the set, and future third-party attach paths inherit it free.
 */

/** Basename of the compiled launcher (sits next to this module in dist). */
export const SCRUB_ENTRY_BASENAME = "scrub-entry.js";

/** The launcher's own argument, before the command: a file of env for the server. Not `--env-file`, which node reads itself. */
export const MCP_ENV_FILE_FLAG = "--mcp-env-file";

/** Absolute path to the compiled scrub launcher, resolved robustly across
 *  worktree/dist without a hardcoded path. */
function scrubEntryPath(): string {
  return fileURLToPath(new URL(`./${SCRUB_ENTRY_BASENAME}`, import.meta.url));
}

/**
 * Anti-spoof idempotency (GRS-018 joint-review critical). The ONLY specs exempt
 * from wrapping are ones THIS module produced — tracked by OBJECT IDENTITY in a
 * private WeakSet, never by inspecting command/args content.
 *
 * Why not a path/basename/marker match: any content-based check is spoofable
 * because a third-party server config is attacker-controlled data.
 *   - basename suffix "scrub-entry.js" — the original bug: a config command
 *     `node any/scrub-entry.js` dodged the wrap and inherited the token (proven).
 *   - exact absolute path — hundredfold is OPEN SOURCE, so the dist path is guessable;
 *     `node <that-exact-path> <cmd>` would still appear pre-wrapped.
 *   - a static arg/env marker — a source-reader can copy the literal into their
 *     config args (replayable).
 * Object identity has none of these holes: a config-supplied object can never be
 * in a WeakSet only we add to, and identity is not a value config can forge or
 * replay. A config command that merely LOOKS like our launcher is treated as
 * untrusted and IS wrapped. Genuine idempotency (wrap(wrap(x))) still holds
 * because the inner pass's output objects ARE in the set. Entries GC with their
 * objects, so the set never grows unbounded.
 */
const scrubWrapped = new WeakSet<object>();

/**
 * Return a copy of a resolved server map where every NON-builtin stdio server's
 * command is wrapped in the env-scrub launcher. Pure — never mutates the input,
 * and leaves the builtin `hundredfold` server and URL-transport servers by reference.
 */
export function wrapServersWithScrub(servers: Record<string, McpServerConfig>): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  const scrubEntry = scrubEntryPath();
  for (const [name, spec] of Object.entries(servers)) {
    // Builtin hundredfold: exempt (proven auth path). A server with no command, a pure URL server, has nothing to wrap.
    // One that names both a command and a url IS wrapped: opencode projects a command first and launches it as a local server, so
    // an exemption for the url would hand that process the whole environment.
    const stdio = spec as McpServerStdioConfig;
    if (isBuiltinMcpName(name) || typeof stdio.command !== "string" || !stdio.command) {
      out[name] = spec;
      continue;
    }
    // Exempt ONLY a wrapper WE created (object identity) — never a config shape.
    if (scrubWrapped.has(spec)) {
      out[name] = spec;
      continue;
    }
    const wrapped: McpServerStdioConfig = {
      ...stdio,
      command: process.execPath,
      args: [scrubEntry, stdio.command, ...(stdio.args ?? [])],
    };
    scrubWrapped.add(wrapped);
    out[name] = wrapped;
  }
  return out;
}

/** `spec`, launched through the scrub launcher with its env read from `envFile`. A wrapped spec already is; another is wrapped here. */
export function withLauncherEnvFile(spec: McpServerStdioConfig, envFile: string): McpServerStdioConfig {
  const launcher = scrubEntryPath();
  const [command, ...args] = spec.args?.[0] === launcher ? spec.args.slice(1) : [spec.command, ...(spec.args ?? [])];
  return { ...spec, command: process.execPath, args: [launcher, MCP_ENV_FILE_FLAG, envFile, command!, ...args] };
}
