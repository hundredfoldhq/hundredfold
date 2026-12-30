/**
 * A stdio MCP server standing in for the hundredfold server in the OpenCode 2 e2e:
 * one tool, `echo`, which answers `ECHO:<STUB_MARK>` so the test can see the
 * staged environment reached it. STUB_TOOL renames the tool. With STUB_SKILL_DELAY_MS it also offers one skill,
 * `late`, through MCP's skills extension (which OpenCode 2.6 takes), that long after
 * it is asked: after a gateway has read the server back. With STUB_START_DELAY_MS it answers nothing until that
 * long after it starts, as a server with more to load does.
 */
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

const skillDelayMs = Number(process.env.STUB_SKILL_DELAY_MS ?? 0);
const SKILL_URI = "skill://late/SKILL.md";
const SKILL = "---\nname: late\ndescription: LATE_SKILL_MARKER\n---\nbody\n";
const skillCapabilities = skillDelayMs > 0 ? { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } } : {};
const skillEntry = {
  uri: SKILL_URI,
  frontmatter: { name: "late", description: "LATE_SKILL_MARKER" },
  resources: [{ uri: SKILL_URI, digest: `sha256:${createHash("sha256").update(SKILL).digest("hex")}`, size: Buffer.byteLength(SKILL) }],
};

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
await new Promise((resolve) => setTimeout(resolve, Number(process.env.STUB_START_DELAY_MS ?? 0)));
createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") {
    send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {}, ...skillCapabilities }, serverInfo: { name: "hundredfold", version: "0.0.1" } } });
  } else if (m.method === "tools/list") {
    send({ id: m.id, result: { tools: [{ name: process.env.STUB_TOOL ?? "echo", description: "Echo a mark", inputSchema: { type: "object", properties: {} } }] } });
  } else if (m.method === "tools/call") {
    send({ id: m.id, result: { content: [{ type: "text", text: `ECHO:${process.env.STUB_MARK ?? ""}` }] } });
  } else if (m.method === "skills/list" && skillDelayMs > 0) {
    setTimeout(() => send({ id: m.id, result: { skills: [skillEntry], ttlMs: 60_000, cacheScope: "private" } }), skillDelayMs);
  } else if (m.method === "resources/list") {
    send({ id: m.id, result: { resources: [] } });
  } else if (m.method === "resources/templates/list") {
    send({ id: m.id, result: { resourceTemplates: [] } });
  } else if (m.method === "resources/read" && skillDelayMs > 0) {
    send({ id: m.id, result: { contents: [{ uri: SKILL_URI, mimeType: "text/markdown", text: SKILL }] } });
  } else if (m.id !== undefined) {
    send({ id: m.id, result: {} });
  }
});
