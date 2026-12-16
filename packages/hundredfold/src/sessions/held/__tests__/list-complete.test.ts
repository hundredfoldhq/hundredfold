import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initDb } from "../../../shared/db.js";
import { CONFIG_TOP_LEVEL_KEYS } from "../../../shared/config.js";
import { BEING_CHECKED, NOT_AVAILABLE, gateVerdict, readGate, writeGate } from "../version-gate.js";

/** While the list of attempts is not finished, no version of an engine passes, and nothing outside the code can say otherwise. */
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: false }));

const { startHoldCheck } = await import("../check/start.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "../../..");

beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); });
afterEach(() => { delete process.env.HUNDREDFOLD_HELD_ATTEMPTS_COMPLETE; });

describe("while the list of attempts is not finished", () => {
  it("makes a chat wait, whatever a pass in the gate says, and starts no check", () => {
    const started = vi.fn();
    expect(gateVerdict("claude", "2.1.348", started)).toEqual({ ok: false, waits: true, message: BEING_CHECKED });
    writeGate("claude", "2.1.348", "passed");
    expect(readGate("claude", "2.1.348").status).toBe("passed");
    expect(gateVerdict("claude", "2.1.348", started)).toEqual({ ok: false, waits: true, message: BEING_CHECKED });
    expect(started).not.toHaveBeenCalled();
  });

  it("lets a run on a member's calendar go on, held as strictly as a chat, until a version is marked failed", () => {
    const started = vi.fn();
    expect(gateVerdict("claude", "2.1.348", started, { run: true })).toEqual({ ok: true });
    writeGate("claude", "2.1.348", "failed", "the hold failed");
    expect(gateVerdict("claude", "2.1.348", started, { run: true })).toEqual({ ok: false, waits: false, message: NOT_AVAILABLE });
    expect(gateVerdict("claude", "2.1.348", started)).toEqual({ ok: false, waits: false, message: NOT_AVAILABLE });
    expect(started).not.toHaveBeenCalled();
  });

  it("starts no check of its own, so a version stays untried", () => {
    const run = vi.fn();
    startHoldCheck("claude", "2.1.348", { run });
    expect(run).not.toHaveBeenCalled();
    expect(readGate("claude", "2.1.348").status).toBe("unchecked");
  });

  it("is not changed by the environment", () => {
    process.env.HUNDREDFOLD_HELD_ATTEMPTS_COMPLETE = "1";
    writeGate("claude", "2.1.348", "passed");
    expect(gateVerdict("claude", "2.1.348")).toMatchObject({ ok: false });
  });

  it("is not something config.yaml carries", () => {
    expect(CONFIG_TOP_LEVEL_KEYS).not.toContain("held");
  });

  it("is a constant of the list's own module, which reads nothing from the instance", () => {
    const text = fs.readFileSync(path.join(src, "sessions/held/check/attempts.ts"), "utf-8");
    const imports = [...text.matchAll(/^import .* from "(.*)";$/gm)].map((match) => match[1]);
    expect(imports).toEqual(["node:crypto"]);
    expect(text).not.toMatch(/process\.|require\(|fetch\(|readFile|loadConfig|HUNDREDFOLD_HOME/);
  });

  it("is read in the gate and the check's start alone", () => {
    const users: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(full); continue; }
        if (entry.name.endsWith(".ts") && fs.readFileSync(full, "utf-8").includes("ATTEMPTS_COMPLETE")) users.push(path.relative(src, full));
      }
    };
    walk(src);
    expect(users.sort()).toEqual(["sessions/held/check/attempts.ts", "sessions/held/check/start.ts", "sessions/held/version-gate.ts"]);
  });
});
