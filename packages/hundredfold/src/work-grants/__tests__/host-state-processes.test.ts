/** The host's state under several processes at once, as `grant` commands are. Needs `dist/`. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentCursor, openGrantsDb, readPolicies, sessionEnvPath } from "../host-state.js";

const worker = fileURLToPath(new URL("./host-state-worker.mjs", import.meta.url));
const run = promisify(execFile);

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "grants-processes-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const start = async (mode: string, last: string): Promise<string> => (await run(process.execPath, [worker, mode, dir, last])).stdout;

describe("several processes at once", { timeout: 60_000 }, () => {
  it("make one queue between them, with one id and every change counted", async () => {
    const at = String(Date.now() + 1_500);
    const seen = await Promise.all(Array.from({ length: 12 }, () => start("open", at)));
    const cursors = Array.from({ length: 10 }, (_, round) => {
      const database = openGrantsDb(path.join(dir, String(round)));
      const cursor = currentCursor(database);
      database.close();
      return cursor;
    });
    expect(new Set(seen)).toEqual(new Set([cursors.map((cursor) => cursor.split(":")[0]).join(",")]));
    expect(cursors.every((cursor) => cursor.endsWith(":12"))).toBe(true);
  });

  it("leave no allowance behind when two gateways turn on and off", async () => {
    expect(await Promise.all([start("switch", "aaaaaaaa"), start("switch", "bbbbbbbb")])).toEqual(["0", "0"]);
    expect(readPolicies(dir).size).toBe(0);
    expect(fs.existsSync(sessionEnvPath(dir))).toBe(false);
  });
});
