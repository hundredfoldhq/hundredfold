# Custom apps in a frame: the isolation model

Contributor notes. For how to use this, see [Custom apps: In the Linux and phone apps](../apps.md#in-the-linux-and-phone-apps).

In a tab of its own in a browser an app's page runs in the dashboard's own realm, with the dashboard's authority. In a note it
never does: there it runs in a frame, in a browser too ([below](#in-a-browser)). An installed app always uses a frame: its dashboard holds the shell's bridge (the paired gateway's requests; on a computer, saving to Downloads and
starting a gateway; on a phone, native voice and notifications). This is what holds such a frame. The Linux, Android, iPhone and iPad apps share all of it but [how the shell is kept out of the frame](#platforms).

## What is protected, and what is not

Protected from an app's **page code**, assuming it is hostile and controls everything inside its frame:

- the shell's bridge and IPC, and so the gateway credential and the person's files;
- the dashboard's document, state and storage;
- every other app's page, and its own server routes and shared data as seen from this app's frame;
- what the person types outside the frame, the microphone and the camera.

Not protected, by design:

- **An app's server half.** `server`, `webhooks`, `search` and `background` run in a gateway worker with full Node access,
  as before. The frame does not make an app safe to enable.
- **The SDK's `host` verbs.** `host.sessions.spawn` starts an agent, `host.todos.*`, `host.notes.*`,
  `host.connectors.send` and the rest act on the whole gateway. They are the agreed app API, the same as in the web UI.
- **The window staying usable.** A frame shares the window's main thread, so an app that loops hangs the app, and one can
  fill its frame with anything. Turn it off in **Settings > Apps** from a browser.
- An app in a tab of its own in a browser. Nothing here changes it.

## The frame

`packages/web` builds `app-frame.html` and one classic script, `app-frame.js`, apart from the dashboard
(`vite.app-frame.config.ts`). The shell bundles them and serves the page with a policy of its own
(`packages/shell/src-tauri/src/app_frame.rs`); every other page keeps the dashboard's.

- The `<iframe>` has `sandbox="allow-scripts allow-forms allow-modals"`, and the page's policy repeats it. Without
  `allow-same-origin` the frame has an opaque origin: no access to the parent, to storage or to cookies
  ([what an app gets instead](#storage)). Without
  `allow-top-navigation` and `allow-popups` it cannot move the window or open another. Its `allow` refuses the camera,
  the microphone, screen capture and location: the Linux shell answers a microphone request from its window with a yes
  (`linux_media.rs`), the phone ones once voice mode was allowed it, and the request does not say which frame asked.
- Its policy is `default-src 'none'` with `connect-src 'none'`: no `fetch`, XHR or WebSocket, to the gateway, to
  `ipc://` or anywhere. Scripts come from `app-frame.js` and `blob:` (the app's own code).
- The dashboard's policy (`default-src 'self'`) keeps a frame from navigating away from the app's own pages.
- A link an app opens goes to the browser, never into the window: `tauri.localhost`, which is the shell's own address
  on Windows and Android, is an ordinary web address to the Linux and macOS shell (`navigation.rs`).
- The shell's scripts, the bridge and the IPC key included, reach the shell's own page only. How depends on the
  [platform](#platforms).
- The frame looks for itself (`runtime/alone.ts`): before it takes a port or any app code it checks that its window has
  neither the bridge, Tauri's internals nor an IPC object. If it finds one it says so and is taken down, and the app is
  not run. This is for an update of a web view or of Tauri that changes what a frame is given.

## In a browser

The gateway serves `app-frame.html` from the web build with a policy of its own (`gateway/app-frame-page.ts`,
`shared/app-frame-policy.ts`). The policy goes with the file, so the page is always served with it.

- The page has no origin of its own and no network, and only the gateway's own pages may frame it. Its policy names the gateway by
  the address its reader reached it at, behind a proxy too. No browser takes an IPv6 address in a policy, or a
  name with an underscore. Nothing may frame the page there, and an app says so at once (`canFrameAt`).
- It runs nothing in a tab of its own, or anywhere it has an origin. It takes orders from the page at the top, once.
- The frame stands in a **holder** (`seat.ts`): an empty frame of the dashboard's whose policy allows `/app-frame.html` and nothing
  else. The dashboard's own page has no such policy, because an app in a tab of its own may show other sites.
- Only the document the dashboard put there is given the app. `page-watch.ts` hides the frame when that page goes, and takes it down
  if the page is not back in 2 seconds. What keeps other sites out is the holder's policy, and the watch comes after it.
- An app whose block was moved is no longer in use, until the person presses in it again.
- The holder is as light or as dark as the dashboard, so what is behind an app shows through it.
- The web build, the npm package and `pnpm dev` have the page, which is the same one in each. The service worker leaves it alone.

## In a note

`FramedAppView` takes a `guest` (`guest.ts`) where the frame stands in a note. The frame's own page is told that it does, so that
the last card of an app goes on to the foot of its box (`runtime/fill.ts`). The app is handed nothing of it, and can read it from its page: that it is in a note, and not which.

- A link to the app's own pages is the guest's: it shows that page where the app is.
- Another page of the dashboard opens only for somebody who is using the app just then, and another app's page does not open. What is
  judged is what the address comes to once the router has read it, and that is what is opened.
- A web link opens in a new tab that is told nothing of this one.
- A press in the app is told to the guest, which raises it round the note's editor: menus close, the note's pane comes to the front, and
  the editor does not hear it.
- Where the app has no more to scroll, a finger or a wheel over it scrolls the note.
- The guest is told when the person begins to use the app and when they no longer do. The note's editor hears no keys in between.
- **Escape** comes out of the app and is told to the guest: once where the app had no use for the key, and at the second press within a
  second whatever the app does with it. A dialog or popover of the browser's own closes first. It is not heard in a page inside the
  app's: [Tab leads out of that](#who-has-the-keyboard), into the app or past it. A page inside that keeps Tab for itself is the one
  exception.
- A Tab the note's editor uses, to indent a line, goes into no app.
- A shortcut pressed in an app, or while Tab has stopped at its edge, goes to the dashboard and not to the note's editor.
- When a frame is taken down the guest is told why, and draws what stands in its place.

## The only way out

The frame gets two `MessagePort`s from the dashboard. One only [says what the person does in the frame](#who-has-the-keyboard).
The app's source comes over the other, and everything the app asks for goes back over it. `apps/frame/broker.ts` answers,
and is made for one app id that no message can change. A message names an operation, never a gateway address or a method.

| Message | What the dashboard does |
|---|---|
| `call` | `POST /api/apps/<this app>/call/<fn>`; `fn` must be a JavaScript identifier |
| `write` | `POST /api/apps/<this app>/shared/<key>`; `key` must be a shared key |
| `asset` | `GET /api/apps/<this app>/assets/<path>`; no part of the path may be `.`, `..` or hold a slash |
| `socket` | opens or closes `GET /api/apps/<this app>/shared`, at most four |
| `verb` | one of the SDK's host verbs, from a fixed table, each argument rebuilt from the declared fields |
| `storage` | keeps a write to this app's own `localStorage` or `sessionStorage` ([below](#storage)) |
| `listen` | forwards a gateway event type, as `host.onEvent` does in the web UI. Neither carries events about people's notes |
| `notify` | a notice |
| `cannot` | tells the person that an app in a frame cannot save a file, or open a link that is not a web page |
| `navigate` | a path inside the dashboard of at most 2,000 characters (it is remembered), at most twenty in ten seconds. [In a note](#in-a-note) it is judged first |
| `open` | an `http(s)` link: from the frame the person is using, right after a press, at most one in five seconds, and never the gateway's own address |
| `key` | a shortcut from a fixed list (`forwarded-keys.ts`), as it is where the dashboard runs, from the frame the person is using, right after a press; one that closes, opens or splits at most once in five seconds |

The dashboard also loads the app's source, its icon and its row, as it does in the browser.

A document is connected once. A frame whose page starts again is put in again, up to four times, so that only a document no
app code has run in is ever given the ports.

A new frame has 10 seconds for its page to say that it is ready (`starting.ts`). One that has loaded and does not say so is put in again,
twice at most: no app has begun in it, so nothing is lost. After that the app says that it could not load, with **Try again**.

## Who has the keyboard

**What is typed goes where it was being typed until the person presses in the app.** The frame the person is using is one they gave
the focus to (`person.ts`): by a press in it, by Tab, or by something of the dashboard's that gives it back, as a closing palette
does. A focus that arrives any other way goes back to where it was, in the dashboard or in another app's frame. Where the pointer
is does not matter.

The dashboard hears nothing that happens inside a frame, so the frame's own script tells it (`runtime/presses.ts`), on the port
that is for nothing else:

| Report | When |
|---|---|
| `press` | a mouse or pen goes down, or a finger is lifted or held for a menu. A scroll is not a press |
| `came` | the frame has the keyboard |
| `left` | it has it no longer |
| `tabbed` | the same, by Tab. A Tab the app used, to indent, is not one |
| `inner`, `innerUsed` | asked by the dashboard: a frame inside this one has the keyboard, and was perhaps just pressed in |

The script starts before any app code, reports only what the browser itself raised, reads that as the browser has it, and keeps that port
to itself. A press gives its frame a focus that comes within a second of it, before or after, unless the person has been back in the
dashboard since. What only a press may do, such as opening a link, waits a moment for word of one: the two come by different ports, in
either order. An app that starts again while it is in use keeps the keyboard.

A press is also replayed on the `<iframe>` element, so its pane comes forward and open menus shut. It is replayed without a place, as no
real press is ever heard there, so a gesture that reads where a press was (`use-edge-back-gesture.ts`) leaves those alone.

**A press in a frame inside an app's page does not give the app the keyboard.** No browser tells the page of
one. Pressed in first, the app has the keyboard, and a frame inside it has it from there, as a field would. Such presses are let pass
five times in ten seconds while something is being typed elsewhere.

**Tab leads out of such a frame**, into the app or past it. No browser tells of that Tab either, and it is not to be taken for another app
reaching for the keyboard. So while a frame inside an app may have it, Tab stops at the edge of the app on the way past (`edges.ts`), with an
outline around it, and the next one goes on to whatever is there. Other apps have no such stop.

A frame that takes the focus a third time in ten seconds while something is being typed is taken down, with a notice naming the app.
With nothing being typed that is the twenty-first time: a touch that turns into a scroll may move the focus a few times and be
harmless, but an app taking it in a tight loop would freeze the window and keep the first key from ever arriving.

`playwright.app-frame.config.ts` runs this in Chromium, Firefox and WebKit, as in an installed app and as in a browser, with no
gateway or shell. `e2e/apps/app-frame.spec.ts` tries the page as a real gateway serves it.

## Storage

In a frame with an opaque origin the browser's `localStorage`, `sessionStorage` and `document.cookie` throw a `SecurityError` on the
first touch, `typeof localStorage` included, and WebKit words it only as "The operation is insecure." So an app that keeps a
setting while it draws would not draw at all. Before any app code runs, `runtime/storage.ts` puts a copy in their place:

- The dashboard sends what the app has stored with its source, so a read answers at once. A write changes the copy and is
  sent on, and `app-storage.ts` keeps it. The app's other open frames get it with a `storage` event.
- An app's `localStorage` is one entry of the dashboard's, `hundredfold.app-storage:<app>@<gateway>`, and the message cannot
  say which: a key an app names is a key inside that entry. `sessionStorage` is held in memory until the page starts again.
- The entry has the gateway in its name, so opening another gateway leaves it where it is. It must not join
  `PROFILE_BOUND_PREFIXES`: those are packed into one value on a switch, and a full app in there could push out the open tabs
  and unsaved note drafts. Forgetting a gateway deletes its apps' entries.
- Each is limited to 256 Ki characters an app, checked in the frame, where the app gets a `QuotaExceededError`, and again by the
  dashboard. The dashboard also limits an entry as written, and all entries on all gateways together to 1 Mi characters, so
  that what apps store always leaves it most of the web view's storage. A write over either of those is not kept, with a warning on
  the console; the app is not told, and has it until its frame closes.
- `document.cookie` reads as empty and ignores a write. IndexedDB, the Cache API and service workers still refuse.

## Platforms

Linux, Android, iPhone and iPad. The model rests on the frame not having the bridge or the IPC key.

- On **Linux** WebKitGTK injects the shell's scripts into the top frame only, as Tauri asks it to.
- On **Android** the web view class that wry generates does not. It adds every script with a rule for any origin, whatever
  Tauri asked, and it adds the IPC as a JavaScript interface, which Android puts in every frame. A frame with nothing but
  the sandbox had the whole bridge, and could send the gateway requests with the paired credential. So
  `src-tauri/.cargo/config.toml` adds members to that class, through the hook wry has for it, and they call
  `OwnPage.kt`: the scripts are added for the shell's own origin (`http://tauri.localhost`), and the IPC is a message
  listener for that origin which also ignores anything but the top frame. A sandboxed frame's origin is opaque and matches
  neither rule, nor does any frame it makes. So an Android frame has no IPC object to post to at all.
  Where the web view is too old for either, the bridge says `appFrames: false`.
  Later versions of wry (0.58 for one) add the IPC from their `Ipc` class, as a message listener for every origin and frame,
  so that class has a member of the same kind. If an update moves it again, the frame finds the IPC in its window and no app
  runs: safe, but broken, and the check below is what tells you.
  `packages/shell/emulator/run-app-frame-test.sh` checks this on an emulator: run it after any update of tauri, wry or
  androidx.webkit.
- On **Windows**, WebView2 runs initialization scripts in every frame whatever is asked (wry documents it), and Tauri adds no
  guard of its own, so a frame would hold both. The Windows app does not offer app frames.
- On **iPhone and iPad** wry asks WebKit for the same thing as on Linux: each of the shell's scripts is a `WKUserScript` for the
  main frame only, and the check that honours it (`LocalFrame::injectUserScriptImmediately`) is code the two web views share.
  The pages are on `tauri://localhost` there too, so the frame's policy is Linux's. This rests on the source of both, and the
  Rust is type-checked for iOS. On an iPhone the frame's own check has passed and app code has run; **typing, timers, links and
  the back swipe have not been checked on a device**. Should it not hold, the frame finds the bridge in its own
  window and no app runs. A tap is a pointer move, then a press, so the pointer is over the frame before a tap moves the
  focus.
- **macOS** has not been run, and does not offer app frames.

A shell offers frames with `appFrames` on its bridge; without it the dashboard shows "Open in the browser".

## Residual risks

- The room for what apps store is shared: an app that fills it leaves none for the others.
- Linux, iPhone and iPad: WebKit registers the IPC message handler for every frame of a view. A frame can post to it; only the
  IPC key, which it does not have, stops the command. Tauri writes a rejected attempt, with the expected key, to the app's error output. A
  frame cannot read that.
- A policy is not a network sandbox against every browser feature. It stops requests, sockets and remote images. On Android,
  iPhone and iPad, and in a browser, a page can still open a WebRTC connection, which speaks to other WebRTC peers and STUN or TURN servers, not to a gateway.
- `alert`, `confirm` and `prompt` are the platform's dialogs, over the whole window. Android's say nothing of who asks, so the
  frame's script has them name the app before any app code runs (`runtime/dialogs.ts`), and keeps the plain ones where that code cannot get at them, and the script runs only in a frame
  the dashboard made. The app still writes the rest, and chooses its name.
- iPhone and iPad: wry gives the web view no dialogs, so `alert` shows nothing and `confirm` answers no, in an app and in the
  dashboard alike.
- iPhone and iPad before iOS 16.4 cannot say that a press just happened (`navigator.userActivation`), so an app's links and
  shortcuts do nothing there.
- An app that sends its own frame to another address is refused, and on Android is left showing the web view's error page.
- After a click in an app, that app chooses which `http(s)` address opens in the browser, and which of the listed shortcuts
  run, Close Tab among them.
- The gateway's own address is refused as this computer knows it, loopback spellings included. It can still be reached by
  another name the gateway answers to, or by an address of the app's own that redirects there, and a signed-in browser then
  runs the app's page with full authority.
- A frame that takes the keyboard has it for the few milliseconds until it is handed back, and a key pressed in them is lost to
  where it was meant for, and can reach the app. It can do so twice in ten seconds while something is being typed before it is taken down.
