import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBackupRestore } from "../../cli/backup.js";
import { CREDENTIAL_DIR_MARKER } from "../../shared/credential-dir.js";
import { readKnowledgeFile } from "../../notes/store.js";
import { assessFileRead, readLocalFileForIngestion } from "../../shared/file-read-policy.js";
import { POSIX_MODES_SUPPORTED } from "../../shared/test-support/posix-mode.js";
import { restoreSnapshot } from "../restore.js";
import { createSnapshot } from "../snapshot.js";
import { makeHome } from "./fixture.js";

const AT = new Date("2026-09-01T03:00:00.000Z");
const modesBind = POSIX_MODES_SUPPORTED && process.getuid?.() !== 0;

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-reads-")); });
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/** The files in the home's work folders, as paths below the home. */
function workFiles(home: string, relative = ""): string[] {
  return fs.readdirSync(path.join(home, relative), { withFileTypes: true }).flatMap((entry) => {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return workFiles(home, child);
    return entry.isFile() && child.startsWith(".restore-") ? [child] : [];
  });
}

/** Which of the ways to read `relative` would give it out. */
function readableBy(home: string, relative: string): string[] {
  const file = path.join(home, relative);
  const opts = { hundredfoldHome: home };
  return [
    ...(assessFileRead(file, opts).allowed ? [`policy ${relative}`] : []),
    ...(readLocalFileForIngestion(file, Number.MAX_SAFE_INTEGER, opts).ok ? [`attach ${relative}`] : []),
    ...(readKnowledgeFile(relative, home).ok ? [`knowledge ${relative}`] : []),
  ];
}

describe("the work folders of a restore", () => {
  // Looked at before every move, which is what a restore killed there would leave behind.
  it("never hold a file that can be read or attached", async () => {
    const taken = (await createSnapshot({ name: "alpha", home: makeHome(root, "alpha") }, path.join(root, "backups"), AT)).path;
    const target = makeHome(root, "target");
    const seen = new Set<string>();
    const readable = new Set<string>();
    const rename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      for (const file of workFiles(target)) {
        seen.add(file.slice(file.indexOf("/") + 1));
        for (const way of readableBy(target, file)) readable.add(way);
      }
      rename(from, to);
    });

    await restoreSnapshot({ snapshot: taken, home: target, force: true });

    expect([...seen]).toEqual(expect.arrayContaining([
      "registry.db", "tree/config.yaml", "tree/secrets/api-keys.json",
      "replaced/config.yaml", "replaced/secrets/api-keys.json", "replaced/sessions/registry.db",
    ]));
    expect([...readable]).toEqual([]);
  });
});

describe("a credential entry that was a link, after a restore", () => {
  const dirLink = process.platform === "win32" ? "junction" : "dir";

  async function snapshot(): Promise<string> {
    return (await createSnapshot({ name: "alpha", home: makeHome(root, "alpha") }, path.join(root, "backups"), AT)).path;
  }

  /** A home whose `secrets` is a link to `vault`, which holds a key. */
  function linkSecrets(vault = path.join(root, "vault")): { target: string; vault: string; key: string } {
    const target = makeHome(root, "target");
    const key = path.join(vault, "old-key.txt");
    fs.mkdirSync(vault, { recursive: true });
    fs.writeFileSync(key, "not-a-real-key");
    fs.rmSync(path.join(target, "secrets"), { recursive: true });
    fs.symlinkSync(vault, path.join(target, "secrets"), dirLink);
    return { target, vault: fs.realpathSync(vault), key };
  }

  const allowed = (file: string, home: string) => assessFileRead(file, { hundredfoldHome: home }).allowed;

  it("keeps the folder it pointed at out of file reads, and says it is still there", async () => {
    const { target, vault, key } = linkSecrets();
    expect(allowed(key, target)).toBe(false);

    const result = await restoreSnapshot({ snapshot: await snapshot(), home: target, force: true });

    expect(fs.lstatSync(path.join(target, "secrets")).isSymbolicLink()).toBe(false);
    expect(allowed(key, target)).toBe(false);
    expect(result.oldLinks).toEqual([{ entry: "secrets", target: vault, readable: false, missing: false, holdsHome: false }]);
  });

  it("names the old folder when restoring from the command line", async () => {
    const { target, vault } = linkSecrets();
    const taken = await snapshot();
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await runBackupRestore(taken, { home: target, force: true });

    expect(lines.mock.calls.flat()).toContainEqual(expect.stringContaining(`${vault} is still there. File reads still refuse it.`));
  });

  it("leaves no mark when the restore fails", async () => {
    const { target, vault } = linkSecrets();
    const taken = await snapshot();
    const rename = fs.renameSync.bind(fs);
    let marked = false;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (from.toString() === path.join(target, "secrets")) {
        marked = fs.existsSync(path.join(vault, CREDENTIAL_DIR_MARKER));
        throw new Error("no space");
      }
      rename(from, to);
    });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow("no space");

    expect(marked).toBe(true);
    expect(fs.existsSync(path.join(vault, CREDENTIAL_DIR_MARKER))).toBe(false);
  });

  it("leaves a mark that was already there when the restore fails", async () => {
    const { target, vault } = linkSecrets();
    fs.writeFileSync(path.join(vault, CREDENTIAL_DIR_MARKER), "");
    const taken = await snapshot();
    const rename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (from.toString() === path.join(target, "secrets")) throw new Error("no space");
      rename(from, to);
    });

    await expect(restoreSnapshot({ snapshot: taken, home: target, force: true })).rejects.toThrow("no space");

    expect(fs.existsSync(path.join(vault, CREDENTIAL_DIR_MARKER))).toBe(true);
  });

  // A mark there would refuse every read below it.
  it("does not mark a folder that holds the home, and does not say to delete it", async () => {
    const { target, vault, key } = linkSecrets(root);
    const taken = await snapshot();
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await runBackupRestore(taken, { home: target, force: true });

    expect(fs.existsSync(path.join(vault, CREDENTIAL_DIR_MARKER))).toBe(false);
    expect(allowed(key, target)).toBe(true);
    const line = lines.mock.calls.flat().find((text) => String(text).startsWith("secrets was a link"));
    expect(line).toContain("file reads no longer refuse it. It holds your home or the instance folder, so do not delete it");
    expect(line).not.toMatch(/Delete it/);
  });

  // Its own name is refused, which says nothing of the files in it.
  it.skipIf(!modesBind)("says a folder it could not mark can be read, whatever the folder is called", async () => {
    const { target, vault, key } = linkSecrets(path.join(root, "credentials"));
    const taken = await snapshot();
    fs.chmodSync(vault, 0o500);
    try {
      const result = await restoreSnapshot({ snapshot: taken, home: target, force: true });

      expect(allowed(key, target)).toBe(true);
      expect(result.oldLinks).toEqual([{ entry: "secrets", target: vault, readable: true, missing: false, holdsHome: false }]);
    } finally {
      fs.chmodSync(vault, 0o700); // Or the clean-up cannot empty it.
    }
  });

  it("names a folder that is away, and says it will be readable when it is back", async () => {
    const { target, vault, key } = linkSecrets();
    const taken = await snapshot();
    fs.renameSync(vault, `${vault}-away`);
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await runBackupRestore(taken, { home: target, force: true });
    fs.renameSync(`${vault}-away`, vault);

    expect(allowed(key, target)).toBe(true);
    expect(lines.mock.calls.flat()).toContainEqual(
      expect.stringContaining(`${vault} cannot be reached now. Once it is back, file reads will not refuse it.`),
    );
  });

  it("says that a linked file it replaced can be read", async () => {
    const target = makeHome(root, "target");
    const old = path.join(root, "settings.yaml");
    fs.renameSync(path.join(target, "config.yaml"), old);
    fs.symlinkSync(old, path.join(target, "config.yaml"), "file");
    expect(allowed(old, target)).toBe(false);

    const result = await restoreSnapshot({ snapshot: await snapshot(), home: target, force: true });

    expect(result.oldLinks).toEqual([
      { entry: "config.yaml", target: fs.realpathSync(old), readable: true, missing: false, holdsHome: false },
    ]);
  });

  it.each(["there", "away"])("says nothing about a link the restore keeps, with its folder %s", async (folder) => {
    const target = makeHome(root, "target");
    const link = path.join(root, "whatsapp");
    fs.mkdirSync(link);
    fs.symlinkSync(link, path.join(target, ".whatsapp-auth"), dirLink);
    if (folder === "away") fs.rmdirSync(link);

    const result = await restoreSnapshot({ snapshot: await snapshot(), home: target, force: true });

    expect(result.oldLinks).toEqual([]);
    if (folder === "there") expect(fs.readdirSync(link)).toEqual([]);
  });
});
