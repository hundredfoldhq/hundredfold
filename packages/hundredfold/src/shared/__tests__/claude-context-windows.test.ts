import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { learnedClaudeContextWindows } from "../claude-context-windows.js";

let dir: string;
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function snapshot(name: string, body: unknown, ageMs = 0): void {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  const at = new Date(Date.now() - ageMs);
  fs.utimesSync(file, at, at);
}

describe("learnedClaudeContextWindows", () => {
  it("reads each model's window from the status-line snapshots sessions wrote, the newest snapshot winning", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-windows-"));
    snapshot("old.json", { model: { id: "claude-opus-5-5" }, context_window: { context_window_size: 200_000 } }, 60_000);
    snapshot("new.json", { model: { id: "claude-opus-5-5" }, context_window: { context_window_size: 1_000_000 } });
    snapshot("other.json", { model: "claude-sonnet-4-6", context_window: { context_window_size: 200_000 } });
    expect(Object.fromEntries(learnedClaudeContextWindows(dir))).toEqual({ "claude-opus-5-5": 1_000_000, "claude-sonnet-4-6": 200_000 });
  });

  it("leaves out the extended variants, snapshots with no window or model, and anything unreadable", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-windows-"));
    snapshot("ext.json", { model: { id: "opus[1m]" }, context_window: { context_window_size: 1_000_000 } });
    snapshot("nowindow.json", { model: { id: "claude-opus-5" }, context_window: {} });
    snapshot("zero.json", { model: { id: "claude-opus-5" }, context_window: { context_window_size: 0 } });
    snapshot("nomodel.json", { context_window: { context_window_size: 1_000_000 } });
    snapshot("junk.json", "{not json");
    snapshot("list.json", []);
    fs.writeFileSync(path.join(dir, "notes.txt"), "x");
    expect(learnedClaudeContextWindows(dir).size).toBe(0);
  });

  it("parses a snapshot again only when it changed, and forgets one that is gone", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-windows-"));
    snapshot("a.json", { model: { id: "claude-opus-5-5" }, context_window: { context_window_size: 200_000 } }, 60_000);
    snapshot("b.json", { model: { id: "claude-sonnet-5-5" }, context_window: { context_window_size: 1_000_000 } }, 60_000);
    expect(learnedClaudeContextWindows(dir).size).toBe(2);

    const reads = vi.spyOn(fs, "readFileSync");
    try {
      expect(learnedClaudeContextWindows(dir).size).toBe(2);
      expect(reads).not.toHaveBeenCalled();

      snapshot("a.json", { model: { id: "claude-opus-5-5" }, context_window: { context_window_size: 1_000_000 } });
      fs.rmSync(path.join(dir, "b.json"));
      expect(Object.fromEntries(learnedClaudeContextWindows(dir))).toEqual({ "claude-opus-5-5": 1_000_000 });
      expect(reads.mock.calls.map(([file]) => path.basename(String(file)))).toEqual(["a.json"]);
    } finally {
      reads.mockRestore();
    }
  });

  it("is empty for a directory that does not exist", () => {
    dir = path.join(os.tmpdir(), "hundredfold-windows-missing");
    expect(learnedClaudeContextWindows(dir).size).toBe(0);
  });
});
