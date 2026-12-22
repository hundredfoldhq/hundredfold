import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAMES } from "../../../shared/codename.js";
import { ensureHeldFolder, ensureHeldOpencodeDirs, removeHeldFolders } from "../folder.js";

/** The folder held sessions' folders live under, in the shared temporary folder at a name anyone can predict. */

let tmp: string;
const uid = process.getuid?.() ?? "user";
const rootFor = (owner: number | string): string => path.join(tmp, `${NAMES.codename}-held-${owner}`);
const makers = [
  ["a session's folder", () => ensureHeldFolder("s")],
  ["its opencode folders", () => ensureHeldOpencodeDirs("s")],
] as const;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "held-root-")));
  vi.spyOn(os, "tmpdir").mockReturnValue(tmp);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.each(makers)("making %s", (_name, make) => {
  it("makes the root closed to everyone else, and takes it again", () => {
    make();
    make();
    if (process.platform !== "win32") expect(fs.statSync(rootFor(uid)).mode & 0o777).toBe(0o700);
  });

  it("refuses a root that is a link, even to a closed folder of ours", () => {
    const elsewhere = path.join(tmp, "elsewhere");
    fs.mkdirSync(elsewhere, { mode: 0o700 });
    fs.symlinkSync(elsewhere, rootFor(uid), "junction");
    expect(make).toThrow(/is not a plain folder/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("refuses a root that is open to other users", () => {
    fs.mkdirSync(rootFor(uid));
    fs.chmodSync(rootFor(uid), 0o755);
    expect(make).toThrow(/is open to other users/);
    // The message reaches the chat, so it does not say where the gateway keeps things.
    expect(make).not.toThrow(tmp);
    expect(fs.readdirSync(rootFor(uid))).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("refuses a root that belongs to another user", () => {
    // The gateway takes itself for the next user along, and finds its root already made by this one.
    const other = process.getuid!() + 1;
    fs.mkdirSync(rootFor(other), { mode: 0o700 });
    vi.spyOn(process, "getuid").mockReturnValue(other);
    expect(make).toThrow(/belongs to another user/);
    expect(fs.readdirSync(rootFor(other))).toEqual([]);
  });
});

describe("removing a session's folders", () => {
  it("takes them from a root of ours, and does nothing when there is none", () => {
    expect(() => removeHeldFolders("s")).not.toThrow();
    const dir = ensureHeldFolder("s");
    const { home } = ensureHeldOpencodeDirs("s");
    removeHeldFolders("s");
    expect([fs.existsSync(dir), fs.existsSync(home)]).toEqual([false, false]);
  });

  it("deletes nothing through a root that is a link", () => {
    const elsewhere = path.join(tmp, "elsewhere");
    fs.mkdirSync(path.join(elsewhere, "s"), { recursive: true });
    fs.symlinkSync(elsewhere, rootFor(uid), "junction");
    removeHeldFolders("s");
    expect(fs.existsSync(path.join(elsewhere, "s"))).toBe(true);
  });
});
