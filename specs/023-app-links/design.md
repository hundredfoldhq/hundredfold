# Opening dashboard links in the phone app

A link to a dashboard page (`https://<gateway>/chat/<id>`, `/apps/<app>/<path>`, `/todos/<id>`) followed on a phone, from a QR
code or another app, opens the Hundredfold app on that page. It has to work on an app built from source, for a gateway on a
private address.

## Why two ways in

A phone gives an `https` link to an app only if the app was **built** with that host in it. Every gateway has its own host, so
no single build can list them all.

| Way in | Needs | What the person does |
|---|---|---|
| **Direct**: the phone hands the `https` link to the app | The gateway's host given at build time; on iPhone also the gateway naming the app | Scan, and the app opens |
| **Open in app**: the page in the phone's browser offers it, through `hundredfold://` | Nothing | Scan, then tap **Open** |

Links and printed codes stay the same `https` addresses for both.

Platform facts this rests on:

- **iPhone.** Associated Domains (`applinks:<host>`) needs a paid Apple team. Apple's CDN fetches the association file, which it
  cannot do for a private host; `applinks:<host>?mode=developer` makes the phone fetch it itself. That mode works only for an app
  signed for development, with **Settings > Developer > Associated Domains Development** on.
- **Android 12+.** An app link opens the app if Google could verify the host, or if the person turned the host on under
  **App info > Open by default > Add link**. A private host cannot be verified, so it takes the second.
- An app opening its own universal link goes to the browser on iPhone. On Android it comes back to the app, so handing a link to
  the browser has to name the browser.
- Debug and release builds share one app id (`run.hundredfold.shell`), so a phone holds one of them and there is never a choice.

## 1. The link the web page offers

`hundredfold://open?url=<encodeURIComponent(https address)>`. The whole address travels, so the app knows which gateway it is for.
`hundredfold://<route>` (for example `hundredfold://org`) keeps meaning that route on the gateway in use.

`packages/web/src/lib/app-link.ts` is the one definition of the format and of which pages can be linked. Nothing else
parses or builds one.

## 2. The app

**Shell (Rust).** `deep_link.rs` stops navigating the window. It keeps the newest link in a slot and tells the page one is waiting.
The page takes it. A link that arrives before the page listens, or while the page is starting again, is still in the slot.

Bridge entry, on every platform:

```ts
readonly links?: {
  /** The newest link not yet taken, and forgets it. */
  take(): Promise<string | null>
  /** Calls back when a link is waiting; resolves to the function that stops listening. */
  onWaiting(callback: () => void): Promise<() => void>
  /** Opens an https address in the browser, never in this app. Rejects anything that is not https. */
  openInBrowser(input: { url: string }): Promise<void>
}
```

**Page.** It takes the link at startup, after the saved workspaces are restored, and whenever one is waiting:

| Link | Result |
|---|---|
| Linkable page, gateway in use | Go there in the running app, no reload |
| Linkable page, another paired gateway | Switch to it; the page starts again on the linked page instead of `/` |
| `https` link, gateway not paired or page not linkable | Open it in the browser |
| `hundredfold://open` link, gateway not paired | Stay, and say the app is not paired with `<host>` |
| Anything else | Stay, do nothing |

The gateway is matched on its exact origin. Credentials in the address, another scheme, an encoded slash, backslash or dot, and a
path that does not decode are never opened in the app: such an `https` link goes to the browser, and such an offered one is ignored.

If the gateway does not answer or wants pairing, the pairing screen shows as now. The target is already the page's address, so the
app opens on it once connected. Pairing or choosing a *different* gateway drops the target.

**Android.** An activity recreated from recents gets its first intent again; a link in it must not be followed twice.

**iPhone.** A link that starts the app arrives in the scene's connection options, which `tao` drops before 0.38. The shell needs
Tauri 2.13 or later.

## 3. The gateway

```yaml
gateway:
  appLinks:
    ios: ["ABCDE12345.run.hundredfold.shell"]        # <team id>.<bundle id>
    android:
      - package: run.hundredfold.shell
        sha256: ["AA:BB:..."]                         # signing certificate fingerprints
```

| Request | Set | Not set |
|---|---|---|
| `GET /.well-known/apple-app-site-association` | 200 JSON: `applinks.details[0]` with `appIDs` and `components` for `/chat/*`, `/apps/*`, `/todos/*` | 404 |
| `GET /.well-known/assetlinks.json` | 200 JSON: one `delegate_permission/common.handle_all_urls` statement per package | 404 |

A malformed entry is warned about in the log and left out; the rest are served, and the gateway starts either way.

Both answer `application/json`, without sign-in and without a redirect. They hold nothing but what the config names. Today both fall through
to the dashboard's `index.html` with a 200, which a phone reads as a broken file.

## 4. Building an app that opens links directly

`pnpm --filter @hundredfold/shell links:set <host>...` writes git-ignored `tauri.ios.conf.json` and `tauri.android.conf.json`, which
the Tauri CLI merges by itself (an Xcode run included). With no host it removes them. It also writes the hosts into two tracked files, the
iPhone entitlements and the plugin's block of `AndroidManifest.xml`, with the bytes the plugin itself would write. Neither edit is to be
committed, and `links:set` with no host takes both back out. The committed manifest holds the block for `hundredfold://` alone: the
plugin does not always write it again, and without it the app opens no links.
On iPhone the entitlement and URL type are in place before Xcode reads them, so the first build after setting a host is right.
Without hosts a build is as it is today, and signs with a free Apple team.

The mobile commands must not pass `--config src-tauri/tauri.conf.json`. The CLI reads that file anyway, and naming it merges it again
over the platform file, which puts back the scheme-only list and drops every host. Each generated file repeats the `hundredfold` scheme
entry, because merging replaces the list.

## 5. "Open in app" in the browser

On an iPhone, iPad or Android browser, on a linkable page, a bar offers **Open** and a dismiss that is remembered. It shows above the sign-in
and pairing screens too, since a scanned link often lands in a browser that is not signed in. `/chat/<id>` becomes `/?session=<id>` once
loaded; the bar offers the `/chat/<id>` form. It shows on `https` pages
only, since the app opens nothing else, and floats below the header, so the page does not move but its first lines are covered until the bar
is dismissed. It never shows in the app, in an installed web app, or on a computer, and it never opens
the app by itself: with no app installed that is an error on iPhone.

## Acceptance

Each of the three links opens its page in the app, from closed and from running, both ways in. On a phone without the app and on
desktop the link opens in the browser. An unknown host and a malformed path do not open in the app and do not crash it.
