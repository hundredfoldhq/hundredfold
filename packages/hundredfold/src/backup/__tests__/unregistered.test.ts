import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBackup, runBackupList, runBackupRestore } from "../../cli/backup.js";
import { POSIX_MODES_SUPPORTED } from "../../shared/test-support/posix-mode.js";
import { INSTANCE_DIRECTORY_SCHEMA_VERSION } from "../../instances/directory.js";
import { readManifest } from "../manifest.js";
import { resolveBackupTargets } from "../targets.js";
import { makeHome } from "./fixture.js";
import { writeFiles } from "./home-fixture.js";

let root: string;
let logged: string[];
let previousExitCode: typeof process.exitCode;

/** A machine on which `hundredfold list` has never run: no instance list at all. */
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-unregistered-"));
  logged = [];
  previousExitCode = process.exitCode;
  process.exitCode = 0;
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("XDG_CONFIG_HOME", path.join(root, ".config"));
  vi.stubEnv("APPDATA", path.join(root, "AppData"));
  vi.stubEnv("HUNDREDFOLD_HOME", path.join(root, ".hundredfold"));
  vi.stubEnv("HUNDREDFOLD_INSTANCE", "");
  vi.stubEnv("HUNDREDFOLD_INSTANCES_REGISTRY", path.join(root, "instances.json"));
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => { logged.push(line); });
  }
});

afterEach(() => {
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const run = (json = false) => runBackup({ root: path.join(root, "backups"), json });
const report = () => JSON.parse(logged.join("")) as { status: string; error?: string; targets: { name: string; status: string }[] };
const register = (homes: Record<string, string>): void => {
  fs.writeFileSync(path.join(root, "instances.json"), JSON.stringify({
    schemaVersion: INSTANCE_DIRECTORY_SCHEMA_VERSION,
    instances: Object.entries(homes).map(([name, home], index) => ({
      id: `id-${index}`, name, port: 7900 + index, home, createdAt: "2020-01-01T00:00:00.000Z",
    })),
  }));
};

describe("backup run with nothing registered", () => {
  it("saves the default instance", async () => {
    makeHome(root, ".hundredfold");

    await run(true);

    expect(report()).toMatchObject({ status: "ok", targets: [{ name: "hundredfold", status: "ok" }] });
    expect(process.exitCode).toBe(0);
  });

  it("says why and exits non-zero when there is nothing to save", async () => {
    await run();

    expect(process.exitCode).toBe(1);
    expect(logged.join("\n")).toContain(`nothing to back up`);
    expect(logged.join("\n")).toContain(path.join(root, ".hundredfold"));
  });

  it.skipIf(!POSIX_MODES_SUPPORTED || process.getuid?.() === 0)("names a file it could not read, exits with a code of its own, and keeps the snapshot", async () => {
    const home = makeHome(root, ".hundredfold");
    writeFiles(home, { "app-data/tracker/key": "x" });
    fs.chmodSync(path.join(home, "app-data", "tracker", "key"), 0o000);

    await run();

    expect(process.exitCode).toBe(3);
    expect(logged.join("\n")).toMatch(/^INCOMPLETE {2}hundredfold {2}[\d.]+ MB\n {4}could not be saved: app-data\/tracker\/key \(permission denied\)/);
    const taken = path.join(root, "backups", "hundredfold", `${new Date().toISOString().slice(0, 10)}-incomplete`);
    expect(readManifest(taken).couldNotSave).toHaveLength(1);

    logged = [];
    runBackupList({ root: path.join(root, "backups") });
    expect(logged).toEqual([expect.stringMatching(/^hundredfold {2}\d{4}-\d\d-\d\d {2}.* {2}incomplete$/)]);

    logged = [];
    await runBackupRestore(taken, { home: path.join(root, "restored") });
    expect(logged[0]).toContain("This snapshot is incomplete:\n    could not be saved: app-data/tracker/key (permission denied)");
    expect(logged[1]).toContain("Restored hundredfold");
  });

  it("says the same in --json", async () => {
    await run(true);

    expect(process.exitCode).toBe(1);
    expect(report()).toMatchObject({ status: "failed", targets: [] });
    expect(report().error).toContain("nothing to back up");
  });

  it("saves the default instance when only other instances are registered", async () => {
    makeHome(root, ".hundredfold");
    register({ other: makeHome(root, "other") });

    await run(true);

    expect(report().targets.map((target) => target.name)).toEqual(["other", "hundredfold"]);
  });

  it("never lets a run pointed at another home replace the default instance's snapshot", async () => {
    const standard = makeHome(root, ".hundredfold");
    // A second home whose folder has the default's name.
    const other = makeHome(path.join(root, "elsewhere"), "hundredfold");

    await run(true);
    logged = [];
    vi.stubEnv("HUNDREDFOLD_HOME", other);
    await run(true);

    const names = report().targets.map((target) => target.name);
    expect(names).toEqual([expect.stringMatching(/^hundredfold-[0-9a-f]{8}$/), "hundredfold"]);
    const taken = (name: string) => readManifest(path.join(root, "backups", name, new Date().toISOString().slice(0, 10))).home;
    expect(taken("hundredfold")).toBe(standard);
    expect(taken(names[0]!)).toBe(other);
  });
});

describe("homes saved whether or not they are registered", () => {
  it("lists a home once, and never gives two homes one snapshot directory", () => {
    const standard = makeHome(root, ".hundredfold");
    const listed = makeHome(root, "listed");
    const other = makeHome(root, "other");
    register({ hundredfold: listed });
    const resolve = () => resolveBackupTargets({ always: [listed, other, standard, path.join(root, "gone")] });

    const names = resolve().map((target) => target.name);
    expect(resolve().map((target) => target.home)).toEqual([listed, other, standard]);
    expect(names).toEqual(["hundredfold", expect.stringMatching(/^other-[0-9a-f]{8}$/), expect.stringMatching(/^hundredfold-[0-9a-f]{8}$/)]);
    expect(resolve().map((target) => target.name)).toEqual(names);
  });

  // Its snapshots are still in the folder of its name, and retention would treat the two homes as one.
  it("does not take the name of an instance whose home is not there right now", () => {
    const standard = makeHome(root, ".hundredfold");
    register({ hundredfold: path.join(root, "unmounted", "home") });

    expect(resolveBackupTargets({ always: [standard] })).toEqual([{ name: expect.stringMatching(/^hundredfold-[0-9a-f]{8}$/) as string, home: standard }]);
  });
});
