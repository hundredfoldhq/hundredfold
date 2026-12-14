// Builds the unsigned desktop installers for the OS this runs on:
//
//   macOS    Hundredfold.app and a .dmg      (src-tauri/target/release/bundle/macos, .../dmg)
//   Windows  an NSIS setup .exe              (src-tauri/target/release/bundle/nsis)
//   Linux    a .deb and an .AppImage         (src-tauri/target/release/bundle/deb, .../appimage)
//
// A desktop installer is built on its own OS (the bundlers drive the platform's own tools), so this
// picks the bundle formats by `process.platform`. Signing, notarisation and publishing are not done here.
// Anything after the script's name goes to `cargo tauri build` (for instance `--no-bundle`, which
// builds the binary alone and wins over the formats named here).
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const BUNDLES = {
  darwin: ["app", "dmg"],
  win32: ["nsis"],
  linux: ["deb", "appimage"],
}

/** The `cargo tauri build` arguments for a platform and the caller's extra arguments, or null for a platform with no desktop target. */
export function buildArgs(platform, extra = []) {
  const bundles = BUNDLES[platform]
  if (!bundles) return null
  const base = ["tauri", "build", "--config", "src-tauri/tauri.conf.json"]
  return extra.includes("--no-bundle") ? [...base, ...extra] : [...base, "--bundles", bundles.join(","), ...extra]
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = buildArgs(process.platform, process.argv.slice(2))
  if (!args) {
    console.error(`@hundredfold/shell: there is no desktop build for ${process.platform} (macOS, Windows and Linux only)`)
    process.exit(1)
  }
  const shellRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
  const result = spawnSync("cargo", args, { cwd: shellRoot, stdio: "inherit", shell: process.platform === "win32" })
  if (result.error) {
    console.error(`@hundredfold/shell: could not run cargo (${result.error.message}); install Rust and the Tauri CLI 2 (cargo install tauri-cli --version "^2" --locked)`)
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}
