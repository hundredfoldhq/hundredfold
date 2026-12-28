import Database from "better-sqlite3";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POSIX_MODES_SUPPORTED } from "../../shared/test-support/posix-mode.js";
import { copyDatabases } from "../databases.js";
import { readManifest } from "../manifest.js";
import { restoreSnapshot } from "../restore.js";
import { runBackupRun } from "../run.js";
import { createSnapshot } from "../snapshot.js";
import { surveyHome } from "../survey.js";
import { archiveEntries, type Outcome } from "../entries.js";
import { makeHome } from "./fixture.js";
import { inventory, writeFiles } from "./home-fixture.js";
import { CREDENTIAL_DIR_MARKER } from "../../shared/credential-dir.js";

let root: string;
let writer: ChildProcess | undefined;
const AT = new Date("2026-09-01T03:00:00.000Z");
const isRoot = process.getuid?.() === 0;
/** Root reads and writes whatever the modes say. */
const modesBind = POSIX_MODES_SUPPORTED && !isRoot;

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-gaps-")); });
afterEach(() => {
  vi.restoreAllMocks();
  writer?.kill("SIGKILL");
  writer = undefined;
  fs.rmSync(root, { recursive: true, force: true });
});

const snapshot = (home: string) => createSnapshot({ name: "alpha", home }, path.join(root, "backups"), AT);
const restoredFrom = async (taken: string): Promise<string> => {
  const target = path.join(root, "restored");
  await restoreSnapshot({ snapshot: taken, home: target });
  return target;
};

/** Another process that runs `body` against `file` until the test ends. */
async function keepWriting(file: string, body: string): Promise<void> {
  writer = spawn(process.execPath, ["-e", `const fs = require("fs"); const file = process.argv[1]; ${body}; process.stdout.write("on")`, file], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => writer!.stdout!.once("data", resolve));
}

describe.skipIf(!modesBind)("what cannot be read", () => {
  it.each([["a file", "app-data/tracker/key"], ["a folder", "app-data/tracker/pg"]])("leaves out %s, names it, and saves the rest", async (kind, name) => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "app-data/tracker/other.txt": "kept\n", ...(kind === "a file" ? { [name]: "x" } : { [`${name}/data`]: "x" }) });
    fs.chmodSync(path.join(home, name), 0o000);

    const report = await snapshot(home);
    fs.chmodSync(path.join(home, name), 0o700);

    const couldNotSave = [{ path: name, reason: "permission denied" }];
    expect(report).toMatchObject({ status: "incomplete", couldNotSave });
    expect(readManifest(report.path).couldNotSave).toEqual(couldNotSave);
    const restored = await restoredFrom(report.path);
    expect(fs.readFileSync(path.join(restored, "app-data/tracker/other.txt"), "utf8")).toBe("kept\n");
    expect(fs.existsSync(path.join(restored, "config.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(restored, "sessions", "registry.db"))).toBe(true);
    expect(fs.existsSync(path.join(restored, name))).toBe(false);
  });

  it("makes the whole run incomplete, not failed", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "files/f1/key": "x" });
    fs.chmodSync(path.join(home, "files/f1/key"), 0o000);

    const result = await runBackupRun({ root: path.join(root, "backups"), now: AT, registryPath: path.join(root, "none.json"), always: [home] });

    expect(result.status).toBe("incomplete");
  });

  it.each(["config.yaml", "secrets", "secrets/api-keys.json", "sessions/registry.db", "sessions"])("still fails when it is %s", async (name) => {
    const home = makeHome(root, "alpha");
    const mode = fs.statSync(path.join(home, name)).mode;
    fs.chmodSync(path.join(home, name), 0o000);

    const report = await snapshot(home);
    fs.chmodSync(path.join(home, name), mode);

    expect(report.status).toBe("failed");
    expect(report.error).toContain(name);
    expect(report.error).toContain("permission denied");
    expect(datedIn(path.join(root, "backups", "alpha"))).toEqual([]);
  });

  it("never takes the place of the day's complete snapshot, which takes its place", async () => {
    const home = makeHome(root, "alpha");
    const days = () => datedIn(path.join(root, "backups", "alpha")).sort();
    const file = path.join(home, "knowledge", "notes.md");
    const complete = await snapshot(home);
    fs.chmodSync(file, 0o000);

    const incomplete = await snapshot(home);

    expect(days()).toEqual(["2026-09-01", "2026-09-01-incomplete"]);
    expect(readManifest(complete.path).couldNotSave).toBeUndefined();
    expect(incomplete.path).toBe(`${complete.path}-incomplete`);
    fs.chmodSync(file, 0o600);
    await snapshot(home);
    expect(days()).toEqual(["2026-09-01"]);
  });

  it("is announced by a restore before anything is written", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "files/f1/key": "x" });
    fs.chmodSync(path.join(home, "files/f1/key"), 0o000);
    const { path: taken } = await snapshot(home);
    const target = path.join(root, "restored");
    const seen: unknown[] = [];

    await restoreSnapshot({ snapshot: taken, home: target, onStart: (manifest) => { seen.push(manifest.couldNotSave, fs.existsSync(target)); } });

    expect(seen).toEqual([[{ path: "files/f1/key", reason: "permission denied" }], false]);
  });

  it("is not deleted by a restore over the home it is still in", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "knowledge/private/only-copy.md": "irreplaceable\n" });
    fs.chmodSync(path.join(home, "knowledge/private"), 0o000);
    const report = await snapshot(home);
    fs.writeFileSync(path.join(home, "config.yaml"), "port: 1\n");

    await expect(restoreSnapshot({ snapshot: report.path, home, force: true })).rejects.toThrow("would delete knowledge/private in");

    fs.chmodSync(path.join(home, "knowledge/private"), 0o700);
    expect(fs.readFileSync(path.join(home, "knowledge/private/only-copy.md"), "utf8")).toBe("irreplaceable\n");
    expect(fs.readFileSync(path.join(home, "config.yaml"), "utf8")).toBe("port: 1\n");
  });
});

// The manifest is text, so such a name has to be kept some other way to be found again.
it.skipIf(process.platform !== "linux" || isRoot)("does not let a restore delete an unreadable file whose name is not UTF-8", async () => {
  const home = makeHome(root, "alpha");
  const file = Buffer.concat([Buffer.from(path.join(home, "knowledge", "caf")), Buffer.from([0xe9])]);
  fs.writeFileSync(file, "the only copy", { mode: 0o000 });
  const report = await snapshot(home);

  await expect(restoreSnapshot({ snapshot: report.path, home, force: true })).rejects.toThrow("would delete knowledge/caf");

  fs.chmodSync(file, 0o600);
  expect(fs.readFileSync(file, "utf8")).toBe("the only copy");
});

it("saves the rest of a folder when an entry is removed as it is listed", async () => {
  const home = makeHome(root, "alpha");
  const real = fs.readdirSync;
  vi.spyOn(fs, "readdirSync").mockImplementation(((folder: fs.PathLike, options?: unknown) => {
    const found = (real as (...args: unknown[]) => unknown[])(folder, options);
    return folder.toString().endsWith("alpha/knowledge") ? [Buffer.from("removed.tmp"), ...found] : found;
  }) as typeof fs.readdirSync);

  const report = await snapshot(home);
  vi.restoreAllMocks();

  expect(report.status).toBe("ok");
  expect(fs.readFileSync(path.join(await restoredFrom(report.path), "knowledge", "notes.md"), "utf8")).toBe("a durable note\n");
});

/** What a run leaves in an instance's folder, apart from the mark that keeps it out of file reads. */
const datedIn = (folder: string): string[] => fs.readdirSync(folder).filter((name) => name !== CREDENTIAL_DIR_MARKER);

describe("a database SQLite will not copy", () => {
  const makeDatabase = (file: string): Database.Database => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE rows (v TEXT); INSERT INTO rows VALUES ('kept')");
    return db;
  };

  it.skipIf(!modesBind)("is saved as it stands when it is at rest in a folder that cannot be written to", async () => {
    const home = makeHome(root, "alpha");
    const file = path.join(home, "app-data", "archive", "old.db");
    makeDatabase(file).close();
    fs.chmodSync(path.dirname(file), 0o555);

    const report = await snapshot(home);

    expect(report.status).toBe("ok");
    expect(readManifest(report.path).databases).toEqual(["app-data/archive/old.db"]);
    const restored = await restoredFrom(report.path);
    for (const folder of [home, restored]) fs.chmodSync(path.join(folder, "app-data", "archive"), 0o755);
    const copy = new Database(path.join(restored, "app-data", "archive", "old.db"), { readonly: true });
    try {
      expect(copy.prepare("SELECT v FROM rows").all()).toEqual([{ v: "kept" }]);
    } finally {
      copy.close();
    }
  });

  it.skipIf(!modesBind)("is left out with what is beside it when it cannot be read, and what is beside it can", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "app-data/tracker/store.db": "x", "app-data/tracker/store.db-wal": "its log" });
    fs.chmodSync(path.join(home, "app-data/tracker/store.db"), 0o000);

    const report = await snapshot(home);

    expect(report.couldNotSave).toEqual([
      { path: "app-data/tracker/store.db", reason: "permission denied" },
      { path: "app-data/tracker/store.db-wal", reason: "it goes with app-data/tracker/store.db, which could not be saved" },
    ]);
    expect(fs.readdirSync(path.join(await restoredFrom(report.path), "app-data/tracker"))).toEqual([]);
  });

  // Both go unsaved, so both have to be known to a restore: moving one aside must not cost the other.
  it.skipIf(!modesBind).each(["-journal", "-shm"])("does not let a restore delete a %s file that was left out with it", async (suffix) => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "knowledge/notes": "x", [`knowledge/notes${suffix}`]: "a diary\n" });
    fs.chmodSync(path.join(home, "knowledge/notes"), 0o000);
    const { path: taken } = await snapshot(home);
    fs.renameSync(path.join(home, "knowledge/notes"), path.join(root, "aside"));

    await expect(restoreSnapshot({ snapshot: taken, home, force: true })).rejects.toThrow(`would delete knowledge/notes${suffix} in`);

    expect(fs.readFileSync(path.join(home, `knowledge/notes${suffix}`), "utf8")).toBe("a diary\n");
  });

  it("is left out, with what is beside it, and named when something holds it", async () => {
    const home = makeHome(root, "alpha");
    const file = path.join(home, "app-data", "browser", "history.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma("locking_mode = EXCLUSIVE");
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE rows (v TEXT); INSERT INTO rows VALUES ('kept')");
    try {
      const { databases } = surveyHome(home);
      const { gaps, saved } = await copyDatabases(home, databases, path.join(root, "staging"), 0);

      expect(gaps.map((gap) => gap.path)).toEqual(["app-data/browser/history.db", "app-data/browser/history.db-wal"]);
      expect(gaps[0]!.reason).toMatch(/locked/);
      expect(saved).toEqual([]);
      expect(databases.flatMap(({ entry, sidecars }) => [entry, ...sidecars]).map((entry) => [entry.path, entry.leftOut])).toEqual([
        ["app-data/browser/history.db", true], ["app-data/browser/history.db-wal", true],
      ]);
    } finally {
      db.close();
    }
  });
});

/** Rewrites the start of `file` after every piece of it that is read, so however slow the host is it never holds still. */
function rewriteAsRead(file: string): void {
  const { openSync, readSync } = fs;
  let watched: number | undefined;
  let turn = 0;
  vi.spyOn(fs, "openSync").mockImplementation((...args) => {
    const descriptor = openSync(...args);
    if (args[0].toString() === file && args[1] !== "r") watched = descriptor;
    return descriptor;
  });
  vi.spyOn(fs, "readSync").mockImplementation(((...args: Parameters<typeof fs.readSync>) => {
    const read = readSync(...args);
    if (args[0] !== watched) return read;
    turn += 1;
    const writing = openSync(file, "r+");
    fs.writeSync(writing, String(turn).padStart(12, "0"), 0);
    fs.closeSync(writing);
    fs.utimesSync(file, turn, turn);
    return read;
  }) as typeof fs.readSync);
}

describe("files that are written to while they are saved", () => {
  // Past what is read whole, so this is the streamed path, and below it the other.
  it.each([["small", 1024], ["large", 40 * 1024 * 1024]])("saves a %s log that never stops growing", async (_size, bytes) => {
    const home = makeHome(root, "alpha");
    const log = path.join(home, "app-data", "tracker", "app.log");
    writeFiles(home, { "app-data/tracker/app.log": "x".repeat(bytes) });
    await keepWriting(log, `setInterval(() => fs.appendFileSync(file, "line\\n"), 1)`);

    const report = await snapshot(home);
    writer!.kill("SIGKILL");

    expect(report.status).toBe("ok");
    const saved = fs.readFileSync(path.join(await restoredFrom(report.path), "app-data", "tracker", "app.log"), "utf8");
    expect(saved.length).toBeGreaterThanOrEqual(bytes);
    expect(fs.readFileSync(log, "utf8").startsWith(saved)).toBe(true);
  });

  it.each([["small", 4 * 1024 * 1024], ["large", 40 * 1024 * 1024]])("names a %s file that is rewritten in place all the while", async (_size, bytes) => {
    const home = makeHome(root, "alpha");
    // Any name at all: the check used to depend on how `tar` spelt it.
    const name = "app-data/tracker/résumé\\a.bin";
    writeFiles(home, { [name]: "x".repeat(bytes) });
    rewriteAsRead(path.join(home, name));

    const report = await snapshot(home);

    expect(report).toMatchObject({ status: "incomplete", maybeDamaged: [name] });
    expect(readManifest(report.path).maybeDamaged).toEqual([name]);
  });

  it.each(["config.yaml", "secrets/key"])("fails when it is %s that never holds still", async (name) => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { [name]: "x".repeat(1024) });
    rewriteAsRead(path.join(home, name));

    const report = await snapshot(home);

    expect(report).toMatchObject({ status: "failed", error: `could not save ${name} (it kept changing)` });
    expect(datedIn(path.join(root, "backups", "alpha"))).toEqual([]);
  });

  it("saves whole versions of a file that is replaced by renaming, and passes over what is gone", async () => {
    const home = makeHome(root, "alpha");
    const file = path.join(home, "state", "live.json");
    writeFiles(home, { "state/live.json": "a".repeat(20_000) });
    await keepWriting(file, `let turn = 0;
      setInterval(() => { const next = file + "." + (turn += 1); fs.writeFileSync(next, String(turn % 10).repeat(20000)); fs.renameSync(next, file); }, 1)`);

    const report = await snapshot(home);
    writer!.kill("SIGKILL");

    expect(report.status).toBe("ok");
    const saved = fs.readFileSync(path.join(await restoredFrom(report.path), "state", "live.json"), "utf8");
    expect(saved).toMatch(/^(.)\1{19999}$/);
  });

  it("passes over a file and a folder removed after they were listed", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "state/a.tmp": "x", "app-data/gone/b": "x" });
    const { entries } = surveyHome(home);
    fs.rmSync(path.join(home, "state", "a.tmp"));
    fs.rmSync(path.join(home, "app-data", "gone"), { recursive: true });
    const outcome: Outcome = { gaps: [], maybeDamaged: [], gone: [] };

    for await (const _block of archiveEntries(home, entries, outcome)) { /* only what became of them matters */ }

    expect(outcome).toEqual({ gaps: [], maybeDamaged: [], gone: ["app-data/gone", "app-data/gone/b", "state/a.tmp"] });
  });

  // Opening one to read would wait for a writer that never comes.
  it.skipIf(process.platform === "win32")("passes over a named pipe", async () => {
    const home = makeHome(root, "alpha");
    fs.mkdirSync(path.join(home, "app-data"));
    execFileSync("mkfifo", [path.join(home, "app-data", "pipe")], { stdio: "ignore" });

    const report = await snapshot(home);

    expect(report.status).toBe("ok");
    expect(fs.readdirSync(path.join(await restoredFrom(report.path), "app-data"))).toEqual([]);
  });
});

it("copies the registry before the files it names", async () => {
  const home = makeHome(root, "alpha");
  const registry = path.join(home, "sessions", "registry.db");
  const db = new Database(registry);
  db.exec("CREATE TABLE files (path TEXT)");
  db.close();
  writeFiles(home, Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`uploads/big${index}`, "x".repeat(20 * 1024 * 1024)])));
  await keepWriting(home, `const db = new (require(${JSON.stringify(path.dirname(createRequire(import.meta.url).resolve("better-sqlite3/package.json")))}))(file + "/sessions/registry.db");
    let turn = 0; const add = db.prepare("INSERT INTO files VALUES (?)");
    setInterval(() => { const name = "u" + (turn += 1); fs.writeFileSync(file + "/uploads/" + name, "x"); add.run(name); }, 2)`);

  const report = await snapshot(home);
  writer!.kill("SIGKILL");

  expect(report.status).toBe("ok");
  const restored = await restoredFrom(report.path);
  const copy = new Database(path.join(restored, "sessions", "registry.db"), { readonly: true });
  try {
    const rows = copy.prepare("SELECT path FROM files").all() as { path: string }[];
    expect(rows.filter((row) => !fs.existsSync(path.join(restored, "uploads", row.path)))).toEqual([]);
  } finally {
    copy.close();
  }
});

// Linux only: macOS and Windows do not accept such a name.
it.skipIf(process.platform !== "linux")("brings back names that are not UTF-8, or too long for a tar header", async () => {
  const home = makeHome(root, "alpha");
  const odd = Buffer.concat([Buffer.from(path.join(home, "files", "caf")), Buffer.from([0xe9])]);
  fs.mkdirSync(path.join(home, "files"));
  fs.mkdirSync(odd);
  fs.writeFileSync(Buffer.concat([odd, Buffer.from("/inside")]), "x");
  const long = `files/${"d".repeat(120)}/${"é".repeat(90)}`;
  writeFiles(home, { [long]: "long\n", "files/a\\b\nc": "odd\n" });
  fs.symlinkSync("t".repeat(150), path.join(home, "files", "link"));

  const report = await snapshot(home);
  // Twice: into nothing, and then over what the first one put there.
  const restored = await restoredFrom(report.path);
  await restoreSnapshot({ snapshot: report.path, home: restored, force: true });

  expect(report.status).toBe("ok");
  const names = (at: string) => fs.readdirSync(path.join(at, "files"), "latin1").sort();
  expect(names(restored)).toEqual(names(home));
  expect(fs.readFileSync(path.join(restored, long), "utf8")).toBe("long\n");
  fs.rmSync(odd, { recursive: true });
  fs.rmSync(Buffer.concat([Buffer.from(path.join(restored, "files", "caf")), Buffer.from([0xe9])]), { recursive: true });
  expect(inventory(path.join(restored, "files"))).toEqual(inventory(path.join(home, "files")));
});
