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
  productName: string
  bundle: { icon: string[] }
  build: { frontendDist: string; beforeBuildCommand?: string }
  app: { windows: Array<{ label: string; url?: string }>; security: { csp: string | null } }
  plugins: { "deep-link": { desktop: { schemes: string[] }; mobile: Array<{ scheme: string[] }> } }
}
const mainCapability = JSON.parse(
  readFileSync(resolve(here, "src-tauri/capabilities/main.json"), "utf8"),
) as { windows: string[]; permissions: string[]; remote?: unknown }
const phoneNoticesCapability = JSON.parse(
  readFileSync(resolve(here, "src-tauri/capabilities/phone-notices.json"), "utf8"),
)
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
    expect(tauriConfig.app.security.csp).not.toMatch(/https?:\/\/(?!ipc\.localhost)/)
    // The PDF viewer's library reads its CMap, font and wasm data files with fetch(), so connect-src names the
    // bundled app origin. 'self' there is the shell's own origin: gateway traffic still goes through the IPC
    // transport, so no wildcard, scheme-wide source or gateway origin may appear.
    const connectSrc = (tauriConfig.app.security.csp as string)
      .split(";")
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith("connect-src "))
    expect(connectSrc).toBe("connect-src 'self' ipc: http://ipc.localhost")
    const sources = (connectSrc as string).split(/\s+/).slice(1)
    expect(sources).toContain("'self'")
    for (const source of sources) {
      expect(source).not.toContain("*")
      expect(source).not.toMatch(/^https?:$/)
      expect(source).not.toMatch(/^wss?:/)
      if (/^https?:\/\//.test(source)) expect(source).toBe("http://ipc.localhost")
    }
  })

  it("leaves drag and drop over the main window to the page", () => {
    // Tauri's native drag and drop handler claims every drag over the web view on macOS (and Windows) to report
    // file paths, so WebKit never fires dragover or drop and the page's tab drag, split drops and file drops all fail.
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    const start = library.indexOf("WebviewWindowBuilder::new(app, MAIN_WINDOW")
    const mainWindow = library.slice(start, library.indexOf(".build()?;", start))
    expect(mainWindow).toContain(".disable_drag_drop_handler()")
  })

  it("lets the page use the microphone on each desktop OS", () => {
    // macOS stops an app that asks for the microphone without saying why, and denies it for good; the text
    // is what the system prompt shows. Tauri merges this file into the bundle's Info.plist.
    const plist = readFileSync(resolve(here, "src-tauri/Info.plist"), "utf8")
    expect(plist).toMatch(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]+<\/string>/)
    // WebKitGTK refuses a microphone request nobody answers, so on Linux the shell answers it.
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    expect(library).toContain("linux_media::install(&window)")
    const manifest = readFileSync(resolve(here, "src-tauri/Cargo.toml"), "utf8")
    expect(manifest).toMatch(/\[target\.'cfg\(target_os = "linux"\)'\.dependencies\][^[]*webkit2gtk = /)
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
    // The page draws its own title bar, so the main window may also start a drag, minimise, toggle maximise and
    // close itself. The maximised and fullscreen reads, the resize event, and the double-click maximise the drag
    // script uses are already in core:default. Nothing else: CSP and every other permission are unchanged.
    expect(mainCapability.permissions).toEqual([
      "core:default",
      "core:window:allow-start-dragging",
      "core:window:allow-minimize",
      "core:window:allow-toggle-maximize",
      "core:window:allow-close",
    ])
    expect(probeCapability.windows).toEqual(["probe"])
    expect(probeCapability.remote).toBeUndefined()
    expect(probeCapability.permissions).toEqual(["core:default"])
  })

  it("lets a phone schedule its own notifications and nothing else of the plugin, on phones only", () => {
    expect(phoneNoticesCapability.windows).toEqual(["main"])
    expect(phoneNoticesCapability.remote).toBeUndefined()
    expect(phoneNoticesCapability.platforms).toEqual(["android", "iOS"])
    // Every one is a local notification command: nothing that registers with a push service.
    expect(phoneNoticesCapability.permissions).toEqual([
      "notification:allow-notify",
      "notification:allow-get-pending",
      "notification:allow-cancel",
      "notification:allow-remove-active",
      "notification:allow-is-permission-granted",
      "notification:allow-request-permission",
      "notification:allow-create-channel",
      "notification:allow-register-listener",
    ])
    const manifest = readFileSync(resolve(here, "src-tauri/Cargo.toml"), "utf8")
    expect(manifest).toMatch(/tauri-plugin-notification = \{ version = "=\d/)
    // The local-notification plugin alone: no Firebase, FCM or APNs crate.
    expect(manifest).not.toMatch(/firebase|fcm|apns|onesignal/i)
  })

  it("hands the window's frame to the page: no OS title bar, never restored from a saved one", () => {
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    const chrome = readFileSync(resolve(here, "src-tauri/src/window_chrome.rs"), "utf8")
    // The one place the main window's builder is configured for its frame, behind desktop only.
    expect(library).toContain("window_chrome::apply(builder, page_rounds_corners)")
    // Only the body of `apply` counts: the builder trait and the Rust tests below name the same calls.
    const apply = chrome.slice(chrome.indexOf("pub fn apply<"), chrome.indexOf("#[cfg(test)]"))
    expect(apply).toContain(".decorations(settings().decorations)")
    expect(apply).toContain("tauri::TitleBarStyle::Overlay")
    expect(apply).toContain(".hidden_title(true)")
    expect(apply).toContain(".traffic_light_position(")
    // The window-state plugin would put a saved `decorated: true` back on the next launch.
    expect(library).toContain(".with_state_flags(window_state_flags())")
    expect(library).toContain("StateFlags::all() - tauri_plugin_window_state::StateFlags::DECORATIONS")
    // A menu bar inside an undecorated window would sit above the page's own top row; its shortcuts stay.
    expect(readFileSync(resolve(here, "src-tauri/src/menu.rs"), "utf8")).toContain("window.hide_menu()")
    expect(library).toContain("menu::hide_bar(&window.window())")
  })

  it("keeps the macOS buttons and the page's top row on one measure", () => {
    const chrome = readFileSync(resolve(here, "src-tauri/src/window_chrome.rs"), "utf8")
    const css = readFileSync(resolve(here, "../web/src/components/shell/window-chrome/window-chrome.css"), "utf8")
    const rust = (name: string) => Number(new RegExp(`pub const ${name}: f64 = ([0-9.]+);`).exec(chrome)?.[1])
    expect(css).toContain(`--window-top-row-height: ${rust("TOP_ROW_HEIGHT")}px;`)
    // Their middle is the middle of a pane's 34px bar, 8px below the window's edge.
    expect(rust("TOP_ROW_MIDDLE")).toBe(8 + 34 / 2)
    expect(rust("TOP_ROW_HEIGHT")).toBe(8 + 34)
    expect(chrome).toContain("TRAFFIC_LIGHT_CENTER_Y: f64 = TOP_ROW_MIDDLE;")
  })

  it("has the page keep clear of the macOS buttons: their right edge, then a 16px gutter", () => {
    const chrome = readFileSync(resolve(here, "src-tauri/src/window_chrome.rs"), "utf8")
    const css = readFileSync(resolve(here, "../web/src/components/shell/window-chrome/window-chrome.css"), "utf8")
    const rust = (name: string) => Number(new RegExp(`pub const ${name}: f64 = ([0-9.]+);`).exec(chrome)?.[1])
    // The three native buttons span 54px from the close button's left edge; the gap after them is 16px, wider
    // than the 8px between panes so the notch wall stands off the buttons.
    const BUTTONS_WIDTH = 54
    const GUTTER = 16
    const [, buttonsEnd, gutter] = /--window-controls-inset-left:\s*calc\(\s*(\d+)px\s*\+\s*(\d+)px\s*\)/.exec(css) ?? []
    expect(Number(buttonsEnd)).toBe(rust("TRAFFIC_LIGHT_X") + BUTTONS_WIDTH)
    expect(Number(gutter)).toBe(GUTTER)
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

  it("registers the credential store status command for the main window, and the keyring backends per target", () => {
    const library = readFileSync(resolve(here, "src-tauri/src/lib.rs"), "utf8")
    const commands = readFileSync(resolve(here, "src-tauri/src/commands.rs"), "utf8")
    const manifest = readFileSync(resolve(here, "src-tauri/Cargo.toml"), "utf8")
    // Both handler lists (desktop and mobile) carry it, and the bridge exposes it.
    expect(library.match(/commands::credential_store_status/g)).toHaveLength(2)
    expect(library).toContain("credentialStoreStatus: () => internals.invoke('credential_store_status', {})")
    const command = commands.slice(commands.indexOf("fn credential_store_status"))
    expect(command.slice(0, command.indexOf("\n}\n"))).toContain("confine(&window)?;")
    // One OS-backed backend per desktop OS, each in its own target table; Android has none. No OpenSSL.
    const targetDependencies = (target: string) => {
      const lines = manifest.split("\n")
      const start = lines.indexOf(`[target.'cfg(${target})'.dependencies]`)
      expect(start, `Cargo.toml has a dependency table for ${target}`).toBeGreaterThanOrEqual(0)
      const end = lines.findIndex((line, index) => index > start && line.startsWith("["))
      return lines.slice(start + 1, end === -1 ? undefined : end).join("\n")
    }
    expect(targetDependencies(`target_vendor = "apple"`)).toMatch(/keyring = \{[^}]*"apple-native"/)
    expect(targetDependencies(`target_os = "windows"`)).toMatch(/keyring = \{[^}]*"windows-native"/)
    const linuxKeyring = targetDependencies(`target_os = "linux"`).split("\n").find((line) => line.startsWith("keyring = "))
    expect(linuxKeyring, "the Linux dependencies table has a keyring entry").toBeDefined()
    expect(linuxKeyring).toContain('"sync-secret-service"')
    expect(linuxKeyring).toContain('"crypto-rust"')
    expect(manifest).not.toContain("crypto-openssl")
    expect(manifest).not.toMatch(/keyring = \{[^}]*"android/)
    expect(manifest.match(/keyring = \{[^}]*default-features = false/g)).toHaveLength(3)
  })

  it("ships the icon sizes a Linux launcher looks up, not one 1024px file", () => {
    // The deb installs each PNG in `bundle.icon` under hicolor/<w>x<h>/apps. The hicolor theme's index.theme lists
    // directories up to 512 and none for 1024, so a lone 1024px icon is never found: the application menu and
    // task manager fall back to a generic (on KDE Plasma Wayland, the Wayland "W") icon.
    const HICOLOR_SIZES = [16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 384, 512]
    const icons = tauriConfig.bundle.icon
    const pngs = icons.filter((icon) => icon.endsWith(".png"))
    const sizes = pngs.map((icon) => {
      const dimension = /\/(\d+)x\1\.png$/.exec(icon)
      expect(dimension, `${icon} is named <size>x<size>.png`).not.toBeNull()
      const size = Number(dimension?.[1])
      const bytes = readFileSync(resolve(here, "src-tauri", icon))
      expect(bytes.subarray(1, 4).toString("latin1"), `${icon} is a PNG`).toBe("PNG")
      // The PNG header holds the real size; the file name must not lie about it.
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], icon).toEqual([size, size])
      expect(HICOLOR_SIZES, `${size}px is a size the hicolor theme searches`).toContain(size)
      return size
    })
    expect(sizes).toEqual(expect.arrayContaining([48, 128, 256, 512]))
    expect(icons).toEqual(expect.arrayContaining(["icons/icon.icns", "icons/icon.ico"]))
    // The order is meaningful: the first PNG becomes the window icon on every non-Windows target (and what X11
    // sessions show), so it stays the 256px one; 1024px is too large for that and for the theme.
    expect(sizes[0]).toBe(256)
    expect(pngs).not.toContain("icons/icon.png")
    // The same sizes the icon generator writes (`brand-icons.mjs --check` keeps the files themselves current).
    const generator = readFileSync(resolve(here, "../web/scripts/brand-icons.mjs"), "utf8")
    const generatedList = /LINUX_ICON_SIZES = \[([\d, ]+)\]/.exec(generator)?.[1]
    expect(generatedList, "brand-icons.mjs exports LINUX_ICON_SIZES as a one-line number array").toBeDefined()
    const generated = generatedList?.split(",").map(Number)
    expect([...sizes].sort((a, b) => a - b)).toEqual(generated)
  })

  it("names the Linux binary after the desktop file so the window finds its launcher", () => {
    // On Wayland the window's app_id is GTK's program name, the binary's file name, and KDE Plasma and GNOME
    // look the launcher up by it: <app_id>.desktop. The deb bundler names that file after `productName`
    // ("Hundredfold.desktop") and the icon, Exec and StartupWMClass after the binary, so on Linux the binary takes
    // the product name. With the cargo name (hundredfold-shell) the window matched no launcher and showed a
    // fallback icon even with the icons installed. Linux only: other platforms keep the cargo binary name.
    const linux = JSON.parse(readFileSync(resolve(here, "src-tauri/tauri.linux.conf.json"), "utf8")) as {
      mainBinaryName?: string
    }
    expect(linux.mainBinaryName).toBe(tauriConfig.productName)
    expect(tauriConfig).not.toHaveProperty("mainBinaryName")
    expect(readFileSync(resolve(here, "src-tauri/Cargo.toml"), "utf8")).toContain('name = "hundredfold-shell"')
  })

  it("gives the Android bridge and IPC to the one origin the shell's pages are served from", () => {
    // The generated web view class would give them to every frame, a custom app's included. That it calls these is
    // checked on an emulator (emulator/run-app-frame-test.sh); here, that the three places still name the same thing.
    const android = "src-tauri/gen/android/app/src/main/java/run/hundredfold/shell/OwnPage.kt"
    const ownPage = readFileSync(resolve(here, android), "utf8")
    const origin = /const val ORIGIN = "([^"]+)"/.exec(ownPage)?.[1]
    expect(origin).toBe("http://tauri.localhost")
    expect(readFileSync(resolve(here, "src-tauri/src/app_frame.rs"), "utf8")).toContain(`ANDROID_POLICY: &str = policy!("${origin}")`)
    expect(ownPage).not.toContain('"*"')
    const added = readFileSync(resolve(here, "src-tauri/.cargo/config.toml"), "utf8")
    expect(added).toContain("WRY_RUSTWEBVIEW_CLASS_EXTENSION")
    expect(added).toContain("OwnPage.addScript(view, script)")
    expect(added).toContain("OwnPage.bindIpc(this, name, target)")
    // Where later versions of wry add the IPC instead.
    expect(added).toContain("WRY_IPC_CLASS_EXTENSION")
    expect(added).toContain("OwnPage.listen(view, name, listener)")
  })

  it("contains no generated remote-window configuration path", () => {
    const sources = ["package.json", "src-tauri/tauri.conf.json", "src-tauri/src/lib.rs"]
      .map((path) => readFileSync(resolve(here, path), "utf8"))
      .join("\n")
    expect(sources).not.toContain("HUNDREDFOLD_SHELL_SERVER_URL")
    expect(sources).not.toContain("tauri.conf.gen.json")
  })
})
