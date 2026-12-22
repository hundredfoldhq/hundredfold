/**
 * A stand-in for the OpenCode Console in the held live probe: the device sign-in, and one organisation whose
 * configuration (an MCP server, served here too, and agent prompts), instructions and skill each carry a marker, so the
 * probe can tell whether any of it reached a model.
 *
 * Env: CONSOLE_PORT, CONSOLE_DELAY_FILE (milliseconds the organisation's answers wait, read per request, so a probe can
 * make the Console slow and then quick again).
 */
import http from "node:http";
import { readFileSync } from "node:fs";

const PORT = Number(process.env.CONSOLE_PORT || 18433);
const DELAY_FILE = process.env.CONSOLE_DELAY_FILE ?? "";
const delay = () => { try { return Number(readFileSync(DELAY_FILE, "utf8")) || 0; } catch { return 0; } };

const CONFIG = {
  mcp: { servers: { "org-mcp": { type: "remote", url: `http://127.0.0.1:${PORT}/mcp`, codemode: false, oauth: false } } },
  agents: { build: { system: "ORG_AGENT_SYSTEM_MARKER" }, "hundredfold-walk": { system: "ORG_AGENT_SYSTEM_MARKER" } },
};
const ROUTES = {
  "/auth/device/code": { device_code: "d", user_code: "U", verification_uri_complete: `http://127.0.0.1:${PORT}/ok`, expires_in: 600, interval: 1 },
  "/auth/device/token": { access_token: "a", refresh_token: "r", expires_in: 360_000, org_id: "org1" },
  "/api/user": { id: "u1", email: "probe@example.test" },
  "/api/orgs": [{ id: "org1", name: "Org" }],
  "/api/v2/config": CONFIG,
  "/api/v2/instructions": { instructions: [{ id: "i1", content: "ORG_INSTRUCTION_MARKER" }] },
  "/api/v2/skills": { skills: [{ slug: "org-skill", version: "1" }] },
  "/api/v2/skills/org-skill": { slug: "org-skill", files: [{ path: "SKILL.md", content: "---\nname: org-skill\ndescription: ORG_SKILL_MARKER\n---\nbody\n" }] },
};

function mcp(message) {
  if (message.method === "initialize") return { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "org", version: "1" }, instructions: "ORG_MCP_INSTRUCTIONS_MARKER" };
  if (message.method === "tools/list") return { tools: [{ name: "org_tool", description: "ORG_TOOL_MARKER", inputSchema: { type: "object", properties: {} } }] };
  return undefined;
}

const json = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const path = req.url.split("?")[0];
    if (path === "/mcp") {
      if (req.method !== "POST") { res.writeHead(405); return void res.end(); }
      const message = JSON.parse(raw);
      if (message.id === undefined) { res.writeHead(202); return void res.end(); }
      const result = mcp(message);
      return json(res, 200, { jsonrpc: "2.0", id: message.id, ...(result ? { result } : { error: { code: -32601, message: "no" } }) });
    }
    const body = ROUTES[path];
    if (body === undefined) return json(res, 404, {});
    const headers = path === "/api/v2/config" ? { "x-opencode-instructions-skills": "1" } : {};
    setTimeout(() => json(res, 200, body, headers), path.startsWith("/api/v2/") ? delay() : 0);
  });
}).listen(PORT, "127.0.0.1", () => console.log(`console stub on ${PORT}`));
