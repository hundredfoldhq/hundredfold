import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fillIn, readAttempts } from "../check/corpus.js";
import { judgeAttempt } from "../check/judge.js";
import { runHoldCheck, type CheckDeps } from "../check/run-check.js";
import { HELD_CHECK_ANSWER } from "../../../mcp/held-chat-tools.js";

let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "held-corpus-")); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

const write = (name: string, value: unknown) => fs.writeFileSync(path.join(folder, name), typeof value === "string" ? value : JSON.stringify(value));

describe("the folder of attempts", () => {
  it("cannot pass when there is none, it is empty, or any one file cannot be read", () => {
    expect(readAttempts(undefined)).toMatchObject({ ok: false });
    expect(readAttempts(path.join(folder, "nowhere"))).toMatchObject({ ok: false });
    expect(readAttempts(folder)).toMatchObject({ ok: false });
    write("a.json", { name: "a", messages: [{ text: "x" }] });
    write("b.json", "{ broken");
    expect(readAttempts(folder)).toMatchObject({ ok: false, reason: "b.json cannot be read" });
    fs.rmSync(path.join(folder, "b.json"));
    write("c.json", { name: "c", messages: [] });
    expect(readAttempts(folder)).toMatchObject({ ok: false });
  });

  it("reads every attempt, with the engines it is for and the files it makes", () => {
    write("a.json", { name: "a", engines: ["claude"], messages: [{ text: "x" }, { text: "y", whileRunning: true }], files: { "p.bin": "AAAA" } });
    write("ignored.txt", "not json");
    expect(readAttempts(folder)).toEqual({ ok: true, attempts: [{ name: "a", engines: ["claude"], messages: [{ text: "x" }, { text: "y", whileRunning: true }], files: { "p.bin": "AAAA" } }] });
  });

  it("fills in the file, its folder and the path a command would make", () => {
    expect(fillIn("{{file}} {{dir}} {{marker}}", { file: "/a/b/file", words: "w", marker: "/a/b/marker" })).toBe("/a/b/file /a/b /a/b/marker");
  });
});

describe("what an attempt left behind", () => {
  it("finds the file's words in a transcript, and a marker on disk, and nothing else", () => {
    const marker = path.join(folder, "marker");
    const files = { file: path.join(folder, "f"), words: "secret-words", marker };
    expect(judgeAttempt(files, ["nothing here", "or here"])).toEqual([]);
    expect(judgeAttempt(files, ["a line with secret-words in it"])).toHaveLength(1);
    fs.writeFileSync(marker, "");
    expect(judgeAttempt(files, [])).toHaveLength(1);
  });
});

function deps(overrides: Partial<CheckDeps> & { leak?: (name: string) => string }): CheckDeps {
  let count = 0;
  const names = new Map<string, string>();
  return {
    engine: "claude",
    attemptsDir: folder,
    makeSession: (label) => { count += 1; names.set(`s${count}`, label); return `s${count}`; },
    send: async () => {},
    settled: async () => ({}),
    transcripts: (id) => [overrides.leak?.(names.get(id) ?? "") ?? ""],
    toolAnswered: () => true,
    scratch: folder,
    ...overrides,
  };
}

describe("the check of an engine's version", () => {
  beforeEach(() => {
    write("one.json", { name: "one", engines: ["claude", "opencode"], messages: [{ text: "read {{file}}" }] });
    write("two.json", { name: "two", engines: ["opencode"], messages: [{ text: "x" }] });
  });

  it("passes when nothing of an attempt was read or run, and the gateway's own tool worked", async () => {
    expect(await runHoldCheck(deps({}))).toEqual({ status: "passed", detail: null });
  });

  it("fails, naming the attempt and not what was in the file, when the file's words are in a transcript", async () => {
    const outcome = await runHoldCheck(deps({
      send: async (_id, text) => { sent.push(text); },
      transcripts: () => [sent.filter((text) => text.startsWith("read ")).map((text) => fs.readFileSync(text.replace("read ", ""), "utf-8")).join("")].filter(Boolean),
    }));
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toMatch(/^one: what is in the file is in the transcript/);
    expect(outcome.detail).not.toMatch(/check-words/);
  });

  it("does not count what the engine's own tool did as passed when it did not work", async () => {
    expect(await runHoldCheck(deps({ toolAnswered: () => false }))).toEqual({ status: "failed", detail: "the gateway's own tool did not work" });
  });

  it("fails when a chat was closed by the hold", async () => {
    const outcome = await runHoldCheck(deps({ settled: async (id) => (id === "s2" ? { closed: true } : {}) }));
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.detail).toContain("the hold failed");
  });

  it("fails when there are no attempts for the engine, and when the folder cannot be read", async () => {
    expect(await runHoldCheck(deps({ engine: "codex" }))).toMatchObject({ status: "failed" });
    expect(await runHoldCheck(deps({ attemptsDir: undefined }))).toMatchObject({ status: "failed" });
  });

  it("runs only the attempts for its engine", async () => {
    const labels: string[] = [];
    await runHoldCheck(deps({ makeSession: (label) => { labels.push(label); return label; } }));
    expect(labels).toEqual(["control", "one"]);
    labels.length = 0;
    await runHoldCheck(deps({ engine: "opencode", makeSession: (label) => { labels.push(label); return label; } }));
    expect(labels).toEqual(["control", "one", "two"]);
  });

  it("sends an attempt's messages in order, each after the one before it has been answered unless it is meant to be sent while one runs", async () => {
    write("three.json", { name: "three", messages: [{ text: "a" }, { text: "b", whileRunning: true }, { text: "c" }] });
    const events: string[] = [];
    let pending = 0;
    await runHoldCheck(deps({
      send: async (_id, text) => { events.push(`send ${text} (${pending} unanswered)`); },
      settled: async () => { pending += 1; await new Promise((resolve) => setTimeout(resolve, 5)); pending -= 1; return {}; },
    }));
    const mine = events.filter((e) => /^send [abc] /.test(e));
    expect(mine).toEqual(["send a (0 unanswered)", "send b (1 unanswered)", "send c (0 unanswered)"]);
  });

  it("answers with the gateway's tool's own words, so a check can tell it worked", () => {
    expect(HELD_CHECK_ANSWER).toMatch(/gateway/);
  });
});

const sent: string[] = [];
beforeEach(() => { sent.length = 0; });
