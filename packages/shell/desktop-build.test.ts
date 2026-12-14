import { describe, expect, it } from "vitest"
import { BUNDLES, buildArgs } from "./scripts/desktop-build.mjs"

describe("desktop installers", () => {
  it("builds an installer on each of macOS, Windows and Linux", () => {
    expect(Object.keys(BUNDLES).sort()).toEqual(["darwin", "linux", "win32"])
    expect(buildArgs("darwin")).toContain("app,dmg")
    expect(buildArgs("win32")).toContain("nsis")
    expect(buildArgs("linux")).toContain("deb,appimage")
  })

  it("passes the shell's own config to every build", () => {
    for (const platform of Object.keys(BUNDLES)) {
      expect(buildArgs(platform)?.slice(0, 4)).toEqual(["tauri", "build", "--config", "src-tauri/tauri.conf.json"])
    }
  })

  it("names no desktop build for another OS", () => {
    expect(buildArgs("freebsd")).toBeNull()
    expect(buildArgs("android")).toBeNull()
  })

  it("lets --no-bundle build the binary alone, and passes other arguments on", () => {
    expect(buildArgs("linux", ["--no-bundle"])).not.toContain("--bundles")
    expect(buildArgs("linux", ["--debug"])).toEqual(expect.arrayContaining(["--bundles", "deb,appimage", "--debug"]))
  })
})
