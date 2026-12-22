import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveArchiveCodec } from "../codec.js";
import { createHomeArchive } from "../archive.js";
import { isGnuTar } from "../tar.js";
import { backupSqliteDatabase } from "../sqlite-backup.js";

let root: string;
let tarScript: string | undefined;

vi.mock("../../shared/resolve-bin.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../shared/resolve-bin.js")>();
  return { ...real, resolveBin: (name: string) => (name === "tar" && tarScript ? tarScript : real.resolveBin(name)) };
});

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-busy-")); });
afterEach(() => {
  tarScript = undefined;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a source that is written to all the time", () => {
  // In rollback-journal mode, SQLite's default, each write from another connection starts the copy over.
  it("finishes the copy of a database that never pauses", async () => {
    const source = path.join(root, "busy.db");
    const db = new Database(source);
    db.exec("CREATE TABLE rows (v TEXT)");
    const insert = db.prepare("INSERT INTO rows (v) VALUES (?)");
    db.transaction(() => { for (let i = 0; i < 2000; i += 1) insert.run("x".repeat(512)); })();
    let writes = 0;
    try {
      await backupSqliteDatabase(source, path.join(root, "copy.db"), () => {
        // Writes on every step; the cap only turns a copy that never finishes into a failure.
        if (writes < 2000) { insert.run("more"); writes += 1; }
      });
    } finally {
      db.close();
    }
    expect(writes).toBeLessThan(100);
  });

  it("waits for a database that is locked when the copy starts, rather than report a copy it never made", async () => {
    const source = path.join(root, "locked.db");
    const db = new Database(source);
    db.exec("CREATE TABLE rows (v TEXT); INSERT INTO rows VALUES ('kept'); BEGIN EXCLUSIVE");
    setTimeout(() => db.exec("COMMIT"), 1500);
    try {
      await backupSqliteDatabase(source, path.join(root, "copy.db"));
    } finally {
      db.close();
    }
    const copy = new Database(path.join(root, "copy.db"), { readonly: true });
    try {
      expect(copy.prepare("SELECT v FROM rows").all()).toEqual([{ v: "kept" }]);
    } finally {
      copy.close();
    }
  });

  /** Real tar, which then reports that `name` changed as it was read, as GNU tar does: a warning and exit 1. */
  function tarReportingChange(name: string): void {
    tarScript = path.join(root, "tar");
    fs.writeFileSync(tarScript, `#!/bin/sh\ntar "$@"\necho "tar: ${name}: file changed as we read it" >&2\nexit 1\n`, { mode: 0o700 });
  }

  const archive = () => {
    const home = path.join(root, "home");
    fs.mkdirSync(path.join(home, "state"), { recursive: true });
    fs.writeFileSync(path.join(home, "state", "a.json"), "{}");
    return createHomeArchive(home, path.join(root, "home.tar"), resolveArchiveCodec(), { paths: ["state"], excludes: [] });
  };

  it.skipIf(process.platform === "win32")("accepts a folder that gained or lost a file while it was read", async () => {
    tarReportingChange("./state");

    await expect(archive()).resolves.toMatchObject({ uncompressedBytes: expect.any(Number) });
  });

  // Real GNU tar, with the files removed from inside its own run: it has listed the folder and not yet read them all.
  it.skipIf(!isGnuTar())("accepts temp files that were gone by the time it came to read them", async () => {
    const home = path.join(root, "home");
    const state = path.join(home, "state");
    fs.mkdirSync(state, { recursive: true });
    for (let i = 0; i < 20; i += 1) fs.writeFileSync(path.join(state, `live.${i}.tmp`), "x".repeat(64 * 1024));
    tarScript = path.join(root, "tar");
    fs.writeFileSync(tarScript, `#!/bin/sh\ncase "$1" in -cf) exec tar --checkpoint=1 --checkpoint-action='exec=rm -f ${state}/*.tmp' "$@";; esac\nexec tar "$@"\n`, { mode: 0o700 });

    await expect(createHomeArchive(home, path.join(root, "home.tar"), resolveArchiveCodec(), { paths: ["state"], excludes: [] }))
      .resolves.toMatchObject({ uncompressedBytes: expect.any(Number) });
    expect(fs.readdirSync(state)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("still fails when a file changed while it was read", async () => {
    tarReportingChange("./state/a.json");

    await expect(archive()).rejects.toThrow("file changed as we read it");
  });
});
