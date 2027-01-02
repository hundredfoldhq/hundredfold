# @hundredfold/shell

The Tauri 2 shell for Hundredfold desktop and mobile targets. It bundles the production
web dashboard; it never navigates the main webview to a gateway URL.

## Security boundary

Gateway credentials live in the operating system's credential store, scoped to the
exact canonical origin including its port: Keychain on Apple platforms, Windows
Credential Manager on Windows, and the freedesktop Secret Service (GNOME Keyring,
KWallet) on Linux. Each target enables exactly one keyring backend. A credential is
never written to a file. Where there is no store, credentials are held in memory for
the life of the process and the person pairs again after a restart: Android always,
and Linux when no Secret Service answers (no D-Bus session, or no keyring daemon),
which the pairing screen says in words ("This system has no keyring; you will pair
again after a restart."). The in-memory store is not secure storage and is never
represented as such. The shell decides once, at startup, by asking the Secret Service
for an entry that does not exist; it writes nothing to find out.
The bundled dashboard can call four gateway commands
only: `pair`, `request`, `stream`, and `forget`. Those commands accept
root-relative gateway paths, reject credential-bearing headers and redirects,
and return no cookie or token to JavaScript.

Custom apps run in a sandboxed frame of `app-frame.html` (`src/app_frame.rs`, Linux, Android and iOS), which has neither the
bridge nor the IPC key. On Android that takes `src-tauri/.cargo/config.toml` and `OwnPage.kt`: the web view class wry
generates would give both to every frame. The isolation model is in `docs/internals/app-frames.md`.

Two more commands, `workspace_state_read` and `workspace_state_write`, keep the
record of which gateways are paired and which one is active in a small file in the
app's data directory (written atomically and synced before the call returns, at
most 64 KB, a JSON object). The WebView writes `localStorage` behind the page, so a
selection made just before the OS ends the app can be lost there; this copy is what
the next launch opens on when it is newer. The record names gateways only: it never
carries a credential.

Plain HTTP gateways are accepted only on loopback — a literal loopback address
or the name `localhost`. LAN, tailnet, and remote gateways require HTTPS. Each
of those four commands also verifies that it came from the local `main` window,
so any remote document fails closed; the desktop-only `report` command confines
itself to the probe window the same way. Tauri capabilities contain no `remote`
grants.

The strict CSP permits no remote origin: script sources are the bundled assets, and
connect sources are the shell's own app origin (`'self'`, so the page can read its
bundled data files, such as the PDF viewer's CMaps and fonts, with `fetch()`) and
Tauri IPC, alongside `data:`/`blob:` media and inline styles. Gateway REST and
WebSocket traffic runs in Rust, so gateway origins do not appear in `connect-src`.
External HTTP(S) links open in the system browser.

## Build

Prerequisites are pnpm, Rust 1.94 or later, and Tauri CLI 2 (`cargo install tauri-cli --version "^2" --locked`).
Every command below stages the production web output first, so run
`pnpm --filter @hundredfold/web build` once before `test` in a fresh clone.

```sh
pnpm --filter @hundredfold/shell test
pnpm --filter @hundredfold/shell desktop:build
pnpm --filter @hundredfold/shell ios:init
pnpm --filter @hundredfold/shell android:init
```

Every `cargo tauri build`, `cargo tauri ios build` and `cargo tauri android build` first runs
`build:frontend` (the `beforeBuildCommand` in `tauri.conf.json`): it builds `@hundredfold/web` and
atomically stages that output with the refresh probe. The bundle is embedded in the binary, so
this is what keeps an app from shipping a dashboard older than the checkout it was built from.
A build started from Xcode itself (`cargo tauri ios open`, then Build or Archive) does not run the
hook and embeds whatever is staged, so run `pnpm --filter @hundredfold/shell build:frontend` first.

`desktop:build` creates the unsigned installers for the OS it runs on
(`scripts/desktop-build.mjs`). A desktop installer is built on its own OS:

| OS | Installers | Written under `src-tauri/target/release/bundle/` |
|---|---|---|
| macOS | `Hundredfold.app`, a `.dmg` | `macos/`, `dmg/` |
| Windows | an NSIS setup `.exe` | `nsis/` |
| Linux | a `.deb` and an `.AppImage` | `deb/`, `appimage/` |

On Linux the build needs the WebKitGTK and GTK development packages, for example on
Debian or Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev
librsvg2-dev libssl-dev libxdo-dev patchelf`. Set `APPIMAGE_EXTRACT_AND_RUN=1` where
FUSE is not available (a container, a CI runner). On Windows the WebView2 runtime is
required to run the app (the installer fetches it when it is missing).

#### Linux: the launcher and window icon

The `.deb` installs `Hundredfold.desktop`, `/usr/bin/Hundredfold` and the icon at 32, 48, 64, 128, 256 and 512 px
under `/usr/share/icons/hicolor/<size>/apps/Hundredfold.png`. Two things have to line up for a desktop to show
the Hundredfold mark rather than a fallback icon, and both once did not (an installed build showed the Wayland "W"
on KDE Plasma and had no usable application-menu icon):

- **Icon sizes.** The bundler installs each PNG in `bundle.icon` under its own size. The hicolor theme's
  `index.theme` lists directories up to 512 px and none for 1024 px, so the single 1024 px `icon.png` the bundle
  once carried was never found by the menu or the task manager. `bundle.icon` now lists the sizes the theme
  searches, generated from the mark's SVG by `packages/web/scripts/brand-icons.mjs` (do not edit them by hand);
  `icon.png` stays as the 1024 px source for the other platforms and is not bundled. The list's order matters:
  the first PNG (256 px) is the window icon Tauri embeds on every non-Windows target.
- **Window to launcher.** On Wayland a window has no icon of its own; the compositor reads its `app_id` (GTK uses
  the binary's file name) and looks for `<app_id>.desktop`. KWin (KDE Plasma) does not fall back to `StartupWMClass`
  there. The bundler names the desktop file after `productName` (`Hundredfold.desktop`) but the cargo binary is
  `hundredfold-shell`, so the window matched nothing. `src-tauri/tauri.linux.conf.json` sets `mainBinaryName` to the
  product name on Linux only, so the binary, `app_id`, `Exec`, `StartupWMClass`, `Icon` and desktop file all read
  `Hundredfold`. (`enableGtkAppId` would instead make the `app_id` the bundle identifier, which names no file the
  bundler writes.)

The capitalised `/usr/bin/Hundredfold` is deliberate (it is what the desktop file and `app_id` match); `cargo build`,
`cargo test` and `tauri dev` still produce `hundredfold-shell`. The entry appears in the application menu under Office (the bundle `category` is Productivity); a `.deb` adds no
desktop shortcut, which is normal. `tauri.config.test.ts` checks the bundled icon sizes against the hicolor sizes
and that the Linux binary name equals the product name. To check a built package by hand, extract it
(`dpkg-deb -x`), put its `usr/share` first in `XDG_DATA_DIRS`, run `kiconfinder6 Hundredfold` (KDE) and start the
binary under a Wayland compositor: its `app_id` (`WAYLAND_DEBUG=1`, `xdg_toplevel.set_app_id`) must equal the
desktop file's name without `.desktop`.

With no Windows machine, the NSIS installer can be cross-built from Linux: install `nsis lld llvm clang`,
`rustup target add x86_64-pc-windows-msvc`, `cargo install --locked cargo-xwin`, and run
`cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --config src-tauri/tauri.conf.json --bundles nsis`
(`XWIN_ACCEPT_LICENSE=1` accepts the Windows SDK licence). That proves the Rust compiles and the installer
assembles for Windows; it does not run it. macOS has no equivalent: build it on a Mac.

The `desktop` workflow (`.github/workflows/desktop.yml`) builds all three, runs the
crate's Rust tests on each, and keeps the installers as run artifacts (GitHub Actions has to be enabled for the repository for it to run). `desktop:build
--no-bundle` builds the binary alone.

Signing, notarization, store distribution, and device deployment are release
concerns and are not implied by a successful local unsigned build. An unsigned macOS app
opens through right-click > Open, and Windows SmartScreen asks before it runs an unsigned
installer.

The generated Apple and Android projects are committed under `src-tauri/gen/`.
Initialization does not prove device execution: Apple device builds still need
a development team, while Android requires a supported JDK/SDK/NDK toolchain
and a real credential-store backend before release.

## Links that open the app

`pnpm --filter @hundredfold/shell links:set <host>...` makes the next iPhone or Android build take those gateways' `https` links
([docs](../../docs/desktop-and-mobile.md#open-links-in-the-app)). It writes the git-ignored `src-tauri/tauri.ios.conf.json` and
`tauri.android.conf.json`, which the Tauri CLI merges by itself, and the hosts into two tracked files: the associated-domains
entitlement and the deep-link block of `AndroidManifest.xml`. **Commit neither.** `links:set` with no host puts everything back.

`tauri-plugin-deep-link` writes those two during a build as well, with the same bytes. That alone would not do: Xcode fails a build
whose entitlements change under it, and cargo runs the plugin's build script again only when its config has changed, so a manifest
restored in between would keep no links at all. If a new version of the plugin writes them differently, a build leaves the tree
changed: bring `scripts/app-links.mjs` and the committed manifest in line.

Do not pass `--config src-tauri/tauri.conf.json` to a phone build: it is merged after the platform file and replaces its list of
hosts, and the app then opens no links.

## Starting the gateway on this computer

When the desktop app opens and its saved gateway does not answer, it starts that gateway if it is on this
computer (`src-tauri/src/local_gateway`), by running `hundredfold start --daemon --if-stopped`, and connects once it is up.
The gateway keeps running after the app is closed. The screen says it is starting; when it cannot, it says why
and offers **Try again**. There is one attempt per launch or press.

It starts nothing unless all of these hold:

- the saved origin is plain HTTP on loopback;
- nothing is listening on that port;
- an install on this computer holds **this app's paired device** (`auth-devices.json`) and is configured for
  that port. A loopback address can be a tunnel to another machine, and an install that is not the paired one
  is left alone. It cannot tell a copy apart: if the paired gateway's home was copied from this computer to
  another and is now reached through a tunnel on the same port, a dropped tunnel starts the old copy here;
- the last launch of that home was on this computer (see below);
- no gateway process for that home is alive. One that is running or still starting is waited for and, if it
  does not answer, reported; it is never restarted. A gateway names its process in its home as it begins to start,
  and `--if-stopped` looks again just before the new one boots.

An app opened from the OS launcher has no shell `PATH`. Each gateway therefore records, on every start, the Node
and CLI entry point that launched it, with its `PATH`, in `launches/` beside the instances registry
(`~/.config/hundredfold` on Linux, `~/Library/Application Support/Hundredfold` on macOS,
`%APPDATA%\Hundredfold` on Windows). The app runs exactly that, with the recorded `PATH`, so engine CLIs are
found as before. Other variables exported in a shell profile are not carried over. When the recorded Node or entry
point is gone (an upgraded version manager), the usual nvm, nvm-windows, fnm, volta, asdf, mise, nodenv, Homebrew,
system, npm and pnpm locations are searched. The start command's output is kept in the home's `logs/app-start.log`.

The home itself never says what to run. It can be shared with a container, and a home whose files an agent in a
container wrote (its `config.yaml` names engine programs) must not reach this computer because the app opened.
So each start also leaves a random mark in the home, `launch.json`, and keeps a copy in the record. The app starts
a home only while the two match, that is, while its last launch was the recorded one. A launch in a container
replaces the mark and cannot write the record, and deleting, editing or linking the file does not make them match.
Of a home that does not match, only the mark and the paired devices are read. Such a home, one restored from a
backup, or one whose gateway is older than these records has to be started once from a terminal, which is the
person's own decision to run it here; the app shows the command for that home.

This rests on the mark being replaced and not being known. It does not protect a home that a container shares when:

- the container runs a version older than the marks, which does not replace them;
- something in the container is still running while this computer runs the same home, and reads the mark then;
- a copy of the home, with the mark of its latest launch here, is kept where the container can read it.

## Desktop app

The desktop shell is the same bundled dashboard in one native window, and it drives its
tabs from the keyboard as a browser does. A browser keeps these keys for itself, so the page
binds them only inside the shell. The modifier is **Cmd on macOS and Ctrl on Windows and
Linux**; the shell tells the page which OS it is (`window.__HUNDREDFOLD_NATIVE__.platform`).

| Keys | Does |
|---|---|
| Mod+N | a new chat in a new tab (an empty new-chat tab already open is shown instead) |
| Mod+W | closes the current tab; it never closes the window |
| Mod+Shift+T | reopens the last closed tab (newest first, kept for the page's life) |
| Ctrl+Tab, Ctrl+Shift+Tab | next, previous tab (Ctrl on macOS too) |
| Mod+1 to Mod+8 | that tab; Mod+9 the last tab |
| Mod+Shift+W | closes the window |

All of them work with the cursor in the message composer or any other field. Each key is
also a menu accelerator (File and Tabs menus, `src/shortcuts.rs`), as are the palette's single-key
commands (Show All Commands Cmd/Ctrl+Shift+P, Quick Open Cmd/Ctrl+P, Toggle Sidebar, Split Right and
Settings, in the View, File and application menus); a command whose key is a chord (Close All Tabs,
Keyboard Shortcuts) is a menu item with no accelerator, and the page's keyboard dispatcher owns the
chord (`docs/keyboard-shortcuts.md`). A native menu sees a key
before the page does (on macOS the stock Window menu would take Cmd+W to close the window),
and a menu activation reaches the page as a `hundredfold:menu-shortcut` event that runs the
same action as the key. On Linux, GTK keeps Ctrl+Shift+Tab for moving focus and never gives
it to the web view, so `src/linux_keys.rs` takes that one chord on the window.

The terminal tab keeps its own Ctrl keys for every shortcut a browser could already reach
(Ctrl+\ is SIGQUIT there), and the desktop's tab keys win in it, as in a browser's tab strip:
on Windows and Linux the menu takes Ctrl+W, Ctrl+N, Ctrl+1-9 before the terminal sees them, so a
shell's delete-word is Alt+Backspace or Ctrl+Backspace there.

The app's window does not zoom: a pinch, or Cmd/Ctrl with plus, minus or the wheel, leaves the page at 100%
(the picture and PDF viewers keep their own zoom controls). WebKitGTK zooms the page on a pinch by itself, so
on Linux `src/linux_zoom.rs` takes that gesture off the web view; on macOS and Windows it is off already.

The window has no OS frame on Windows and Linux, so what a frame would do is split between the OS, the shell and the page:

- **Resizing.** On Linux the outer 6px of the window resize it, 18px along each edge from a corner for the corner's own
  two-way resize (`src/linux_resize.rs`). The shell reads the press before the web view does, shows the edge's cursor and
  keeps the press from the page, whose top row would otherwise move the window. Windows keeps its own sizing border.
- **Corners.** Rounded while the window is not maximised, full screen or snapped to a part of the screen. macOS and
  Windows 11 do it themselves. On Linux the window is transparent and the page clips itself (`window-chrome.css`); the
  shell tells it when the window manager snaps the window (`src/linux_snap.rs`; KDE does not report a snap to its custom
  grid, so there it is read from the window's sizes). On an X11 session with no compositor, where a transparent corner
  would be black, the corners stay square.
- **Layout.** The panes and their dividers stay down to a 701px window, and the phone layout is for narrower ones (the
  smallest window is 390px), drawn as one card on the window's canvas. A browser switches at 1024px (`packages/web/src/lib/tab-layout-width.ts`).

Differences from macOS to know about:

- Credentials are kept in Credential Manager on Windows and in the Secret Service on Linux, so a
  pairing survives a restart as it does in the macOS Keychain. On Linux with no Secret Service they
  are held in memory and the next launch pairs again (see [Security boundary](#security-boundary)).
- Native voice mode is mobile only; on the desktop the web client uses the browser's audio.
- Voice mode on the desktop asks the web view for the microphone. macOS shows its own prompt (the usage text is
  `src-tauri/Info.plist`) and Windows asks through WebView2; on Linux WebKitGTK refuses unless the shell answers, so
  `src-tauri/src/linux_media.rs` turns media capture on and allows a microphone-only request from the window (a camera
  or screen request stays refused). A refusal from the system reaches the person as a message naming the OS setting.
- Download/Save on the desktop writes the file to the person's Downloads folder; it never raises the OS share sheet
  (which a macOS web view offers, and which the phone shells keep using). The page calls `saveToDownloads`
  (`src-tauri/src/download.rs`) with a gateway path and a name; the shell fetches the file itself with the pairing's
  credential (never in a URL) and streams it to disk, so no file size is refused (the 32 MB response limit of
  `request` does not apply) and nothing passes through the page. The folder is the OS's own Downloads folder, or
  `~/Downloads` for a Linux account with no user-dirs setting. A name already taken is kept and the new file becomes
  `name (1).ext`; the name is cleaned (one path segment, no reserved characters or device names) and the bytes land
  under a `.part` name (hidden on macOS and Linux by its leading dot), so a failed or cancelled save leaves nothing behind; only a process killed outright can leave an empty claimed name and its `.part`. A shell that predates the command keeps the share sheet (the page checks for it). Why not a save dialog: it needs a window-modal
  OS prompt per file, which a Save on a chat card should not interrupt with, and Downloads is where a browser puts it.

## Links that open the app

A dashboard link can open the app on that page, on any paired gateway (`specs/023-app-links/design.md`). The shell
only holds the newest link (`src/deep_link.rs`) and tells the page it is waiting; the page takes it and decides what
it does (`packages/web/src/lib/native-app-links.ts`). Its two commands are confined to the `main` window like the
others, and the one that opens an address in the browser takes `https` only. A link is never logged.

On Android the app handles links to its gateway's host, so one it hands outside is sent with a selector that
only browsers match (`BrowserHandOff.kt`), and an activity recreated or reopened from recents drops the link its first
intent carried. To follow a link by hand on an emulator:

```sh
adb shell am start -a android.intent.action.VIEW -d 'hundredfold://org' run.hundredfold.shell
```

## Android system bars

The Android activity draws edge to edge with transparent system bars. Chromium reports
only display cutouts through `env(safe-area-inset-*)`, never the status bar, the
navigation bar (three buttons or the gesture handle) or the keyboard, so the page could
not keep bottom-pinned controls (the composer, the tab bar, the image lightbox toolbar)
clear of them. The activity therefore pads its content view by the system bars and the
keyboard and consumes those insets: the WebView is only as large as the usable area,
`window.innerHeight` matches it, and `env(safe-area-inset-*)` stays 0 inside the page.
The strips behind the bars are painted with the page's backdrop for its current theme
(read back from `data-theme` once a second while the app is in front), and the bar icons
follow that theme's contrast. The arithmetic is `SystemInsets.kt` and `PageTheme.kt`, with
JVM unit tests next to the other Kotlin ones.

## Android Back

The activity takes the system's Back. It tells the page about a gesture as it happens and asks it first on Back, through
`window.__HUNDREDFOLD_BACK__` (`packages/web/src/platform/android-back.ts`; the contract is in
`specs/025-phone-screens/design.md`, "Android"). What the page does not take, or is too busy to be asked within a second, steps
back through the web view's history and at the root sends the app to the background. A toolbar over selected text closes
first. It never finishes the activity,
which would end the process. The decisions are `BackRelay.kt`, with JVM unit tests.

A gesture's start, progress and cancel are reported from Android 14, with gesture navigation. Before that, and for a
button press, only the Back itself arrives. Each gesture is logged under `HundredfoldBack`
(`adb shell setprop log.tag.HundredfoldBack DEBUG` adds a line per progress frame).
`emulator/run-back-test.sh` checks all of this.

A debug APK for the emulator, without symbols (about 35 MB, and about 1.3 GB of build outputs instead of 3.5 GB), from
the repository root with the toolchain below:

```sh
pnpm --filter @hundredfold/shell build:frontend
cd packages/shell && CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_DEV_STRIP=true CARGO_INCREMENTAL=0 \
  cargo tauri android build --debug --apk --target x86_64
# src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

## Native voice mode (locked-screen voice)

Voice mode has to keep working with the screen locked, and a web page cannot keep
the microphone once the phone locks, so in the mobile app the whole voice loop is
native. While voice runs, capture, playback and the gateway socket never pass
through JavaScript (a backgrounded WebView may suspend it):

```
Kotlin / Swift audio  <->  Rust (src/voice.rs)  <->  gateway /ws/voice/:sessionId
  capture (platform AEC),     hundredfold-voice-core      (the same `stream`
  flushable playback,         state machine               socket machinery, same
  onset detector,                                          pairing credential)
  lock-screen Stop
```

The web UI only starts and stops the session and receives the gateway's JSON frames.
Everything below is specified in `specs/009-voice-mode/contracts/native-voice.md`.

| Command | Input | Result |
|---|---|---|
| `voice_start` | `{ target, sessionId, mode: "hands-free" \| "push-to-talk", token? }` and an event channel | `{ ok }`, or an error code: `permission-denied`, `not-paired`, `unsupported`, `voice-busy`, `voice-audio-stuck`, `invalid-path`, `invalid-request`, `transport-failed` |
| `voice_stop` | `{ token? }` or none: with the run's start token it cancels only that start (see `specs/009-voice-mode/contracts/native-voice.md`) | `{ ok }` |
| `voice_ptt` | `{ down }` | `{ ok }` |
| `voice_decision_reply` | `{ decisionId, reply: "yes" \| "no" \| "cancel" }` | `{ ok }`, or `invalid-request` |
| `voice_pause` | none | `{ ok }` |
| `voice_resume` | none | `{ ok }` |
| `voice_status` | none | `{ running, state }` (`idle`, `connecting`, `running`, `paused`, `stopped`) |

They are confined to the local `main` window like the other four, and the bundle
exposes them to the web app as `window.__HUNDREDFOLD_NATIVE__.{voiceStart, voiceStop,
voicePtt, voiceDecisionReply, voicePause, voiceResume, voiceStatus}` on the mobile shells only (the desktop shell leaves them
out, so the web app keeps using the browser's audio there); `voiceStart(input, onFrame)`
passes the channel's messages to `onFrame`. Error codes are kebab-case, like the
shell's other native errors.

The channel carries the gateway's frames unchanged (`ready`, `transcript`,
`segment_start`, `turn`, `detached`, ...; binary audio is never forwarded) plus the
shell-only `native_state` object, which reports the native session's own state (so
the web UI learns of a Stop from the notification or a pause for a call). Its shape
and `reason` values are specified in `specs/009-voice-mode/contracts/native-voice.md`.
A web UI that is suspended or gone does not end the session. On Android, BACK at the
app root moves the task to the background instead of finishing the activity (finishing
it aborts the process), so the session keeps running, and removing the task from
recents ends the session cleanly (`bye`, close 1000). A page reload cannot reattach to a
running session yet.

### Platform status

| | Android | iOS |
|---|---|---|
| Code | `gen/android/.../voice/` (Kotlin) and `src/android.rs` (JNI) | `gen/apple/Sources/hundredfold-shell/voice/` (Swift) and `src/ios.rs` |
| Session | foreground service, type `microphone`, ongoing notification with Stop, wake and Wi-Fi locks | `AVAudioSession` `.playAndRecord` / `.voiceChat`, `UIBackgroundModes: audio` |
| Capture | `AudioRecord` `VOICE_COMMUNICATION` + `AcousticEchoCanceler` | `AVAudioEngine` with voice processing |
| Playback | streaming `AudioTrack`, flushed on onset or `stop_playback` | `AVAudioPlayerNode`, flushed the same way |
| Lock-screen control | notification action "Stop" | Now Playing "Voice mode on" with a stop command |
| Status | built, and run on an emulator with the screen locked (below) | **written to the contract, never built or run**: it needs a Mac with Xcode and an Apple team |

Behaviour worth knowing: a call or assistant that takes the audio pauses voice mode
and it resumes when the system hands the audio back; another app taking the audio
for good (music, video) ends voice mode (`native_state` stopped, reason `interruption`)
rather than leaving a "listening" notification over a paused session; on iOS the same
happens when an interruption ends without `.shouldResume` or the audio cannot be
restarted. A gateway that does not answer `hello` with `ready` within 10 s ends it
with reason `error`. A route change that alters the input format (headphones, AirPods)
rebuilds the capture path and keeps going. In
push-to-talk the microphone stays open and only frames between `ptt_down` and
`ptt_up` are sent.

Android and the Rust core do not depend on the iOS files. The Xcode project
(`gen/apple/hundredfold-shell.xcodeproj`) references the voice sources, the bridging
header, `AVFoundation` and `MediaPlayer`; `gen/apple/project.yml` is its source, and
the committed `project.pbxproj` was edited by hand to match it, not generated or opened
in Xcode. On a Mac, regenerate it (`xcodegen generate` in `gen/apple`) and build before
relying on it. Unverified on iOS in particular: route changes and interruption
recovery on a device, that `setVoiceProcessingEnabled(true)` leaves an input format
`AVAudioConverter` can convert to 16 kHz mono (`start` returns false if not), and the
Now Playing stop command on a locked device. The emulator has no
acoustic echo canceller (`AcousticEchoCanceler.isAvailable()` is false there), so
echo cancellation is only exercised on a real phone.

Credentials: the keyring build has no Android backend, so there is no OS-backed
store there. The shell keeps the pairing credential in a process-lifetime, in-memory
store: it is never written to disk, a pairing lasts until the app process ends and
the user then pairs again (while voice runs the foreground service keeps the process
alive), and it is **not** secure storage and must not be described as such. Persistent
Android Keystore storage is a separate security change, not part of this feature.

### Diagnostic logs

The native voice path logs one line per event as `event=<name> key=value ...`, with the same
key names on every side (`segment`, `seq`, `bytes`, `frames`, `ms`, `rms`, `threshold`,
`reason`, `code`), so a spoken reply that is cut off or garbled can be followed from the
gateway frame to the speaker. Lines carry ids, counts, sizes and timings only: never reply
or transcript text, credentials or URLs. Rust lines also carry `run=<n>` (the native session)
and `t_ms` (milliseconds since it started); `voice_start` links `run` to the gateway `session_id`.
Swift and Kotlin lines carry no session id: line them up with the Rust lines by time.

Info is the default level and is enough to diagnose: lifecycle, every barge-in decision
(`barge_in_detected` with `rms`, `threshold`, `held_ms`; `barge_in_sent`; `stop_playback_received`
with `since_barge_in_ms`), and a summary per segment (`segment_received`, `segment_outcome`
with `outcome=played|cut_onset|stopped_by_gateway|...`, and `segment_first_chunk_played` (Swift) or
`segment_audible` (Kotlin) for latency) and per playback window (`playback_idle`: the microphone level while speech played).
Per-frame lines are debug.

| Platform | Where | Debug lines |
|---|---|---|
| iPhone | Console.app or `log stream --level debug --predicate 'subsystem == "run.hundredfold.shell"'`; category `voice` (Swift) and `voice.core` (Rust, routed through `hf_voice_log`) | debug builds, or start a release build with `HF_VOICE_LOG=debug` |
| Android | `adb logcat -s HundredfoldVoice RustStdoutStderr:I` (Rust lines start `hf_voice`) | `adb shell setprop log.tag.HundredfoldVoice DEBUG` before starting voice mode; Rust: debug builds |
| Desktop | stderr of the shell process (the gateway socket lines; desktop has no native voice) | debug builds, or `HF_VOICE_LOG=debug` |

### Rust tests

`pnpm --filter @hundredfold/shell test` runs the platform-independent core
(`src-tauri/voice-core`: frame bridge, state machine, barge-in and interruption
rules) wherever cargo is installed, and the shell crate's own tests on macOS. The
shell crate also builds and tests on Linux once the WebKitGTK development packages
are present, for example in a container (this also covers the confinement tests of
the voice commands, which run against a mock window):

```sh
docker run --rm -v "$PWD:/repo" -e CARGO_TARGET_DIR=/target -w /repo/packages/shell/src-tauri rust:1-bookworm bash -c '
  apt-get update -qq && apt-get install -y -qq libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev \
    librsvg2-dev libssl-dev pkg-config libayatana-appindicator3-dev libxdo-dev &&
  cargo test --workspace'
```

The Kotlin onset detector, playback ledger, interrupt guard and permission answer have JVM unit tests:

```sh
cd src-tauri/gen/android && ./gradlew :app:testUniversalDebugUnitTest
```

## Calendar notifications on the phone

The phone shows calendar notices (a block starting, the day's plan) by itself, with the app in the background. The
page sets each one ahead of time through `phoneNotices` on the native bridge (mobile only), which is the notification
plugin's local, scheduled notifications behind `capabilities/phone-notices.json`. There is no push service, and no Apple
or Google account or key. The page takes back and sets again everything it holds each time it reads the calendar, and
takes it all back on sign-out, unpairing, removing the gateway and turning notices off.

- **Exact alarms.** `AndroidManifest.xml` declares `USE_EXACT_ALARM` (granted automatically on Android 13 and later), so a
  notice comes at its minute. Without it the phone may deliver it inside a window of several minutes (seen on the
  emulator). On an Android version where exact alarms are not granted the notice still comes, perhaps late, and nothing
  fails. **Google Play allows this permission only for alarm and calendar apps, and asks for a declaration, so it has to
  be looked at again if the app ever goes on Play.**
- **A new native plugin:** people need a new build of the app. An older build shows notices on the page, as before.
- **iOS is untested:** nothing here has been run on an iPhone or the iOS simulator. The plugin supports local scheduled
  notifications there, and the lock screen shows what the phone's preview setting allows.
- The notification plugin keeps a tap listener for the life of the page (no `remove_listener` permission exists in the
  pinned version), and its list of pending notifications comes back empty on Android, so the page keeps the numbers it
  set (`hundredfold.phone-notice-ids`) to take them back.

## Android toolchain (no root, nothing system-wide)

Everything lives under one directory you choose; `$TOOLCHAIN` below. Versions are
the ones this was built with.

```sh
export TOOLCHAIN=$HOME/hundredfold-toolchain
mkdir -p $TOOLCHAIN/{jdk,android-sdk,rustup,cargo,dl}

# JDK 17 (Temurin)
curl -fsSL -o $TOOLCHAIN/dl/jdk17.tar.gz \
  "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse"
tar -xzf $TOOLCHAIN/dl/jdk17.tar.gz -C $TOOLCHAIN/jdk --strip-components=1

# Rust stable with the Android targets
curl -fsSL https://sh.rustup.rs -o $TOOLCHAIN/dl/rustup-init.sh
RUSTUP_HOME=$TOOLCHAIN/rustup CARGO_HOME=$TOOLCHAIN/cargo sh $TOOLCHAIN/dl/rustup-init.sh -y \
  --no-modify-path --profile minimal \
  -t aarch64-linux-android,armv7-linux-androideabi,i686-linux-android,x86_64-linux-android

# Android command-line tools, then the SDK and NDK
curl -fsSL -o $TOOLCHAIN/dl/cmdline.zip \
  https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
mkdir -p $TOOLCHAIN/android-sdk/cmdline-tools
unzip -q $TOOLCHAIN/dl/cmdline.zip -d $TOOLCHAIN/android-sdk/cmdline-tools
mv $TOOLCHAIN/android-sdk/cmdline-tools/cmdline-tools $TOOLCHAIN/android-sdk/cmdline-tools/latest
```

Then put this in a file you can `source` (every shell that builds needs it):

```sh
export RUSTUP_HOME=$TOOLCHAIN/rustup CARGO_HOME=$TOOLCHAIN/cargo JAVA_HOME=$TOOLCHAIN/jdk
export ANDROID_HOME=$TOOLCHAIN/android-sdk ANDROID_SDK_ROOT=$TOOLCHAIN/android-sdk
export NDK_HOME=$TOOLCHAIN/android-sdk/ndk/27.2.12479018
export PATH=$TOOLCHAIN/cargo/bin:$TOOLCHAIN/jdk/bin:$TOOLCHAIN/android-sdk/cmdline-tools/latest/bin:$TOOLCHAIN/android-sdk/platform-tools:$PATH
```

```sh
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0" "ndk;27.2.12479018"
cargo install tauri-cli --version "^2" --locked        # provides `cargo tauri`
```

Build a debug APK (the emulator below is x86_64; add `--target aarch64` for phones).
The build stages a fresh web bundle itself (`build:frontend`):

```sh
cd packages/shell
cargo tauri android build --debug --apk --target x86_64 --ci
# -> src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

The build leaves `AndroidManifest.xml` as it is, unless `links:set` was given a host.

## Android emulator under Docker

`/dev/kvm` is usually not open to the build user, but membership of the `docker`
group is enough to give a container the device. `emulator/` holds the image and the
scripts.

```sh
docker build -t hundredfold-android-emulator packages/shell/emulator
docker run -d --name hf-emu --network host --device /dev/kvm \
  --group-add "$(getent group kvm | cut -d: -f3)" hundredfold-android-emulator
until [ "$(docker exec hf-emu adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 4; done
```

The image runs the emulator headless (Android 14, x86_64, no Google services). Its
own PulseAudio backend does not initialise in a container, so the phone's microphone
and speaker are driven through the emulator's gRPC audio service instead
(`emulator/emulator-audio.mjs`; `cd packages/shell/emulator && npm install` first).
`--network host` lets `adb reverse` reach services on the host; the gRPC port is
token-protected and only on loopback.

### Back-button run

`emulator/run-back-test.sh` pins the main activity's Back handling: at the app root
Back moves the task to the background and the process survives (finishing the
activity aborts it), reopening resumes the same page without a reload, Back with
in-app history steps back inside the page, and with voice mode running the foreground
service and the socket stay up. It exits non-zero on the first failed check.

```sh
EVIDENCE_DIR=./evidence APK=<path to the APK> packages/shell/emulator/run-back-test.sh
```

### Custom app frame check

`emulator/run-app-frame-test.sh` checks that the frame custom apps run in has neither the bridge nor the IPC, and that the
page still has both. It needs no gateway. Run it after any update of tauri, wry or `androidx.webkit`.

```sh
APK=<path to the APK> packages/shell/emulator/run-app-frame-test.sh
```

### Locked-screen run (spec quickstart §8)

`emulator/run-locked-screen-test.sh` installs the APK, starts voice mode, sets a PIN
and locks the phone, waits `LOCK_SECONDS` (default 60) with the screen off, wakes
the display (still locked), speaks a question into the phone's microphone, speaks
over the reply to barge in, lets the second reply finish, and taps **Stop** on the
lock-screen notification. It checks the gateway log at each step and writes a screen
recording with sound, screenshots and a timeline to `$EVIDENCE_DIR`.

```sh
EVIDENCE_DIR=./evidence APK=<path to the APK> \
QUESTION_WAV=question.wav INTERRUPT_WAV=interrupt.wav REPLY_WAV=reply.wav \
  packages/shell/emulator/run-locked-screen-test.sh
```

Until the gateway's voice hub is available, `emulator/fake-voice-server.mjs` stands
in for it. It speaks the socket contract (pairing, `hello`/`ready`, a level-based
VAD, a canned transcript, a spoken reply split into segments, `barge_in`, `played`,
`stop_playback`, `bye`) with no speech recognition: the transcript is a placeholder.
The same run works against a real gateway and its voice hub (checked with the
locked screen, a barge-in and Stop from the notification): start a gateway with
`gateway.authRequired: true` and `voice.enabled: true` (OpenAI-compatible fake speech
servers do for STT and TTS), `adb reverse` its port, mint a pairing code with
`hundredfold pair`, and give the shell that origin, the code and an existing session id
in place of the fake's pairing step.

## App icons

Nothing here is drawn by hand. `src-tauri/icons/` (`icon.png`, `icon.ico`, `icon.icns` and the Linux `<size>x<size>.png` set), the Android launcher
icons (an adaptive icon plus the legacy square and round ones, under `gen/android/.../res/mipmap-*`) and the
iOS `AppIcon` set are all generated from the mark the web sidebar draws,
`packages/web/public/icons/hundredfold-mark.svg`, together with the web icons and the marketing site's favicon:

```sh
pnpm --filter @hundredfold/web icons:brand           # regenerate every icon from the SVG
node packages/web/scripts/brand-icons.mjs --check   # fail if one is stale (the web tests run this)
```

To change the icon, edit that SVG and rerun the command; do not edit a generated file. The script header lists
every output.

## Retained desktop behavior

The native menu, icon, restored window geometry, `hundredfold://` deep links, and the
opt-in refresh-rate probe from the desktop spike remain. `hundredfold://org` and other
custom-scheme routes resolve inside bundled assets. Set `HUNDREDFOLD_SHELL_PROBE=1`
when launching the shell to open the local probe window.
