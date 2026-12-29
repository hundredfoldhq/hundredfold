# Desktop and phone apps

Hundredfold has an app for macOS, Windows, Linux, Android, and iPhone and iPad. It shows the same screens as the browser and
connects to a gateway you already run.

**There are no downloads yet. You build the app from the source code**, on the kind of computer it is for. If you don't want to do
that, use the browser: everything except the extras below works there, on a phone too.

## What the app adds

| App | Extras |
|---|---|
| Desktop | Its own window, [custom apps](apps.md) on Linux, [starting the gateway](#let-the-desktop-app-start-the-gateway) on the same computer, [more keyboard shortcuts](keyboard-shortcuts.md), and files saved straight to your Downloads folder |
| Android | [Voice mode](voice.md) that carries on with the screen locked, and [calendar notifications](calendar-notifications.md) |
| iPhone and iPad | [Calendar notifications](calendar-notifications.md) |

You can pair one app with several gateways and switch between them.

## Get ready to build

You need Git, Node.js 24, pnpm, [Rust](https://rustup.rs) 1.94 or later and the Tauri command-line tool.

```bash
git clone https://github.com/hundredfoldhq/hundredfold.git
cd hundredfold
pnpm install
cargo install tauri-cli --version "^2" --locked
```

## Build the desktop app

On Debian or Ubuntu, install these first:

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev patchelf
```

Then, on any of the three systems:

```bash
pnpm --filter @hundredfold/shell desktop:build
```

The installers are in `packages/shell/src-tauri/target/release/bundle/`:

| Built on | You get |
|---|---|
| macOS | `Hundredfold.app` and a `.dmg` |
| Windows | A setup `.exe` |
| Linux | A `.deb` and an `.AppImage` |

They are not signed. On a Mac, right-click the app and choose **Open** the first time. Windows asks before it runs the installer.

## Build the Android app

You need a JDK (version 17), the Android SDK and the Android NDK. The
[shell's README](https://github.com/hundredfoldhq/hundredfold/blob/main/packages/shell/README.md) lists the versions and how to
install them without changing the rest of your system.

```bash
cd packages/shell
cargo tauri android build --debug --apk --target aarch64 --config src-tauri/tauri.conf.json --ci
```

Copy the file from `src-tauri/gen/android/app/build/outputs/apk/universal/debug/` to your phone and open it. Android asks you to
allow installs from that source. The app runs on Android 7 and later.

## Build the iPhone and iPad app

You need a Mac with Xcode and an Apple development team, which comes with an Apple developer account.

```bash
pnpm --filter @hundredfold/shell build:frontend
cd packages/shell
cargo tauri ios open
```

In Xcode, choose your team under **Signing & Capabilities**, pick your device and press Run.

Custom apps, calendar notifications and voice with the screen locked have not been tested on an iPhone or iPad yet.

## Connect to your gateway

1. On the gateway's machine, run `hundredfold pair`. It prints a one-time code.
2. In the app, enter your gateway's address and the code, then press **Pair gateway**.

The address must start with `https://`, unless the gateway runs on the same computer as the app. See
[Behind a proxy](behind-a-proxy.md) for ways to get an HTTPS address.

To add another gateway later, use **Add gateway** in the gateway switcher.

## Let the desktop app start the gateway

If your gateway is on the same computer and isn't running, the desktop app starts it when you open the app. The gateway keeps running
after you close the app. If it can't be started, the screen says why and has **Try again**.

Start the gateway once from a terminal on that computer first, and again after you restore a backup or upgrade from a version
without this. The app then knows how to start it. It never starts a gateway on another machine, or one that last ran in Docker.

This has only been tried on Linux so far, not on a Mac or Windows.

## How long you stay connected

The app keeps its sign-in in your system's own password store: Keychain on Apple devices, Credential Manager on Windows, and GNOME
Keyring or KWallet on Linux.

**Android has to pair again each time the app restarts**, because it keeps the sign-in in memory only. So does Linux when there is no
password store.

## Limits

- [Custom apps](apps.md) run inside the Linux, Android, iPhone and iPad apps, [with a few differences](apps.md#in-the-linux-and-phone-apps). The
  Mac and Windows apps don't run them yet: **Open in the browser** takes you to them.
- Attachments are limited to 8 MB each. In a browser the limit is 50 MB.
- The app doesn't update itself. Build it again after you upgrade the gateway.
- There is no App Store or Google Play version.

## Related

- [Sign-in](sign-in.md)
- [Behind a proxy or tunnel](behind-a-proxy.md)
- [Voice mode](voice.md)
- [Calendar notifications](calendar-notifications.md)
