import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { addonFailureReport, isAddonLoadFailure } from "../runtime-guard.js";

const require = createRequire(import.meta.url);
const prebuilds = (name: string) => join(dirname(require.resolve(`${name}/package.json`)), "prebuilds");

describe("isAddonLoadFailure", () => {
  it("recognises a shipped binary the system's libc cannot load", () => {
    const err = Object.assign(new Error("/lib/libm.so.6: version `GLIBC_2.34' not found"), { code: "ERR_DLOPEN_FAILED" });
    expect(isAddonLoadFailure(err)).toBe(true);
  });

  it("recognises a platform with no shipped binary", () => {
    expect(isAddonLoadFailure(new Error("Cannot find module '/x/build/Release/better_sqlite3.node'"))).toBe(true);
    expect(isAddonLoadFailure(new Error("Failed to load native module: pty.node, checked: build/Release"))).toBe(true);
  });

  it("leaves every other error alone", () => {
    expect(isAddonLoadFailure(new Error("disk I/O error"))).toBe(false);
    expect(isAddonLoadFailure(new Error("Cannot find module 'left-pad'"))).toBe(false);
  });
});

describe("addonFailureReport", () => {
  it("gives the command that compiles the module, where it is installed", () => {
    expect(addonFailureReport("better-sqlite3", "boom", "/opt/bs3")).toContain('cd "/opt/bs3" && npm run build-release');
    expect(addonFailureReport("node-pty", "boom", "/opt/pty"))
      .toContain('cd "/opt/pty" && npx --yes node-gyp rebuild');
  });
});

// An install runs neither module's scripts, so the packages themselves have to carry everything.
describe("the installed native modules", () => {
  it.each(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"])(
    "ship binaries for %s",
    (target) => {
      expect(readdirSync(prebuilds("better-sqlite3"))).toContain(`${target}.node`);
      expect(readdirSync(join(prebuilds("node-pty"), target))).toContain(target.startsWith("win32") ? "conpty.node" : "pty.node");
    },
  );

  // node-pty 1.1.0 shipped it at 0644, and every macOS session died with "posix_spawnp failed.".
  it.skipIf(process.platform === "win32")("ship an executable macOS spawn-helper", () => {
    for (const target of ["darwin-x64", "darwin-arm64"]) {
      expect(statSync(join(prebuilds("node-pty"), target, "spawn-helper")).mode & 0o111).toBe(0o111);
    }
  });
});
