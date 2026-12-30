import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  SUBAGENT_READ_BYTES,
  isAgentId,
  parseSubagentTranscript,
  readSubagentTranscript,
  subagentTranscriptPath,
} from "../subagent-transcript.js";

const line = (obj: unknown) => JSON.stringify(obj);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-transcript-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const ids = { sessionId: "s1", agentId: "a0123456789abcdef" };

const prompt = line({ type: "user", isSidechain: true, timestamp: "2026-10-16T10:00:00.000Z", message: { role: "user", content: "Count the lines." } });
const call = line({ type: "assistant", timestamp: "2026-10-16T10:00:01.000Z", message: { content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "wc -l notes.txt", description: "count" } }] } });
const result = line({ type: "user", timestamp: "2026-10-16T10:00:02.000Z", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "1 notes.txt", is_error: false }] } });
const answer = line({ type: "assistant", timestamp: "2026-10-16T10:00:03.000Z", message: { content: [{ type: "text", text: "One line." }] } });

describe("parseSubagentTranscript", () => {
  it("folds a tool result into its call and keeps the prompt and the answer", () => {
    expect(parseSubagentTranscript([prompt, call, result, answer])).toEqual([
      { kind: "prompt", text: "Count the lines.", at: "2026-10-16T10:00:00.000Z" },
      {
        kind: "tool", id: "tu1", name: "Bash", input: "wc -l notes.txt", result: "1 notes.txt", isError: false, at: "2026-10-16T10:00:01.000Z",
        detail: { input: { command: "wc -l notes.txt", description: "count" }, output: "1 notes.txt" },
      },
      { kind: "text", text: "One line.", at: "2026-10-16T10:00:03.000Z" },
    ]);
  });

  it("keeps a call's detail redacted, and marks a failed result", () => {
    const secretCall = line({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu2", name: "Bash", input: { command: "run", password: "hunter2" } }] } });
    const failed = line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu2", content: [{ type: "text", text: "exit 1" }], is_error: true }] } });
    const [tool] = parseSubagentTranscript([secretCall, failed]);
    expect(JSON.stringify(tool)).not.toContain("hunter2");
    expect(tool).toMatchObject({ detail: { input: { password: "[REDACTED]" }, output: "exit 1", isError: true } });
  });

  it("shows a call with no result yet as still running", () => {
    const [, tool] = parseSubagentTranscript([prompt, call]);
    expect(tool).toMatchObject({ kind: "tool", result: null, isError: false });
  });

  it("skips bookkeeping lines, empty thinking and a line still being written", () => {
    const thinking = line({ type: "assistant", message: { content: [{ type: "thinking", thinking: "", signature: "x" }] } });
    const entries = parseSubagentTranscript([line({ type: "attachment" }), line({ type: "api-request" }), thinking, '{"type":"assis', answer]);
    expect(entries).toEqual([{ kind: "text", text: "One line.", at: "2026-10-16T10:00:03.000Z" }]);
  });

  it("reads a result given as text blocks and marks an error", () => {
    const failed = line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", is_error: true, content: [{ type: "text", text: "exit 1" }, { type: "text", text: "no such file" }] }] } });
    const [, tool] = parseSubagentTranscript([prompt, call, failed]);
    expect(tool).toMatchObject({ result: "exit 1\nno such file", isError: true });
  });

  it("summarises a call by its command, path or pattern, else its input", () => {
    const use = (input: unknown) => line({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "T", input }] } });
    const [read, other] = parseSubagentTranscript([use({ file_path: "/a/b.ts", offset: 3 }), use({ depth: 2 })]);
    expect(read).toMatchObject({ input: "/a/b.ts" });
    expect(other).toMatchObject({ input: '{"depth":2}' });
  });

  it("clips long text and results", () => {
    const big = "x".repeat(30_000);
    const longCall = line({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu9", name: "Bash", input: { command: "ls" } }] } });
    const longResult = line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu9", content: big }] } });
    const longText = line({ type: "assistant", message: { content: [{ type: "text", text: big }] } });
    const [tool, text] = parseSubagentTranscript([longCall, longResult, longText]);
    expect((tool as { result: string }).result).toHaveLength(4_001);
    expect((text as { text: string }).text).toHaveLength(20_001);
  });
});

describe("secrets in a tool call's short input and result", () => {
  /** A URL's password, placed so that a cut at `max` falls before the `@` that says it is one. */
  function cutBeforeAt(max: number): string {
    const head = "postgres://admin:zz1secret";
    return `${"x".repeat(max - head.length - 1)} ${head}@db.invalid/app`;
  }

  const use = (input: unknown) => line({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Bash", input }] } });
  const reply = (content: unknown) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content }] } });
  const shown = (input: unknown, content: unknown = "ok") =>
    parseSubagentTranscript([use(input), reply(content)])[0] as { input: string; result: string };

  it("redacts the input", () => {
    expect(shown({ command: "mysql --password zz1secret" }).input).toBe("mysql --password [REDACTED]");
  });

  it("redacts an input shown as JSON", () => {
    expect(shown({ password: "zz1secret", depth: 2 }).input).toBe('{"password":"[REDACTED]","depth":2}');
  });

  it("redacts the result", () => {
    expect(shown({ command: "env" }, "PASSWORD=zz2secret").result).toBe("PASSWORD=[REDACTED]");
  });

  // Built here so that no token-shaped text sits in the file.
  const tokens = [`ghp_${"a1B2".repeat(9)}`, `AKIA${"QWERTY12".repeat(2)}`];

  it("redacts a token that starts a line of an input shown as JSON", () => {
    for (const token of tokens) {
      expect(shown({ script: `echo\n${token}` }).input).toBe('{"script":"echo\\n[REDACTED]"}');
      expect(shown({ steps: [{ run: `echo\t${token}` }] }).input).not.toContain(token);
    }
  });

  it("redacts a token that starts a later block of a result", () => {
    for (const token of tokens) {
      const content = [{ type: "text", text: "token is" }, { type: "text", text: token }];
      expect(shown({ command: "env" }, content).result).toBe("token is\n[REDACTED]");
    }
  });

  it("redacts the input before cutting it", () => {
    expect(shown({ command: cutBeforeAt(2_000) }).input).not.toContain("zz1secret");
    expect(shown({ script: cutBeforeAt(2_000) }).input).not.toContain("zz1secret");
  });

  it("redacts the result before cutting it", () => {
    expect(shown({ command: "env" }, cutBeforeAt(4_000)).result).not.toContain("zz1secret");
  });

  it("marks an input and a result that are still too long once redacted", () => {
    const long = `mysql --password zz1secret ${"word ".repeat(10_000)}`;
    const tool = shown({ command: long }, long);
    expect(tool.input).toHaveLength(2_001);
    expect(tool.result).toHaveLength(4_001);
    expect(tool.input.endsWith("…")).toBe(true);
    expect(tool.result.endsWith("…")).toBe(true);
    const json = shown({ script: long }).input;
    expect(json).toHaveLength(2_001);
    expect(json.endsWith("…")).toBe(true);
  });

  it("marks nothing as cut where redaction made the text fit", () => {
    const tool = shown({ command: `tool --password ${"q".repeat(2_500)}` }, `PASSWORD=${"q".repeat(5_000)}`);
    expect(tool.input).toBe("tool --password [REDACTED]");
    expect(tool.result).toBe("PASSWORD=[REDACTED]");
  });
});

describe("subagentTranscriptPath", () => {
  it("is the subagents folder beside the parent's transcript", () => {
    expect(subagentTranscriptPath("/p/proj/abc.jsonl", "a1")).toBe("/p/proj/abc/subagents/agent-a1.jsonl");
  });

  it("accepts only ids that are a file name", () => {
    expect(isAgentId("a0123456789abcdef")).toBe(true);
    for (const bad of ["", "../x", "a/b", "a b", "a.jsonl", "x".repeat(81)]) expect(isAgentId(bad)).toBe(false);
  });
});

describe("readSubagentTranscript", () => {
  it("reads a file and reports when it was last written", () => {
    const file = path.join(dir, "ok.jsonl");
    fs.writeFileSync(file, `${[prompt, call, result].join("\n")}\n`);
    const out = readSubagentTranscript(ids, file);
    expect(out).toMatchObject({ ...ids, available: true, truncated: false, updatedAt: expect.any(String) });
    expect(out.available && out.entries).toHaveLength(2);
  });

  it("says not-found for no path and for a missing file", () => {
    expect(readSubagentTranscript(ids, undefined)).toEqual({ ...ids, available: false, reason: "not-found" });
    expect(readSubagentTranscript(ids, path.join(dir, "missing.jsonl"))).toEqual({ ...ids, available: false, reason: "not-found" });
  });

  it("says unreadable for a file it cannot read", () => {
    expect(readSubagentTranscript(ids, dir)).toEqual({ ...ids, available: false, reason: "unreadable" });
  });

  it("reads only the end of a very large file and says so", () => {
    const file = path.join(dir, "big.jsonl");
    const filler = line({ type: "assistant", message: { content: [{ type: "text", text: "y".repeat(1000) }] } });
    const count = Math.ceil(SUBAGENT_READ_BYTES / (filler.length + 1)) + 50;
    fs.writeFileSync(file, `${prompt}\n${Array(count).fill(filler).join("\n")}\n${answer}\n`);
    const out = readSubagentTranscript(ids, file);
    expect(out.available && out.truncated).toBe(true);
    const entries = out.available ? out.entries : [];
    expect(entries.some((entry) => entry.kind === "prompt")).toBe(false);
    expect(entries.at(-1)).toMatchObject({ kind: "text", text: "One line." });
  });
});
