import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAMES } from "../codename.js";
import { readHostAsset } from "../host-assets.js";

/**
 * A session on another host has no proxy to stream what the model writes, so the relay sends what the transcript
 * holds just ahead of a tool call with that call's hook. Runs the real script against a stand-in gateway.
 */

const RELAY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "assets", "hook-relay.mjs");
const PREFIX = NAMES.codename.toUpperCase();

let dir: string;
let transcript: string;
let server: http.Server;
let posted: Array<Record<string, unknown>>;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-said-"));
  transcript = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(path.join(dir, "relay.mjs"), readHostAsset(RELAY));
  posted = [];
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      posted.push(JSON.parse(raw).hook);
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fs.writeFileSync(path.join(dir, "gateway.json"), JSON.stringify({ port: (server.address() as { port: number }).port, secret: "s3cret" }));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

const entry = (id: string, block: Record<string, unknown>) =>
  `${JSON.stringify({ type: "assistant", message: { id, role: "assistant", content: [block] } })}\n`;
const text = (id: string, words: string) => entry(id, { type: "text", text: words });
const thinking = (id: string, kind: "narration" | "thinking", words: string) =>
  entry(id, { type: "thinking", thinking: words, signature: Buffer.from(`\x12\x0f\x08\x01${kind}\x18\x02`).toString("base64") });
const note = (id: string, words: string) => thinking(id, "narration", words);
const call = (id: string, toolId: string) => entry(id, { type: "tool_use", id: toolId, name: "Bash", input: {} });
const result = `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } })}\n`;

/** Run the relay for a hook, and give back the hook the gateway received. */
async function relayed(hook: Record<string, unknown>, env: Record<string, string> = { [`${PREFIX}_RELAY_SAID`]: "1" }) {
  await new Promise<void>((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(dir, "relay.mjs"), "sess-1"], { env: { PATH: process.env.PATH, [`${PREFIX}_HOME`]: dir, ...env } }, (err) =>
      err ? reject(err) : resolve());
    child.stdin!.end(JSON.stringify(hook));
  });
  return posted.at(-1)!;
}

const preTool = (toolId: string, extra: Record<string, unknown> = {}) =>
  ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: toolId, transcript_path: transcript, ...extra });

describe("hook relay: what was written ahead of a tool call", () => {
  it("sends the text and the note of the call's message, and nothing an earlier call already took", async () => {
    fs.writeFileSync(transcript, [
      text("m1", "An earlier message."), call("m1", "t0"),
      text("m2", "Reading the notes."), call("m2", "t1"), result,
      note("m2", "Now the second file.\n\n"), call("m2", "t2"),
    ].join(""));

    expect((await relayed(preTool("t1"))).preceding_text).toBe("Reading the notes.");
    expect((await relayed(preTool("t2"))).preceding_text).toBe("Now the second file.");
  });

  it("runs a cited answer's text blocks on, and keeps a note apart", async () => {
    fs.writeFileSync(transcript, [text("m1", "The list is "), text("m1", "complete."), note("m1", "Checking it."), call("m1", "t1")].join(""));
    expect((await relayed(preTool("t1"))).preceding_text).toBe("The list is complete.\n\nChecking it.");
  });

  it("finds a call whose input makes its line very long", async () => {
    const long = entry("m1", { type: "tool_use", id: "t1", name: "Write", input: { content: "é".repeat(2 * 1024 * 1024) } });
    fs.writeFileSync(transcript, [text("m0", "Before."), call("m0", "t0"), text("m1", "Writing the file."), long].join(""));
    expect((await relayed(preTool("t1"))).preceding_text).toBe("Writing the file.");
  });

  it("leaves reasoning out", async () => {
    fs.writeFileSync(transcript, [thinking("m1", "thinking", "Hmm."), call("m1", "t1")].join(""));
    expect(await relayed(preTool("t1"))).not.toHaveProperty("preceding_text");
  });

  it("waits for a call that is not written yet", async () => {
    fs.writeFileSync(transcript, text("m1", "Looking."));
    const late = setTimeout(() => fs.appendFileSync(transcript, call("m1", "t1")), 400);
    const hook = await relayed(preTool("t1"));
    clearTimeout(late);
    expect(hook.preceding_text).toBe("Looking.");
  });

  it("adds nothing for a sub-agent's call, or for a session the gateway streams itself", async () => {
    fs.writeFileSync(transcript, [text("m1", "Looking."), call("m1", "t1")].join(""));
    expect(await relayed(preTool("t1", { agent_id: "a1" }))).not.toHaveProperty("preceding_text");
    expect(await relayed(preTool("t1"), {})).not.toHaveProperty("preceding_text");
  });

  it("still delivers the hook when the transcript cannot be read", async () => {
    expect(await relayed(preTool("t1"))).toMatchObject({ tool_use_id: "t1" });
  });
});
