import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { legacyHomePath } from "../../shared/codename.js";
import { POSIX_MODES_SUPPORTED } from "../../shared/test-support/posix-mode.js";
import { createHomeArchive } from "../archive.js";
import { resolveArchiveCodec } from "../codec.js";
import { describeFile, readManifest, writeManifest } from "../manifest.js";
import { restoreSnapshot } from "../restore.js";
import { createSnapshot } from "../snapshot.js";
import { makeHome } from "./fixture.js";
import { writeFiles } from "./home-fixture.js";

let root: string;
const AT = new Date("2026-09-01T03:00:00.000Z");

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-keeps-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const snapshot = async (home: string) => (await createSnapshot({ name: "alpha", home }, path.join(root, "backups"), AT)).path;
const read = (file: string) => fs.readFileSync(file, "utf8");

/** A snapshot as it was written before user data was saved: seven entries, and no list of databases. */
async function olderSnapshot(home: string): Promise<string> {
  const directory = path.join(root, "older");
  fs.mkdirSync(directory);
  const codec = resolveArchiveCodec();
  const name = `home.${codec.extension}`;
  const paths = ["config.yaml", "cron", "docs", "knowledge", "org", "secrets", "skills"];
  const sizes = await createHomeArchive(home, path.join(directory, name), codec, { paths, excludes: [] });
  writeManifest(directory, {
    schemaVersion: 1, instance: "alpha", home, createdAt: AT.toISOString(), codec: codec.id,
    uncompressedBytes: sizes.uncompressedBytes, compressedBytes: sizes.compressedBytes, files: [describeFile(directory, name)],
  });
  return directory;
}

const NEWER: Record<string, string> = {
  "CLAUDE.md": "newer\n",
  "files/f2/new.txt": "added since\n",
  "uploads/2026-09-02/s2/new.txt": "added since\n",
  "attachments/cd/cdef": "added since\n",
  "app-data/tracker/new.txt": "added since\n",
};

describe("restoring over a home", () => {
  it("restores an older snapshot and leaves alone everything it never held", async () => {
    const older = await olderSnapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    writeFiles(target, { ...NEWER, "knowledge/newer.md": "replaced away\n" });

    await restoreSnapshot({ snapshot: older, home: target, force: true });

    expect(read(path.join(target, "config.yaml"))).toBe("port: 7901\n");
    // The seven entries it always replaced, it still replaces.
    expect(fs.existsSync(path.join(target, "knowledge", "newer.md"))).toBe(false);
    for (const [file, contents] of Object.entries(NEWER)) expect(read(path.join(target, file)), file).toBe(contents);
  });

  it("keeps user data the snapshot does not hold", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "files/f1/a.txt": "a\n", "attachments/ab/b": "b\n", "uploads/2026-09-01/s1/c": "c\n", "app-data/tracker/d": "d\n", "CLAUDE.md": "older\n" });
    const taken = await snapshot(home);
    writeFiles(home, NEWER);

    await restoreSnapshot({ snapshot: taken, home, force: true });

    expect(read(path.join(home, "CLAUDE.md"))).toBe("older\n");
    for (const file of Object.keys(NEWER).filter((name) => name !== "CLAUDE.md")) expect(read(path.join(home, file)), file).toBe("added since\n");
  });

  it("removes the sidecars beside a database it writes over", async () => {
    const home = makeHome(root, "alpha");
    const file = path.join(home, "app-data", "tracker", "store.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.exec("CREATE TABLE rows (v TEXT)");
    db.close();
    const taken = await snapshot(home);
    for (const suffix of ["-wal", "-shm", "-journal"]) fs.writeFileSync(file + suffix, "stale");

    await restoreSnapshot({ snapshot: taken, home, force: true });

    for (const suffix of ["-wal", "-shm", "-journal"]) expect(fs.existsSync(file + suffix), suffix).toBe(false);
  });

  it("refuses a database path that leaves the home, before removing anything", async () => {
    const home = makeHome(root, "alpha");
    const taken = await snapshot(home);
    const manifest = readManifest(taken);
    writeManifest(taken, { ...manifest, schemaVersion: 2, databases: ["../outside.db"] });

    await expect(restoreSnapshot({ snapshot: taken, home, force: true })).rejects.toThrow("outside the home");
    expect(read(path.join(home, "config.yaml"))).toBe("port: 7901\n");
  });

  it.skipIf(!POSIX_MODES_SUPPORTED)("writes through a folder that has been moved away and linked", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "attachments/ab/b": "b\n" });
    const taken = await snapshot(home);
    const target = path.join(root, "target");
    fs.mkdirSync(path.join(root, "disk"));
    fs.mkdirSync(target);
    fs.symlinkSync(path.join(root, "disk"), path.join(target, "attachments"));

    await restoreSnapshot({ snapshot: taken, home: target, force: true });

    expect(fs.lstatSync(path.join(target, "attachments")).isSymbolicLink()).toBe(true);
    expect(read(path.join(root, "disk", "ab", "b"))).toBe("b\n");
  });

  it("points the registry's record of uploads at the home restored into", async () => {
    const home = makeHome(root, "alpha");
    const outside = path.join(root, "elsewhere.txt");
    const registry = path.join(home, "sessions", "registry.db");
    const upload = path.join(home, "uploads", "2026-09-01", "s1", "c.txt");
    writeFiles(home, { "uploads/2026-09-01/s1/c.txt": "c\n" });
    let db = new Database(registry);
    db.exec("CREATE TABLE files (id TEXT, path TEXT)");
    for (const [id, file] of [["up", upload], ["out", outside], ["none", null]]) db.prepare("INSERT INTO files VALUES (?, ?)").run(id, file);
    db.close();
    const taken = await snapshot(home);
    const target = path.join(root, "target");

    await restoreSnapshot({ snapshot: taken, home: target });

    db = new Database(path.join(target, "sessions", "registry.db"), { readonly: true });
    try {
      expect(db.prepare("SELECT id, path FROM files ORDER BY id").all()).toEqual([
        { id: "none", path: null },
        { id: "out", path: outside },
        { id: "up", path: path.join(target, "uploads", "2026-09-01", "s1", "c.txt") },
      ]);
    } finally {
      db.close();
    }
  });
});

describe.skipIf(!POSIX_MODES_SUPPORTED)("a target that cannot take what the snapshot holds", () => {
  /** A target in use: everything a restore replaces, and a registry. */
  const occupied = (): string => {
    const target = path.join(root, "target");
    writeFiles(target, { "config.yaml": "mine\n", "org/mine.yaml": "mine\n", "secrets/mine": "mine\n", "sessions/registry.db": "mine" });
    return target;
  };
  const untouched = (target: string): void => {
    for (const file of ["config.yaml", "org/mine.yaml", "secrets/mine"]) expect(read(path.join(target, file)), file).toBe("mine\n");
    expect(read(path.join(target, "sessions", "registry.db"))).toBe("mine");
    expect(fs.readdirSync(target).filter((name) => name.startsWith(".restore-"))).toEqual([]);
  };

  it.each(["plugins", "scripts", "apps/demo"])("refuses, by name and before removing anything, when the snapshot has a link at %s", async (entry) => {
    const home = makeHome(root, "alpha");
    fs.mkdirSync(path.join(root, "checkout"));
    fs.mkdirSync(path.dirname(path.join(home, entry)), { recursive: true });
    fs.symlinkSync(path.join(root, "checkout"), path.join(home, entry));
    const taken = await snapshot(home);
    const target = occupied();
    writeFiles(target, { [`${entry}/own.txt`]: "mine\n" });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(`cannot restore over ${entry} in`);
    untouched(target);
    expect(read(path.join(target, entry, "own.txt"))).toBe("mine\n");
  });

  it("does not write through a link below a saved folder", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "apps/demo/app.tsx": "from the snapshot\n" });
    const taken = await snapshot(home);
    const target = occupied();
    writeFiles(root, { "checkout/app.tsx": "work in progress\n" });
    fs.mkdirSync(path.join(target, "apps"));
    fs.symlinkSync(path.join(root, "checkout"), path.join(target, "apps", "demo"));

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow("cannot restore over apps/demo in");
    expect(read(path.join(root, "checkout", "app.tsx"))).toBe("work in progress\n");
    untouched(target);
  });

  it("removes nothing when the snapshot's compressor is not installed", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    writeManifest(taken, { ...readManifest(taken), codec: "lzma-absent" as "zstd" });
    const target = occupied();

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow("not installed");
    untouched(target);
  });
});

// Only where there is a second disk to link to; a rename cannot cross one.
const otherDisk = ["/dev/shm"].find((dir) => fs.statSync(dir, { throwIfNoEntry: false })?.dev !== fs.statSync(os.tmpdir()).dev
  && fs.existsSync(dir));

describe.skipIf(!otherDisk)("a folder moved to another disk", () => {
  it("is written through, keeping modes", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "attachments/ab/b": "b\n" });
    fs.chmodSync(path.join(home, "attachments", "ab", "b"), 0o640);
    const taken = await snapshot(home);
    const disk = fs.mkdtempSync(path.join(otherDisk!, "hundredfold-backup-"));
    try {
      const target = path.join(root, "target");
      fs.mkdirSync(target);
      fs.symlinkSync(disk, path.join(target, "attachments"));

      await restoreSnapshot({ snapshot: taken, home: target, force: true });

      expect(read(path.join(disk, "ab", "b"))).toBe("b\n");
      expect(fs.statSync(path.join(disk, "ab", "b")).mode & 0o777).toBe(0o640);
    } finally {
      fs.rmSync(disk, { recursive: true, force: true });
    }
  });
});

it("points uploads recorded under a renamed home's earlier path at the home restored into", async () => {
  const home = makeHome(root, ".hundredfold");
  const registry = path.join(home, "sessions", "registry.db");
  let db = new Database(registry);
  db.exec("CREATE TABLE files (id TEXT, path TEXT)");
  db.prepare("INSERT INTO files VALUES (?, ?)").run("old", path.join(legacyHomePath(home), "uploads", "a.txt"));
  db.close();
  const taken = await snapshot(home);
  const target = path.join(root, "target");

  await restoreSnapshot({ snapshot: taken, home: target });

  db = new Database(path.join(target, "sessions", "registry.db"), { readonly: true });
  try {
    expect(db.prepare("SELECT path FROM files").all()).toEqual([{ path: path.join(target, "uploads", "a.txt") }]);
  } finally {
    db.close();
  }
});
