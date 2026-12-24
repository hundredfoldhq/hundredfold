import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLogSince, type LogRead } from "../log-tail.js";
import type { ParsedRoute } from "../route-helpers.js";

const paths = vi.hoisted(() => ({ logs: "" }));
vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  get LOGS_DIR() { return paths.logs; },
}));

const { handleLogsApi } = await import("../logs-api.js");

let dir: string;
let file: string;
const line = (text: string) => `2026-01-01T10:00:00.000Z [INFO] ${text}\n`;
const texts = (lines: string[]) => lines.map((l) => l.split("] ")[1]);
const append = (...words: string[]) => fs.appendFileSync(file, words.map(line).join(""));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-log-stream-"));
  file = path.join(dir, "gateway.log");
  paths.logs = dir;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("reading the log from where a reader stopped", () => {
  it("starts with the newest lines and then returns only what was written since", () => {
    append("one", "two", "three");
    const first = readLogSince(file, null, 2);
    expect(texts(first.lines)).toEqual(["two", "three"]);

    expect(readLogSince(file, first.cursor, 2).lines).toEqual([]);
    append("four");
    expect(texts(readLogSince(file, first.cursor, 2).lines)).toEqual(["four"]);
  });

  it("holds back a line until its newline is written", () => {
    append("one");
    const first = readLogSince(file, null, 50);
    fs.appendFileSync(file, "2026-01-01T10:00:00.000Z [INFO] ha");
    const half = readLogSince(file, first.cursor, 50);
    expect(half.lines).toEqual([]);
    fs.appendFileSync(file, "lf\n");
    expect(texts(readLogSince(file, half.cursor, 50).lines)).toEqual(["half"]);
  });

  it("finishes a rotated file before starting the new one, losing and repeating nothing", () => {
    append("one");
    const { cursor } = readLogSince(file, null, 50);
    append("two");
    fs.renameSync(file, `${file}.1`);

    // The new file is not there yet.
    const between = readLogSince(file, cursor, 50);
    expect(texts(between.lines)).toEqual(["two"]);
    append("three");
    expect(texts(readLogSince(file, between.cursor, 50).lines)).toEqual(["three"]);
    expect(texts(readLogSince(file, cursor, 50).lines)).toEqual(["two", "three"]);
  });

  it.each([
    ["shorter than what was read", ["new"]],
    ["longer than what was read", ["new and much longer than the first", "and another"]],
  ])("reads a truncated file from its start when it is %s", (_label, written) => {
    append("the first line of the old log");
    const { cursor } = readLogSince(file, null, 50);
    fs.truncateSync(file, 0);
    append(...written);
    expect(texts(readLogSince(file, cursor, 50).lines)).toEqual(written);
  });

  it("skips to the newest whole lines when a reader is far behind", () => {
    append("start");
    const { cursor } = readLogSince(file, null, 50);
    append(...Array.from({ length: 8000 }, (_, i) => `line ${i}`));
    const { lines } = readLogSince(file, cursor, 50);
    expect(lines.length).toBeLessThan(8000);
    expect(texts(lines).at(-1)).toBe("line 7999");
    expect(texts(lines).every((text) => /^line \d+$/.test(text))).toBe(true);
  });

  it("never starts part way into a line, even from a cursor edited to point inside one", () => {
    append("one", "a longer second line");
    const inside = fs.statSync(file).size - 10;
    const before = fs.readFileSync(file).subarray(inside - 64, inside);
    const digest = createHash("sha256").update(before).digest("hex").slice(0, 16);
    append("three");
    const { lines } = readLogSince(file, `${fs.statSync(file).ino}.${inside}.${digest}`, 50);
    expect(texts(lines)).toEqual(["three"]);
  });

  it("passes over a line too long to send whole, and carries on after it", () => {
    append("one");
    const { cursor } = readLogSince(file, null, 50);
    fs.appendFileSync(file, "x".repeat(300 * 1024));
    const during = readLogSince(file, cursor, 50);
    expect(during.lines).toEqual([]);
    fs.appendFileSync(file, "\n");
    append("after");
    expect(texts(readLogSince(file, during.cursor, 50).lines)).toEqual(["after"]);
  });

  it("takes a cursor it did not make as none", () => {
    append("one");
    expect(texts(readLogSince(file, "../../etc", 50).lines)).toEqual(["one"]);
  });
});

/** One `GET /api/logs/tail`, answered by the route handler. */
async function tail(query = "") {
  let body = "";
  const res = { writeHead: () => res, setHeader: () => res, end: (chunk?: Buffer) => { body = String(chunk ?? ""); } };
  const url = new URL(`http://gateway.test/api/logs/tail${query}`);
  await handleLogsApi({} as IncomingMessage, res as unknown as ServerResponse, { method: "GET", pathname: url.pathname, url } as ParsedRoute);
  return JSON.parse(body) as LogRead;
}

describe("GET /api/logs/tail", () => {
  it("answers at once with the newest lines, then with what was written since its cursor", async () => {
    append("one", "two");
    const first = await tail();
    expect(texts(first.lines)).toEqual(["one", "two"]);

    append("three");
    expect(texts((await tail(`?after=${first.cursor}`)).lines)).toEqual(["three"]);
  });

  it("answers with nothing while there is no log file", async () => {
    expect(await tail()).toEqual({ lines: [], cursor: null });
  });
});
