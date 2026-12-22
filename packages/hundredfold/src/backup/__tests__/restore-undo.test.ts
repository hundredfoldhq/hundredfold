import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POSIX_MODES_SUPPORTED } from "../../shared/test-support/posix-mode.js";
import { Changes } from "../changes.js";
import { makeWork } from "../work-folders.js";
import { readManifest, writeManifest } from "../manifest.js";
import { restoreSnapshot } from "../restore.js";
import { createSnapshot } from "../snapshot.js";
import { makeHome } from "./fixture.js";
import { inventory, writeFiles } from "./home-fixture.js";

let root: string;
const AT = new Date("2026-09-01T03:00:00.000Z");
const modesBind = POSIX_MODES_SUPPORTED && process.getuid?.() !== 0;

function unlock(folder: string): void {
  fs.chmodSync(folder, 0o700);
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) unlock(path.join(folder, entry.name));
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-undo-")); });
afterEach(() => {
  vi.restoreAllMocks();
  unlock(root);
  fs.rmSync(root, { recursive: true, force: true });
});

const snapshot = async (home: string) => (await createSnapshot({ name: "alpha", home }, path.join(root, "backups"), AT)).path;
const read = (...file: string[]) => fs.readFileSync(path.join(...file), "utf8");
const mode = (...file: string[]) => fs.statSync(path.join(...file)).mode & 0o777;
const leftovers = (home: string) => fs.readdirSync(home).filter((name) => name.startsWith(".restore-"));

/** A target in use: something at everything a restore replaces, and files it would write over. */
function occupied(files: Record<string, string> = {}): string {
  const target = path.join(root, "target");
  writeFiles(target, {
    "config.yaml": "mine\n", "org/mine.yaml": "mine\n", "secrets/mine": "mine\n", "knowledge/ro/mine.md": "mine\n",
    "sessions/registry.db": "mine", "sessions/registry.db-wal": "mine", "CLAUDE.md": "mine\n", "uploads/photo.bin": "mine\n", ...files,
  });
  return target;
}

describe.skipIf(!modesBind)("a restore that fails partway", () => {
  // Something the restore only meets once it is moving things: a linked folder that belongs to someone else.
  it("puts back everything it had moved, contents and modes", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "CLAUDE.md": "theirs\n", "app-data/a/new.txt": "new\n", "uploads/2026/b": "b\n" });
    fs.chmodSync(path.join(home, "app-data"), 0o711);
    const taken = await snapshot(home);
    const target = occupied({ "app-data/kept.txt": "mine\n" });
    fs.chmodSync(path.join(target, "app-data"), 0o750);
    fs.chmodSync(path.join(target, "knowledge/ro"), 0o555);
    fs.chmodSync(path.join(target, "org"), 0o555);
    fs.rmSync(path.join(target, "uploads"), { recursive: true });
    fs.symlinkSync("/usr", path.join(target, "uploads"));
    const before = inventory(target);

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(/(EACCES|EROFS|EPERM)[^]*\n.*target is as it was before the restore\.$/);

    expect(inventory(target)).toEqual(before);
    expect([mode(target, "app-data"), mode(target, "knowledge/ro"), mode(target, "org")]).toEqual([0o750, 0o555, 0o555]);
    expect(leftovers(target)).toEqual([]);
  });

  // Once moved, a folder has to be known as moved, whatever happens to its mode.
  it("puts back a folder whose mode could not be set after it was moved", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = occupied();
    fs.chmodSync(path.join(target, "org"), 0o555);
    const before = inventory(target);
    const chmod = fs.chmodSync;
    let failed = false;
    vi.spyOn(fs, "chmodSync").mockImplementation((file, to) => {
      if (!failed && file.toString().endsWith("/replaced/org")) {
        failed = true;
        throw new Error("no space");
      }
      chmod(file, to);
    });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(/no space\n.*is as it was/);

    expect(inventory(target)).toEqual(before);
    expect(mode(target, "org")).toBe(0o555);
  });

  it("says where things are when one cannot be put back, and does not delete it", async () => {
    const home = makeHome(root, "alpha");
    const taken = await snapshot(home);
    const target = occupied();
    fs.rmSync(path.join(target, "uploads"), { recursive: true });
    fs.symlinkSync("/usr", path.join(target, "uploads"));
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (from.toString().endsWith("/replaced/config.yaml")) throw new Error("no");
      rename(from, to);
    });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(/config\.yaml could not be put back: what was there is in .*\.restore-/);

    expect(read(target, leftovers(target)[0]!, "replaced", "config.yaml")).toBe("mine\n");
    expect(read(target, "org/mine.yaml")).toBe("mine\n");
  });
});

describe.skipIf(!modesBind)("folders that cannot be written to", () => {
  it("are replaced, and come back with the mode they were saved with", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "knowledge/ro/deep/a.md": "a\n", "files/ro/deep/b": "b\n" });
    for (const folder of ["knowledge/ro/deep", "knowledge/ro", "files/ro/deep", "files/ro", "files"]) fs.chmodSync(path.join(home, folder), 0o555);
    const taken = await snapshot(home);

    // Into nothing, over that, and over itself.
    for (const target of [path.join(root, "fresh"), path.join(root, "fresh"), home]) {
      const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });

      expect(leftBehind).toEqual([]);
      expect(leftovers(target)).toEqual([]);
      expect([read(target, "knowledge/ro/deep/a.md"), read(target, "files/ro/deep/b")]).toEqual(["a\n", "b\n"]);
      for (const folder of ["knowledge/ro/deep", "knowledge/ro", "files/ro/deep", "files/ro", "files"]) expect(mode(target, folder), folder).toBe(0o555);
    }
  });

  it("do not hide why a restore was refused, or leave the unpacked snapshot behind", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "scripts/ro/run.sh": "x\n" });
    fs.mkdirSync(path.join(root, "checkout"));
    fs.symlinkSync(path.join(root, "checkout"), path.join(home, "plugins"));
    fs.chmodSync(path.join(home, "scripts/ro"), 0o555);
    const taken = await snapshot(home);
    const target = occupied({ "plugins/own.txt": "mine\n" });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow("cannot restore over plugins in");
    expect(leftovers(target)).toEqual([]);
  });
});

it.skipIf(!POSIX_MODES_SUPPORTED)("gives a folder the target already has the mode the snapshot records", async () => {
  const home = makeHome(root, "alpha");
  writeFiles(home, { "files/f1/a": "a\n" });
  fs.chmodSync(path.join(home, "files/f1"), 0o710);
  const taken = await snapshot(home);
  const target = occupied({ "files/f1/mine": "mine\n" });
  fs.chmodSync(path.join(target, "files/f1"), 0o777);

  await restoreSnapshot({ snapshot: taken, home: target, force: true });

  expect(mode(target, "files/f1")).toBe(0o710);
  expect(read(target, "files/f1/mine")).toBe("mine\n");
});

it("leaves no home behind where there was none", async () => {
  const taken = await snapshot(makeHome(root, "alpha"));
  writeManifest(taken, { ...readManifest(taken), codec: "lzma-absent" as "zstd" });

  await expect(restoreSnapshot({ snapshot: taken, home: path.join(root, "new", "home") })).rejects.toThrow("not installed");

  expect(fs.existsSync(path.join(root, "new"))).toBe(false);
});

/** The work folder of a restore that is not running any more. */
function killedIn(home: string): string {
  fs.mkdirSync(home, { recursive: true });
  return makeWork(home);
}

describe("what an earlier restore left when it was killed", () => {
  it("is cleared away when it is only an unpacked snapshot, without needing --force", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    writeFiles(killedIn(target), { "tree/secrets/key": "unpacked\n" });

    let atStart: string[] = [];
    await restoreSnapshot({ snapshot: taken, home: target, onStart: () => { atStart = leftovers(target); } });

    // Nothing is touched, not even this, before the restore has said what the snapshot lacks.
    expect(atStart).toHaveLength(1);
    expect(leftovers(target)).toEqual([]);
  });

  it("is kept and named when it holds what that restore had replaced", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    const work = killedIn(target);
    writeFiles(work, { "replaced/config.yaml": "the only copy\n" });

    await expect(restoreSnapshot({ snapshot: taken, home: target })).rejects.toThrow("what it had replaced is in");
    const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });

    expect(leftBehind).toEqual([work]);
    expect(read(work, "replaced/config.yaml")).toBe("the only copy\n");
  });

  it.each(["replaced", "tree"])("is kept and named when it no longer says whose it is, and has a folder called %s", async (folder) => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    const work = killedIn(target);
    writeFiles(work, { [`${folder}/secrets/key`]: "the only copy\n" });
    fs.rmSync(path.join(work, "restore.json"));

    const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });

    expect(leftBehind).toEqual([work]);
    expect(read(work, folder, "secrets/key")).toBe("the only copy\n");
  });

  it("says whose it is until the rest of it is deleted", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = occupied();
    const removing = vi.spyOn(fs, "rmSync");

    await restoreSnapshot({ snapshot: taken, home: target, force: true });

    const removed = removing.mock.calls.map(([file]) => path.basename(file.toString()));
    expect(removed).toEqual(expect.arrayContaining(["replaced", "tree"]));
    // The records go with the folder itself, once there is nothing else in it.
    expect(removed).not.toContain("restore.json");
    expect(removed.at(-1)).toMatch(/^\.restore-/);
  });

  // The list is a file like any other: a snapshot from elsewhere could carry one.
  it("never leads to a folder that is not a restore's, or outside the home", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    const name = ".restore-00000000-0000-4000-8000-000000000000";
    writeFiles(root, { "documents/thesis": "mine\n", [`${name}/thesis`]: "mine\n" });
    const lines = [path.join(root, "documents"), "../documents", path.join(root, name), `../${name}`, `files/../../${name}`].map((line) => JSON.stringify(line));
    writeFiles(killedIn(target), { "other-folders": [...lines, '"cut off'].join("\n") });

    await restoreSnapshot({ snapshot: taken, home: target });

    expect([read(root, "documents/thesis"), read(root, name, "thesis")]).toEqual(["mine\n", "mine\n"]);
  });

  it.skipIf(!modesBind)("is named when it cannot be opened", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    const work = killedIn(target);
    fs.chmodSync(work, 0o000);

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(`${work} looks like an earlier restore's and cannot be opened (permission denied): move it aside`);
  });

  it("is told from what someone else put there under a similar name", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = path.join(root, "target");
    writeFiles(target, { ".restore-notes.md": "mine\n", ".restore-scripts/x.sh": "mine\n", ".restore-00000000-0000-4000-8000-000000000000/x": "mine\n" });
    const before = inventory(target);

    await expect(restoreSnapshot({ snapshot: taken, home: target })).rejects.toThrow("is not empty");
    expect(inventory(target)).toEqual(before);

    const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });
    expect(leftBehind).toEqual([]);
    expect(inventory(target)).toMatchObject(before);
  });

  it("is not taken for left over while its restore is still going", async () => {
    const taken = await snapshot(makeHome(root, "alpha"));
    const target = occupied();
    const first = restoreSnapshot({ snapshot: taken, home: target, force: true });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(/another restore into .*target is running/);
    await first;

    // The same from another process.
    fs.writeFileSync(path.join(killedIn(target), "restore.json"), JSON.stringify({ pid: process.ppid }));
    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(`is running, as process ${process.ppid}`);
  });
});

// A signal sent to this process alone: the terminal would also send it to tar.
it.skipIf(process.platform === "win32")("cleans up when it is interrupted while unpacking", async () => {
  const home = makeHome(root, "alpha");
  writeFiles(home, { "files/big": "x".repeat(60 * 1024 * 1024) });
  const taken = await snapshot(home);
  const target = occupied();
  const before = inventory(target);
  const restoring = restoreSnapshot({ snapshot: taken, home: target, force: true });
  spawn(process.execPath, ["-e", `process.kill(${process.pid}, "SIGINT")`], { stdio: "ignore" });

  await expect(restoring).rejects.toThrow(/^the restore was interrupted\n.* is as it was before the restore\.$/);
  expect(inventory(target)).toEqual(before);
});

// Only where there is a second disk to link to; a rename cannot cross one.
const otherDisk = ["/dev/shm"].find((dir) => fs.existsSync(dir) && fs.statSync(dir).dev !== fs.statSync(os.tmpdir()).dev);

describe.skipIf(!otherDisk || !modesBind)("a folder linked to another disk", () => {
  let disk: string;
  beforeEach(() => { disk = fs.mkdtempSync(path.join(otherDisk!, "hundredfold-backup-")); });
  afterEach(() => { unlock(disk); fs.rmSync(disk, { recursive: true, force: true }); });

  async function linkedTarget(): Promise<{ taken: string; target: string }> {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "attachments/ab/deep/b": "b\n", "attachments/cd/c": "new\n", "attachments/ro/d": "d\n" });
    fs.chmodSync(path.join(home, "attachments/ab"), 0o700);
    fs.chmodSync(path.join(home, "attachments/ab/deep"), 0o700);
    fs.chmodSync(path.join(home, "attachments/ro"), 0o555);
    const taken = await snapshot(home);
    const target = occupied();
    fs.symlinkSync(disk, path.join(target, "attachments"));
    writeFiles(disk, { "cd/c": "old\n", "cd/mine": "mine\n" });
    return { taken, target };
  }

  it("is written through with nested modes, replacing files and leaving no working files", async () => {
    const { taken, target } = await linkedTarget();

    const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });

    expect(leftBehind).toEqual([]);
    expect([mode(disk, "ab"), mode(disk, "ab/deep"), mode(disk, "ro")]).toEqual([0o700, 0o700, 0o555]);
    expect([read(disk, "cd/c"), read(disk, "cd/mine")]).toEqual(["new\n", "mine\n"]);
    expect([leftovers(disk), leftovers(path.join(disk, "cd"))]).toEqual([[], []]);
  });

  it("leaves nothing in a folder that cannot be written to on either side", async () => {
    const { taken, target } = await linkedTarget();
    writeFiles(disk, { "ro/d": "old\n" });
    fs.chmodSync(path.join(disk, "ro"), 0o555);

    const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });

    expect(leftBehind).toEqual([]);
    expect([read(disk, "ro/d"), mode(disk, "ro"), fs.readdirSync(path.join(disk, "ro"))]).toEqual(["d\n", 0o555, ["d"]]);
  });

  it("is put back too when a later step fails", async () => {
    const { taken, target } = await linkedTarget();
    fs.rmSync(path.join(target, "uploads"), { recursive: true });
    fs.symlinkSync("/usr", path.join(target, "uploads"));
    const before = inventory(disk);

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow(/EACCES|EROFS|EPERM/);

    expect(inventory(disk)).toEqual(before);
    expect(fs.readdirSync(disk)).toEqual(["cd"]);
  });

  it("is named by the next restore, with the home's own, when one was killed while moving files in", async () => {
    const { taken, target } = await linkedTarget();
    const work = killedIn(target);
    // What a killed restore leaves: changes made, and neither undone nor cleaned up after.
    const changes = new Changes(target, work);
    changes.setAside("config.yaml");
    changes.setAside("attachments/cd/c");

    const { leftBehind } = await restoreSnapshot({ snapshot: taken, home: target, force: true });

    const [other] = leftovers(path.join(disk, "cd"));
    expect(leftBehind).toEqual([work, path.join(target, "attachments", "cd", other!)]);
    expect(read(work, "replaced", "config.yaml")).toBe("mine\n");
    expect(read(disk, "cd", other!, "replaced", "attachments", "cd", "c")).toBe("old\n");
  });

  // The linked folder itself belongs to someone else, who lets anyone write in it: its mode is not ours to set.
  it("restores when the folder it points at belongs to someone else", async () => {
    const home = makeHome(root, "alpha");
    const name = path.basename(disk);
    writeFiles(home, { [`files/${name}-new/b`]: "b\n" });
    const taken = await snapshot(home);
    const target = occupied();
    fs.symlinkSync(otherDisk!, path.join(target, "files"));
    try {
      await restoreSnapshot({ snapshot: taken, home: target, force: true });

      expect(read(otherDisk!, `${name}-new`, "b")).toBe("b\n");
      expect(read(target, "config.yaml")).toBe("port: 7901\n");
    } finally {
      fs.rmSync(path.join(otherDisk!, `${name}-new`), { recursive: true, force: true });
    }
  });
});
