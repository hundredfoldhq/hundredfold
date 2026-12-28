import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readKnowledgeFile } from "../../notes/store.js";
import { assessFileRead, readLocalFileForIngestion } from "../../shared/file-read-policy.js";
import { restoreSnapshot } from "../restore.js";
import { createSnapshot } from "../snapshot.js";
import { makeHome } from "./fixture.js";

const AT = new Date("2026-09-01T03:00:00.000Z");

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
