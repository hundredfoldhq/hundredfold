# Desktop and phone apps

Hundredfold has an app for macOS, Windows, Linux, Android, and iPhone and iPad. It shows the same screens as the browser and
connects to a gateway you already run.

**There are no downloads yet. You build the app from the source code**, on the kind of computer it is for. If you don't want to do
that, use the browser: everything works there, on a phone too, apart from the extras below. [Custom apps](apps.md) are the
exception: they run in a browser as well.

## What the app adds

| App | Extras |
|---|---|
| Desktop | Its own window, [custom apps](apps.md) on Linux, [starting the gateway](#let-the-desktop-app-start-the-gateway) on the same computer, [more keyboard shortcuts](keyboard-shortcuts.md), and files saved straight to your Downloads folder |
| Android | [Voice mode](voice.md) that carries on with the screen locked, [calendar notifications](calendar-notifications.md), [custom apps](apps.md) and [links that open in the app](#open-links-in-the-app) |
| iPhone and iPad | [Calendar notifications](calendar-notifications.md), [custom apps](apps.md) and [links that open in the app](#open-links-in-the-app) |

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
cargo tauri android build --debug --apk --target aarch64 --ci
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

Calendar notifications and voice with the screen locked have not been tested on an iPhone or iPad yet, and
[custom apps](apps.md#in-the-linux-and-phone-apps) have had little testing on a device.

## Connect to your gateway

1. On the gateway's machine, run `hundredfold pair`. It prints a one-time code.
2. In the app, enter your gateway's address and the code, then press **Pair gateway**.

The address must start with `https://`, unless the gateway runs on the same computer as the app. See
[Behind a proxy](behind-a-proxy.md) for ways to get an HTTPS address.

To add another gateway later, use **Add gateway** in the gateway switcher.

## Open links in the app

A link to a chat, a Todo or an [app page](apps.md) is an ordinary `https` address on your gateway. On a phone or tablet the page
it opens has a bar with **Open**, which takes you to the same page in the app. That needs no setup. The bar never opens the app
by itself, and it goes away for good on that browser if you dismiss it. It shows only on an `https` address: the app opens no
others.

To have the phone open such a link in the app straight away, build the app for your gateway:

```bash
pnpm --filter @hundredfold/shell links:set gateway.example.com
```

Give host names alone, one or more, without `https://` or a port. Then build the app as above. With no host it takes them away again.

It changes two files that are part of the source code, `AndroidManifest.xml` and `hundredfold-shell_iOS.entitlements`, to name your
hosts: don't commit that. If you undo the changes with git, or run `ios:init` or `android:init`, run `links:set` again before you
build. Don't add `--config src-tauri/tauri.conf.json` to the build command: it drops the hosts.

### On iPhone and iPad

This has not been tested on a device yet.

1. You need a paid Apple developer team. A free one can't sign an app that does this. It works in an app you run from Xcode
   for development, not in a TestFlight or App Store build.
2. Run `links:set`, then build the app in Xcode.
3. Add the app to the gateway's `config.yaml`. The team id is the ten characters under **Membership details** in your
   [Apple developer account](https://developer.apple.com/account).

   ```yaml
   gateway:
     appLinks:
       ios: ["ABCDE12345.run.hundredfold.shell"]
   ```

4. On the phone, turn on **Settings > Developer > Associated Domains Development**.
5. If your gateway is on a private network, connect the phone to it before you install the app. The phone reads the gateway's
   list of apps itself. A sign-in page in front of the gateway, from a proxy or tunnel, hides that list from the phone.

### On Android

1. Run `links:set`, then build and install the app.
2. In the phone's settings, open the app's **App info > Open by default > Add link**, and turn your gateway's address on.

A gateway the public internet can reach can be verified instead, so there is nothing to turn on. For that, add the app and its
signing certificate's fingerprint to `config.yaml`. `keytool -list -v` prints the fingerprint of a key store.

```yaml
gateway:
  appLinks:
    android:
      - package: run.hundredfold.shell
        sha256: ["AA:BB:..."]
```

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
