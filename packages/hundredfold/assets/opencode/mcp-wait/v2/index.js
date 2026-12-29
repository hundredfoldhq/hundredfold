/**
 * Hundredfold's wait for its MCP tools on an OpenCode 2 `run` turn (staged by
 * Hundredfold; see docs/engines-opencode.md, "MCP tools in `run` mode").
 *
 * OpenCode 2 connects MCP servers in the background and builds each model
 * request from whatever tools are registered by then. A `run` turn is a new
 * process, so its first request went out without them. OpenCode awaits a
 * plugin's setup before that request, so this one does not return until each
 * server named in the plugin's `servers` option has its tools registered, or has
 * failed, or the bound has passed. It never fails the turn: the worst case is
 * the turn starting without them.
 */

/** The longest a turn is held for a server that stays `pending`. */
const TIMEOUT_MS = 30_000;
/** A name opencode does not list by now is not going to be connected. */
const UNLISTED_MS = 5_000;
/** How long after connecting a server's tools may take to register; one with no tools costs this much. */
const SETTLE_MS = 1_000;
const POLL_MS = 25;

const namespace = (name) => name.replace(/[^a-zA-Z0-9_-]/g, "_");
const listOf = (response) => (Array.isArray(response) ? response : response?.data ?? []);

async function registered(ctx, names) {
  const namespaces = new Set(listOf(await ctx.tool.list()).map((tool) => tool.options?.namespace));
  return names.every((name) => namespaces.has(namespace(name)));
}

async function waitForTools(ctx, names) {
  const started = Date.now();
  let settledAt = 0;
  while (Date.now() - started < TIMEOUT_MS) {
    const status = new Map(listOf(await ctx.mcp.list()).map((server) => [server.name, server.status?.status]));
    const unlisted = Date.now() - started < UNLISTED_MS ? names.filter((name) => !status.has(name)) : [];
    if (!unlisted.length && !names.some((name) => status.get(name) === "pending")) {
      const connected = names.filter((name) => status.get(name) === "connected");
      settledAt ||= Date.now();
      if (await registered(ctx, connected) || Date.now() - settledAt >= SETTLE_MS) return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  console.error(`hundredfold: stopped waiting for MCP servers after ${TIMEOUT_MS} ms`);
}

export default {
  id: "hundredfold-mcp-wait",
  setup: async (ctx) => {
    const names = ctx.options?.servers;
    if (!Array.isArray(names) || !names.length) return;
    try {
      await waitForTools(ctx, names);
    } catch (error) {
      console.error(`hundredfold: could not wait for MCP servers: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};
