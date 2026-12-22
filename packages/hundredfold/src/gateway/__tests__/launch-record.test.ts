import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { launchRecordPath, launchUnderway, recordLaunch, resolveCliEntry } from "../launch-record.js";

// The same file the desktop shell's tests parse, so the two sides cannot drift apart.
const shellFixture = path.resolve(import.meta.dirname, "../../../../shell/src-tauri/src/local_gateway/fixtures/launch-record.json");

describe("launch record", () => {
  let dir: string;
  let registryPath: string;
  let one: string;
  let two: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-launch-"));
    registryPath = path.join(dir, "host", "instances.json");
    one = path.join(dir, "one");
    two = path.join(dir, "two");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = (home: string) => JSON.parse(fs.readFileSync(launchRecordPath(home, registryPath), "utf8"));
  const markIn = (home: string) => JSON.parse(fs.readFileSync(path.join(home, "launch.json"), "utf8"));

  it("records the node, entry point and PATH that launched a home's gateway", () => {
    const home = path.join(dir, "home");
    recordLaunch({ home, entry: "/opt/pkg/dist/bin/hundredfold.js", registryPath }, { PATH: "/a:/b" });
    const record = read(home);
    expect(record).toMatchObject({
      version: 1,
      home,
      node: process.execPath,
      nodeVersion: process.versions.node,
      entry: "/opt/pkg/dist/bin/hundredfold.js",
      path: "/a:/b",
    });
    expect(Object.keys(record).sort()).toEqual(Object.keys(JSON.parse(fs.readFileSync(shellFixture, "utf8"))).sort());
  });

  it("leaves only a mark in the home, never the paths, and ties the record to it", () => {
    recordLaunch({ home: one, entry: "/opt/pkg/hundredfold.js", registryPath }, { PATH: "/a" });
    expect(Object.keys(markIn(one)).sort()).toEqual(["container", "mark", "pid", "version"]);
    expect(markIn(one).mark).toBe(read(one).homeMark);
    // A link from the home to the record must not read as a mark.
    expect(read(one)).not.toHaveProperty("mark");
  });

  it("keeps one record per home, replaced on each launch with a new mark", () => {
    recordLaunch({ home: one, entry: "/e", registryPath }, { PATH: "/a" });
    recordLaunch({ home: two, entry: "/e", registryPath }, { PATH: "/a" });
    const first = read(one).homeMark;
    recordLaunch({ home: one, entry: "/e", registryPath }, { PATH: "/c" });
    expect(fs.readdirSync(path.dirname(launchRecordPath(one, registryPath)))).toHaveLength(2);
    expect(read(one).path).toBe("/c");
    expect(read(one).homeMark).not.toBe(first);
    expect(fs.readdirSync(one)).toEqual(["launch.json"]);
  });

  it("no longer matches this computer's record once a container has launched the home", () => {
    recordLaunch({ home: one, entry: "/e", registryPath }, { PATH: "/a" });
    // The container has its own registry; all it shares is the home.
    const inside = path.join(dir, "container", "instances.json");
    recordLaunch({ home: one, entry: "/app/e", registryPath: inside }, { PATH: "/b", HUNDREDFOLD_CONTAINER: "1" });
    expect(markIn(one).container).toBe(true);
    expect(markIn(one).mark).not.toBe(read(one).homeMark);
    expect(read(one).entry).toBe("/e");
  });

  it("replaces the mark but keeps no record when there is no built entry point", () => {
    recordLaunch({ home: one, entry: "/e", registryPath }, { PATH: "/a" });
    recordLaunch({ home: one, entry: null, registryPath });
    expect(read(one).entry).toBe("/e");
    expect(markIn(one).mark).not.toBe(read(one).homeMark);
  });

  it("does not throw when it cannot write", () => {
    fs.writeFileSync(path.join(dir, "host"), "a file where the directory would be");
    expect(() => recordLaunch({ home: one, entry: "/e", registryPath })).not.toThrow();
  });

  it("sees another process's launch while it is recent and alive", () => {
    const mark = (pid: number) => {
      fs.mkdirSync(one, { recursive: true });
      fs.writeFileSync(path.join(one, "launch.json"), JSON.stringify({ version: 1, mark: "m", pid, container: false }));
    };
    expect(launchUnderway(one)).toBe(false);
    mark(process.ppid);
    expect(launchUnderway(one)).toBe(true);
    // The process id may belong to something else by then.
    expect(launchUnderway(one, Date.now() + 10 * 60_000)).toBe(false);
    mark(process.pid);
    expect(launchUnderway(one)).toBe(false);
    mark(999_999_999);
    expect(launchUnderway(one)).toBe(false);
  });

  it("finds the built CLI entry beside the built module only", () => {
    const moduleFile = path.join(dir, "dist", "src", "gateway", "launch-record.js");
    expect(resolveCliEntry(pathToFileURL(moduleFile).href)).toBeNull();
    fs.mkdirSync(path.join(dir, "dist", "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "bin", "hundredfold.js"), "");
    expect(resolveCliEntry(pathToFileURL(moduleFile).href)).toBe(path.join(dir, "dist", "bin", "hundredfold.js"));
  });
});
