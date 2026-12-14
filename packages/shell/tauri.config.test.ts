import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const here = import.meta.dirname
const packageJson = JSON.parse(readFileSync(resolve(here, "package.json"), "utf8")) as {
  name: string
  scripts: Record<string, string>
}
const tauriConfig = JSON.parse(readFileSync(resolve(here, "src-tauri/tauri.conf.json"), "utf8")) as {
  identifier: string
  build: { frontendDist: string; beforeBuildCommand?: string }
  app: { windows: Array<{ label: string; url?: string }>; security: { csp: string | null } }
  plugins: { "deep-link": { desktop: { schemes: string[] }; mobile: Array<{ scheme: string[] }> } }
}
const mainCapability = JSON.parse(
  readFileSync(resolve(here, "src-tauri/capabilities/main.json"), "utf8"),
) as { windows: string[]; permissions: string[]; remote?: unknown }
const probeCapability = JSON.parse(
  readFileSync(resolve(here, "src-tauri/capabilities/probe.json"), "utf8"),
) as { windows: string[]; permissions: string[]; remote?: unknown }

describe("bundled Tauri shell", () => {
  it("is the one cross-platform shell package and builds the web bundle first", () => {
    expect(packageJson.name).toBe("@hundredfold/shell")
    expect(existsSync(resolve(here, "../shell-ios"))).toBe(false)
    // Every `tauri build`, `tauri ios build` and `tauri android build` stages a web bundle built from the same
    // checkout. The bundle is embedded in the binary, so a build that skipped this step ships whatever bundle
    // was last staged, however old: a phone build once carried a dashboard from before chat images learned to
    // load through the native transport, and showed every picture as broken.
    expect(tauriConfig.build.beforeBuildCommand).toBe("pnpm run build:frontend")
    expect(packageJson.scripts["build:frontend"]).toBe(
      "pnpm --filter @hundredfold/gateway-events build && pnpm --filter @hundredfold/web build && pnpm run prepare:frontend",
    )
    expect(packageJson.scripts["desktop:build"]).toBe("node scripts/desktop-build.mjs")
    expect(readFileSync(resolve(here, "scripts/desktop-build.mjs"), "utf8")).toContain('"tauri", "build"')
    expect(packageJson.scripts["desktop:build"]).not.toContain("HUNDREDFOLD_SHELL_SERVER_URL")
    // The native leg runs through a runner rather than inline `cargo test`: the crate
    // targets Apple platforms, so it must run on macOS and be skipped, loudly, elsewhere.
    expect(packageJson.scripts.test).toContain("scripts/test-native.mjs")
    const nativeRunner = readFileSync(resolve(here, "scripts/test-native.mjs"), "utf8")
    expect(nativeRunner).toContain("cargo")
    expect(nativeRunner).toContain("darwin")
  })

  it("loads local web assets in one main window under a strict CSP", () => {
    expect(tauriConfig.build.frontendDist).toBe("../dist/web")
    expect(tauriConfig.app.windows).toEqual([])
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    expect(library).toContain('WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))')
    expect(library).toContain(".on_navigation(")
    expect(library).toContain(".on_new_window(")
    expect(tauriConfig.app.security.csp).toEqual(expect.any(String))
    expect(tauriConfig.app.security.csp).toContain("default-src 'self'")
    expect(tauriConfig.app.security.csp).toContain("connect-src ipc: http://ipc.localhost")
    expect(tauriConfig.app.security.csp).not.toMatch(/https?:\/\/(?!ipc\.localhost)/)
  })

  it("keeps initialized iOS and Android projects behind one mobile entry point", () => {
    const manifest = readFileSync(resolve(here, "src-tauri/Cargo.toml"), "utf8")
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    expect(manifest).toContain('crate-type = ["staticlib", "cdylib", "rlib"]')
    expect(library).toContain("#[cfg_attr(mobile, tauri::mobile_entry_point)]")
    expect(existsSync(resolve(here, "src-tauri/gen/apple/project.yml"))).toBe(true)
    expect(existsSync(resolve(here, "src-tauri/gen/android/settings.gradle"))).toBe(true)
    expect(tauriConfig.identifier).toBe("run.hundredfold.shell")
    expect(tauriConfig.plugins["deep-link"].desktop.schemes).toEqual(["hundredfold"])
    expect(tauriConfig.plugins["deep-link"].mobile[0]?.scheme).toEqual(["hundredfold"])
  })

  it("keeps main and probe capabilities local, separate, and narrow", () => {
    expect(mainCapability.windows).toEqual(["main"])
    expect(mainCapability.remote).toBeUndefined()
    expect(mainCapability.permissions).toEqual(["core:default"])
    expect(probeCapability.windows).toEqual(["probe"])
    expect(probeCapability.remote).toBeUndefined()
    expect(probeCapability.permissions).toEqual(["core:default"])
  })

  it("registers the workspace record commands next to the gateway commands, for the main window only", () => {
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    const record = readFileSync(resolve(here, "src-tauri/src/workspace_state.rs"), "utf8")
    // Both handler lists (desktop and mobile) carry both commands.
    expect(library.match(/workspace_state::workspace_state_read/g)).toHaveLength(2)
    expect(library.match(/workspace_state::workspace_state_write/g)).toHaveLength(2)
    expect(library).toContain("readWorkspaceState: () => internals.invoke('workspace_state_read', {})")
    expect(library).toContain("writeWorkspaceState: (input) => invoke('workspace_state_write', input)")
    // Each command confines itself to the local main window like the others, and the file holds no credential.
    expect(record.match(/confine\(&window\)\?;/g)).toHaveLength(2)
    expect(record).not.toMatch(/crate::credentials|GatewayCredential|cookie_header|NativeState/)
  })

  it("contains no generated remote-window configuration path", () => {
    const sources = ["package.json", "src-tauri/tauri.conf.json", "src-tauri/src/lib.rs"]
      .map((path) => readFileSync(resolve(here, path), "utf8"))
      .join("\n")
    expect(sources).not.toContain("HUNDREDFOLD_SHELL_SERVER_URL")
    expect(sources).not.toContain("tauri.conf.gen.json")
  })
})
