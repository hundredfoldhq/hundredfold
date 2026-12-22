import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { launchRecordPath, recordLaunch, resolveCliEntry } from "../launch-record.js";

// The same file the desktop shell's tests parse, so the two sides cannot drift apart.
const shellFixture = path.resolve(import.meta.dirname, "../../../../shell/src-tauri/src/local_gateway/fixtures/launch-record.json");

describe("launch record", () => {
  let dir: string;
  let registryPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-launch-"));
    registryPath = path.join(dir, "host", "instances.json");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = (home: string) => JSON.parse(fs.readFileSync(launchRecordPath(home, registryPath), "utf8"));

  it("records the node, entry point and PATH that launched a home's gateway", () => {
    const home = path.join(dir, "home");
    recordLaunch({ home, entry: "/opt/pkg/dist/bin/hundredfold.js", env: { PATH: "/a:/b" }, registryPath });
    const record = read(home);
    expect(record).toMatchObject({
      version: 1,
      home,
      node: process.execPath,
      nodeVersion: process.versions.node,
      entry: "/opt/pkg/dist/bin/hundredfold.js",
      path: "/a:/b",
      container: false,
    });
    expect(Object.keys(record).sort()).toEqual(Object.keys(JSON.parse(fs.readFileSync(shellFixture, "utf8"))).sort());
  });

  it("keeps one record per home, replaced on each launch, and says when it was written in a container", () => {
    recordLaunch({ home: "/h/one", entry: "/e", env: { PATH: "/a" }, registryPath });
    recordLaunch({ home: "/h/two", entry: "/e", env: { PATH: "/a" }, registryPath });
    recordLaunch({ home: "/h/one", entry: "/e", env: { PATH: "/c", HUNDREDFOLD_CONTAINER: "1" }, registryPath });
    expect(fs.readdirSync(path.dirname(launchRecordPath("/h/one", registryPath)))).toHaveLength(2);
    expect(read("/h/one")).toMatchObject({ path: "/c", container: true });
  });

  it("writes nothing when there is no built entry point, and does not throw when it cannot write", () => {
    recordLaunch({ home: "/h/one", entry: null, registryPath });
    expect(fs.existsSync(path.join(dir, "host"))).toBe(false);
    fs.writeFileSync(path.join(dir, "host"), "a file where the directory would be");
    expect(() => recordLaunch({ home: "/h/one", entry: "/e", registryPath })).not.toThrow();
  });

  it("finds the built CLI entry beside the built module only", () => {
    const moduleFile = path.join(dir, "dist", "src", "gateway", "launch-record.js");
    expect(resolveCliEntry(pathToFileURL(moduleFile).href)).toBeNull();
    fs.mkdirSync(path.join(dir, "dist", "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "bin", "hundredfold.js"), "");
    expect(resolveCliEntry(pathToFileURL(moduleFile).href)).toBe(path.join(dir, "dist", "bin", "hundredfold.js"));
  });
});
