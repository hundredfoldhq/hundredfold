import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POSIX_MODES_SUPPORTED } from "../../shared/test-support/posix-mode.js";
import { SAVED, SKIPPED } from "../coverage.js";
import { copyDatabases } from "../databases.js";
import { readManifest } from "../manifest.js";
import { restoreSnapshot } from "../restore.js";
import { createSnapshot } from "../snapshot.js";
import type { Entry } from "../survey.js";
import { makeHome } from "./fixture.js";
import { inventory, writeFiles } from "./home-fixture.js";

let root: string;
const AT = new Date("2026-09-01T03:00:00.000Z");

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-coverage-")); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  fs.rmSync(root, { recursive: true, force: true });
});

async function roundTrip(home: string) {
  const report = await createSnapshot({ name: "alpha", home }, path.join(root, "backups"), AT);
  expect(report.error).toBeUndefined();
  const restored = path.join(root, "restored");
  await restoreSnapshot({ snapshot: report.path, home: restored });
  return { report, restored };
}

/** What people and the gateway put in a home that a snapshot must bring back. */
const USER_DATA: Record<string, string> = {
  "CLAUDE.md": "# Instructions\n",
  "board-walk.md": "pick up the oldest first\n",
  "calendar/operator.md": "keep mornings free\n",
  "skills.json": "[]\n",
  ".hundredfold-template-skills.json": '{"version":"1","skills":[]}',
  "files/f1/report.pdf": "a managed file\n",
  "files/f1/tmp": "a file that happens to be called tmp\n",
  "uploads/2026-09-01/s1/photo.png": "an upload\n",
  "attachments/ab/abcdef": "an attachment\n",
  "apps/tracker/app.tsx": "export default () => null\n",
  "app-data/tracker/tmp/kept.txt": "an app's own file\n",
  "plugins/demo/plugin.json": "{}\n",
  "scripts/nightly.sh": "#!/bin/sh\n",
  "connectors/notes.txt": "operator notes\n",
  "knowledge/uploads/scan.txt": "a folder called uploads\n",
  ".claude/settings.local.json": "{}\n",
  ".migration-backups/1/CLAUDE.md": "# Before the upgrade\n",
  "state/board-walk-job.json": "{}\n",
  "sessions/s1/pi-session/session.jsonl": "{}\n",
};

const NOT_SAVED: Record<string, string> = {
  "logs/gateway.log": "log\n",
  "cache/image/a.png": "cache\n",
  "models/voice/model.bin": "weights\n",
  "tmp/mcp/s1.json": "{}\n",
  "attachments/tmp/stage-1": "half an upload\n",
  "apps/tracker/node_modules/dep/index.js": "dep\n",
  "state/pty-snapshots/s1": "screen\n",
  "state/home-move-pending.json": "{}\n",
  "auth-devices.json": "[]\n",
  ".whatsapp-auth/creds.json": "{}\n",
  "gateway.pid": "1\n",
  "launch.json": "{}\n",
  "pair-challenge-abc": "x\n",
};

describe("what a snapshot holds", () => {
  it("brings user data back with its contents and modes, and leaves the rest behind", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { ...USER_DATA, ...NOT_SAVED });
    fs.symlinkSync("CLAUDE.md", path.join(home, "AGENTS.md"));
    fs.chmodSync(path.join(home, "scripts", "nightly.sh"), 0o750);
    fs.chmodSync(path.join(home, "files", "f1", "report.pdf"), 0o664);

    const { report, restored } = await roundTrip(home);

    const source = inventory(home);
    const copy = inventory(restored);
    for (const file of [...Object.keys(USER_DATA), "AGENTS.md"]) expect(copy[file], file).toBe(source[file]);
    for (const file of Object.keys(NOT_SAVED)) expect(copy[file], file).toBeUndefined();
    expect(report.notSaved).toBeUndefined();
  });

  it("names what no rule covers instead of leaving it out quietly", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(home, { "invented/data.txt": "x", "notes.txt": "x", "sessions/s1/new-engine/turn.json": "x" });

    const { report, restored } = await roundTrip(home);

    expect(report.notSaved).toEqual(["invented", "notes.txt", "sessions/s1/new-engine"]);
    expect(fs.existsSync(path.join(restored, "invented"))).toBe(false);
  });

  // The guard for the next directory: whatever the gateway declares under its home
  // must come back from a snapshot, or be left out for a written reason.
  it("has a decision for every path the gateway declares under its home", async () => {
    const home = makeHome(root, "alpha");
    vi.stubEnv("HUNDREDFOLD_HOME", home);
    vi.resetModules();
    const declared = Object.values(await import("../../shared/paths.js"))
      .filter((value): value is string => typeof value === "string" && value.startsWith(`${home}${path.sep}`))
      .map((value) => path.relative(home, value).split(path.sep).join("/"));
    expect(declared.length).toBeGreaterThan(20);
    const markers: string[] = [];
    for (const relative of declared) {
      if (relative.startsWith("sessions/")) continue; // The registry has its own tests; its siblings are not archived.
      const isFile = /\.(yaml|json|jsonl|pid|mjs|db)$/.test(relative);
      const marker = isFile ? relative : `${relative}/marker`;
      if (!fs.existsSync(path.join(home, marker))) writeFiles(home, { [marker]: "{}" });
      markers.push(marker);
    }

    const { report, restored } = await roundTrip(home);

    expect(report.notSaved).toBeUndefined();
    for (const marker of markers) {
      const [top, second] = marker.split("/");
      const leftOutOnPurpose = Object.hasOwn(SKIPPED, top!) || (SAVED[top!]?.without ?? []).includes(second!);
      expect(fs.existsSync(path.join(restored, marker)), marker).toBe(!leftOutOnPurpose);
    }
  });

  it.skipIf(!POSIX_MODES_SUPPORTED)("says when a saved folder is only a link to somewhere else", async () => {
    const home = makeHome(root, "alpha");
    writeFiles(root, { "disk/ab/abcdef": "kept on another disk\n" });
    fs.symlinkSync(path.join(root, "disk"), path.join(home, "attachments"));

    const { report } = await roundTrip(home);

    expect(report.linkedOnly).toEqual(["attachments"]);
  });

  it.skipIf(!POSIX_MODES_SUPPORTED)("says when a saved folder is a link to nothing, as on a disk that is not mounted", async () => {
    const home = makeHome(root, "alpha");
    fs.symlinkSync(path.join(root, "unmounted"), path.join(home, "attachments"));

    const { report } = await roundTrip(home);

    expect(report.linkedOnly).toEqual(["attachments"]);
  });
});

describe("databases outside the registry", () => {
  const openInUse = (file: string): Database.Database => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE rows (id INTEGER PRIMARY KEY, v TEXT)");
    db.prepare("INSERT INTO rows (v) VALUES (?)").run("still only in the write-ahead log");
    return db;
  };

  it("copies them through SQLite, without their sidecars", async () => {
    const home = makeHome(root, "alpha");
    const names = ["app-data/tracker/store.db", "knowledge/index [1].sqlite"];
    const open = names.map((name) => openInUse(path.join(home, name)));
    try {
      const { report, restored } = await roundTrip(home);

      expect(readManifest(report.path)).toMatchObject({ schemaVersion: 2 });
      expect(readManifest(report.path).databases?.sort()).toEqual(names);
      for (const name of names) {
        expect(fs.existsSync(path.join(restored, `${name}-wal`)), name).toBe(false);
        const copy = new Database(path.join(restored, name), { readonly: true });
        try {
          expect(copy.prepare("SELECT v FROM rows").all()).toEqual([{ v: "still only in the write-ahead log" }]);
        } finally {
          copy.close();
        }
      }
    } finally {
      for (const db of open) db.close();
    }
  });

  it("saves a folder that is only named like what goes beside one", async () => {
    const home = makeHome(root, "alpha");
    openInUse(path.join(home, "app-data", "store.db")).close();
    writeFiles(home, { "app-data/store.db-journal/entry.md": "kept\n" });

    const { restored } = await roundTrip(home);

    expect(fs.readFileSync(path.join(restored, "app-data", "store.db-journal", "entry.md"), "utf8")).toBe("kept\n");
  });

  it("saves a damaged database byte for byte and says so, and still saves the rest", async () => {
    const home = makeHome(root, "alpha");
    const contents = `SQLite format 3\0${"x".repeat(200)}`;
    writeFiles(home, { "app-data/tracker/broken.db": contents, "CLAUDE.md": "kept\n" });

    const { report, restored } = await roundTrip(home);

    expect(report.unreadableDatabases).toEqual(["app-data/tracker/broken.db"]);
    expect(fs.readFileSync(path.join(restored, "app-data", "tracker", "broken.db"), "utf8")).toBe(contents);
    expect(fs.existsSync(path.join(restored, "CLAUDE.md"))).toBe(true);
  });

  it("passes over a database removed since it was listed, without creating it again", async () => {
    const home = makeHome(root, "alpha");
    const entry: Entry = { path: "app-data/tracker/gone.db" };

    const result = await copyDatabases(home, [{ entry, sidecars: [] }], path.join(root, "staging"));

    expect(result).toEqual({ saved: [], unreadable: [], gaps: [] });
    expect(entry.leftOut).toBe(true);
    expect(fs.existsSync(path.join(home, "app-data"))).toBe(false);
  });

  // The folder is there, so opening the file without `fileMustExist` would make an empty database in it.
  it("does not create a database that was removed from a folder that is still there", async () => {
    const home = makeHome(root, "alpha");
    fs.mkdirSync(path.join(home, "app-data", "tracker"), { recursive: true });

    await copyDatabases(home, [{ entry: { path: "app-data/tracker/gone.db" }, sidecars: [] }], path.join(root, "staging"));

    expect(fs.readdirSync(path.join(home, "app-data", "tracker"))).toEqual([]);
  });
});
