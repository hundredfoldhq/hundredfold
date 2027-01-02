# Phone screens: a stack instead of tabs

On a phone the dashboard keeps every open chat, Todo and page as a tab in a strip, and draws one of them at a time. This
replaces that with what a phone app does: opening something pushes a screen, and back (a swipe, the button, the system's
Back) takes it off again and shows the one under it as it was left.

## What is there today

| Where | What it is | Here |
|---|---|---|
| `packages/web/src/components/shell/workspace-shell.tsx:17` | Every address a tab owns renders one page, the chat page, at every width | Forks here: phone width gets the stack |
| `packages/web/src/routes/chat/phone-workspace.tsx:98` | The phone's one pane, which draws the layout's focused tab; the tab before it is unmounted | Removed |
| `packages/web/src/routes/chat/mobile-session-tabs.tsx:128`, `use-mobile-session-tabs.tsx:102`, `phone-strip.ts:10` | The tab strip | Removed |
| `packages/web/src/routes/chat/use-route-tabs.ts:69` | Effects that keep the address and the focused tab as one, in both directions | Desktop only |
| `packages/web/src/components/consoles/use-phone-consoles.ts:78` | Which list the phone's list view holds | Removed: the consoles list is a screen |
| `packages/web/src/components/edge-back/edge-back-layer.tsx:188` | The swipe back. It drags the live view off a copy of the previous one's DOM, then navigates, and the previous view is built again | Removed: what is under a screen is the screen itself |
| `packages/web/src/components/edge-back/previous-view-snapshot.ts:49` | The DOM copies | Removed |
| `packages/web/src/components/edge-back/use-edge-back-gesture.ts:105` | The gesture's thresholds, as a pure reducer | Kept |
| `packages/web/src/components/edge-back/use-edge-back-gesture.ts:167` | A cancelled pointer is read as a release, so it can commit | Fixed: a cancelled pointer always cancels |
| `packages/web/src/components/shell/tabs/app-tab-view.tsx:90` | A page rendered against an address that is not the window's | Its technique is the screen's (below) |
| `packages/web/src/components/shell/tabs/registry.ts:318` | An address to a kind and an id | Kept: it says what a screen shows |
| `packages/web/src/components/shell/tabs/app-tabs.ts:111` | The query parameters under which a page shows a view pushed over itself | Extended |
| `packages/web/src/components/chat/tab-scroll.tsx:130`, `routes/chat/read-positions.ts:34` | Scroll kept for a document or a chat that is built again | Kept, for screens deep enough to be unmounted |
| `packages/shell/src-tauri/gen/android/app/src/main/java/run/hundredfold/shell/MainActivity.kt:52` | Android's Back steps the web view's history | Extended with the gesture's progress |
| `packages/web/src/lib/native-app-links.ts:91`, `hooks/use-phone-notices.ts:74` | A link or a notification navigates | Kept, with a back target made for a cold start |

The mobile app is a Tauri shell around this web client. There is no React Native in it, so a native stack library is not an
option short of a second client. The stack is built in the page, where the screens are.

## Decisions

**D1. Width decides, not the shell.** Everything that gets the phone layout today (`isTabLayoutWidth` false) gets the stack:
the apps, a phone's browser, an upright tablet, and a narrow desktop window. One phone model, not two. Desktop width is
unchanged, and keeps its tabs. The stack never reads or writes the tab layout, so what was open at desktop width is there
when the window is wide again.

**D2. A fork, not a mode.** `WorkspaceShell` renders the chat page at desktop width and `PhoneApp` at phone width, each its own
lazy chunk. The chat page loses its phone branches.

**D3. One history entry is one screen.** The browser's history is the stack; nothing else holds its order. So the back button,
the swipe, Android's Back and a browser's Back are all the same step, and none can disagree with the others.

**D4. The screen under the top one is live.** It is mounted, hidden and inert, with its scroll, its state and its composer as
they were. The swipe uncovers it; nothing is copied or rebuilt.

**D5. The bottom bar stays, on the bottom screen only.** It is the app's navigation (Settings > Navigation orders it), not the
tabs this replaces. It is drawn inside the bottom screen, so a pushed screen covers it and a swipe uncovers it. A press on it
swaps the bottom screen in place, with no slide and no history entry, as a native tab bar does. Android's Back on the bottom
screen leaves the app, as now.

## The stack

`components/phone-stack/stack.ts`, pure, with no React in it.

```ts
interface Screen {
  id: string            // stable for the screen's life; the React key
  view: string          // what it shows: viewOf(location)
  entries: HistoryEntry[] // almost always one; see "Same view"
  gone?: boolean        // what it showed was deleted
}
interface HistoryEntry { key: string; index: number; location: Location }

viewOf(location): string
reduce(stack, event): { stack, transition: "push" | "pop" | "none" }
//  event: { type: "PUSH" | "REPLACE" | "POP", location, index, adopt?: boolean }
stepsBack(stack): number        // entries to go back by to reach the next live screen; 0 at the bottom
parentsOf(path, barItems): string[] // the addresses under a screen that was opened cold
live(stack): Set<string>        // the screens that are mounted
```

`index` is the router's own count (`history.state.idx`).

- **PUSH** of another view: a screen on top, `push`. What was ahead in history is dropped.
- **PUSH of the view on top** (the live-call bar pressed in the call's own chat): another entry of the same screen, `none`.
  `stepsBack` counts it, so one swipe still leaves the screen.
- **REPLACE**: the same view, or `adopt`, keeps the screen and its `id`, so nothing remounts. `adopt` is a new chat's composer
  becoming the chat it created, and it says so with `state.adopt: true` on that replace. Any other view is a new screen in its
  place, `none`, except the view just beneath: the top screen then leaves and the entry joins the one that shows it, `pop`.
  The entries of deleted screens skipped on the way join it too, so a browser's Back onto one of them stays in the stack.
- **POP** to an entry below: the screens above leave, `pop`, straight to the target however many there are. To one ahead (a
  browser's Forward): `push`. To an entry the stack does not know: that view as the bottom screen, `none`.

**What a view is.** `viewOf` is the registry's tab id, with what tells two screens of one kind apart:

| Address | View |
|---|---|
| `/` | `chats`, or `consoles` with that state |
| `/?session=<id>` | the chat |
| `/?employee=<name>` | a new chat with that agent, a view of its own: as `chats` it would go back to the list |
| `/apps/<id>` and below | the app, one screen whatever its path: a screen per path would build its frame again |
| `/todos`, `/todos/b/<board>` | one view: changing board is not a step back |
| `/todos/<id>` | the Todo; with `?view=board` its board is a view of its own |
| a page (`/settings`, `/notes`, `/cron`, ...) | the page and what its path names, so a list and its detail are two screens |
| a page's pushed view | as above with that parameter (`memory`: `add`, `entry`; `settings`: `webhooks`) |
| anything else in a query | not part of it: a filter is not a screen |
| a file, a sub-agent, a board of its own, a new chat | no address today: the entry keeps the address under it and names the view in `state.screen` |
| `/more` | no screen: a sheet over the one on top. A row replaces its entry, which makes that row's page a pushed screen |

**Live screens.** The top one, the three under it, and the chat list whenever it is the bottom screen. A view shown twice in
the stack is mounted only for its uppermost screen: two panes on one chat would share its draft and its live state. One
still sliding out counts, so a covered screen with its view mounts when the slide is over. Where the screen uncovered is the
one with that view (a deleted screen between two copies, or a jump), it takes the other's place at once: nothing slides, and a
swipe decides without moving the screen. `live(stack, leaving)` alone says what is mounted, and a popped screen is unmounted,
with nothing kept of it, once its slide ends, is cut short or is skipped. A screen
that comes back within reach mounts hidden, ahead of the swipe that could uncover it, and its scroll is put back from
`read-positions` or `tab-scroll`.

**A screen's own navigation** goes to the window only from the top screen. From a covered one (or from the top one while the
More sheet's entry is the current one) a `replace` changes its own entry, a `go` does nothing, and a push goes to the window.
A covered screen may settle its address within its own view, never change what it shows: a `replace` to another view is
dropped, except the one that adopts (a new chat taking the address of the chat it created).
When a screen that settled its address while covered is on top again, the window's address is replaced with its own. A `go`
back from the top screen (a page's own `navigate(-1)`) is a back that was asked for, as under "Motion".

**A push to the screen just beneath is a back.** A page's own "‹ Cron" link, a delete that returns to its list, a link back to
the chat this one came from: each names what is already there. The screen's navigator turns it into `go(-stepsBack)`, so the
stack does not grow in circles and the list comes back as it was left. A `replace` with that view, as a delete makes, is a
back in the same way. The navigator also turns a push of the view already on top into a replace.

It is a back only when that screen already shows what the address asks for: the same path, and every query parameter and
fragment the address names (a filter the screen has and the address does not name stays). An address that asks for more
(another board, a message to show, another path of an app) is pushed as any other, and a `replace` that asks for more
takes the top screen off and shows it in the one beneath.

**A screen whose subject is deleted** is marked `gone`. On top, it goes back by itself. Further down, it is skipped.

**Back inside a custom app goes back inside the app.** An app is one screen whatever its path, and its own links go through
the window, so each adds an entry to that same screen. While the top screen is an app and the entry under its current one has
another path of that app, a back, however it was asked for, steps one entry (`stepsWithin`). Nothing slides and a swipe
decides without moving the screen, as for two screens with one view. At the app's first entry back leaves the app.

## A screen

Each screen renders against its own entry's location, not the window's: `ScreenRouter` gives it a location context, a
navigation context and a route context with `isDataRoute: false`, which is what makes `useNavigate` use that navigator
(`app-tab-view.tsx:29` already relies on this). A covered screen that settles its own address (a `replace`) changes its entry's
location and not the window's.

- It has one header: a back control, the title, its actions. The bottom screen has no back control. The calendar heads itself
  (`docs/design/hero-theme/CALENDAR-LOOK.md`), so it draws the back control in its own header when it was pushed, and so do a
  Todo (its crumb bar) and a page's pushed view. A page's own link up to its list is not drawn where the header has a back.
  The bottom screen's lists (chats, consoles) name themselves; pushed, their header is the back control alone.
- A pushed screen never slides in blank. From its first frame it has a working back control and a loading state, whether
  its view's chunk or data is still on the way or did not come. A view that heads itself has its back control stood in
  where it will draw it, so nothing moves when it lands, and its states with no header of their own keep that stand-in.
  The Todo and board chunks are fetched once the app is idle (`preloadable`: `lazy()` alone would still hold its
  fallback for 300ms).
- `usePhoneScreen()` gives `{ top, depth, back, backLabel, gone }`. `depth` is how many screens are under this one, and
  `gone` marks its subject deleted. Every back control calls `back`. None calls `navigate(-1)` or names a parent's address.
- Covered: `visibility: hidden` and `inert`, never `display: none`, which loses scroll offsets. A covered chat is not the active
  pane, so it marks nothing read and takes no focus.
- A list under something of its own stays a list: Notes in the stack never reopens the last note on a `POP` to `/notes`,
  which a covered or cold-started screen gets. Desktop keeps that restore.
- A link that only asks the chat page to open a tab (`/?open=...`) names the screen itself, and the router is sent there.
- A push takes the focus off the field it is in, which puts the keyboard away. Focus goes to the new screen's heading, and on the
  way back to what was pressed.
- An open sheet, menu or dialog closes when its screen is covered: whatever was open as the push happened is sent Escape
  once the router has rendered, so one that may not be dismissed stays. A view that is itself drawn as a dialog (a Todo's
  board) has to be drawn as a screen, or covering it closes it.

## Motion

Two layers, moved by `transform` alone and written straight to the elements. The top one crosses the whole width; the one
under it starts a quarter of the width to the left and arrives with it, under a scrim that clears. 350 ms with
`cubic-bezier(0.32, 0.72, 0, 1)`; after a swipe, what is left of it at the finger's speed, between 120 and 300 ms. The same on
both platforms.

- The new screen slides at once, with its loading state if its code or data is not here yet.
- A back during a push finishes the push first. Nothing queues.
- Reduced motion: no slide. The swipe still decides.
- No view transitions at phone width. They freeze the page to a picture, which is what a slide cannot have.
- A POP that lands while a cancelled swipe is still sliding back carries the screen on from where it is drawn.

Android's Back drives the same stage. It offers the four calls of `__HUNDREDFOLD_BACK__` (below) as `phoneBackDriver()`
(`components/phone-stack/back-driver.ts`), which the global delegates to; it is null where no stack is mounted. A `commit`
with no progress before it is a press of a button and plays the whole slide. After progress it finishes from where the screen
is, whatever that is, with none of the page gesture's thresholds. A `commit` while a back is still landing answers true and
does nothing.

**A back, however it was asked for.** The screen stays where the finger left it, history steps, and when the router lands on the
entry below the rest of the slide plays. The uncovered screen takes touches from then, not once it has stopped. If the router
has not landed in 300 ms (an editor asking whether to leave, `leave-guard.tsx:14`), the screen slides back.

## Who owns the edge

| Where | The gesture |
|---|---|
| iPhone and iPad app | The page's. The web view's own is off |
| Android app, gesture navigation, Android 14 and later | The system's, which reports its progress; the screen follows it |
| Android app, older, or with buttons | The page's, where the system does not take the touch first |
| Browser or installed page on iPhone and iPad | The browser's, which cannot be turned off and has its own slide. The page does not arm, and plays no slide for a POP it did not ask for; its own push or replace slides |
| Any other browser | The page's. A POP the browser has already animated (`PopStateEvent.hasUAVisualTransition`) is not animated again |

The page's gesture starts in the left 24 px (`EDGE_GUTTER_PX`) and nowhere else. The calendar's day steps, swipe to done and the
chat rows already leave that strip alone and go on doing so. It does not start with a sheet, menu or dialog open, at the bottom
screen, or from a second finger. A new first finger while a drag is being followed means its lift was never heard: that drag
is cancelled and the new one starts afresh.

### Android

The activity's back callback reports to the page and asks it first:

```ts
window.__HUNDREDFOLD_BACK__ = {
  start(edge: "left" | "right"): boolean        // false: nothing to slide
  progress(fraction: number, x: number): void   // 0 to 1; x in CSS px, NaN with no finger
  cancel(): void
  commit(): boolean                             // true: the page took it
}
```

`commit` answers in this order: an open sheet, menu or dialog closes; else the stack goes back by `stepsBack`; else false, and
the activity does what it does today. From the left edge the screen follows `x`. From the right, where the finger and the screen
move apart, it follows `fraction`. With no such object on the page (the pairing screen) the activity does as today.
The manifest turns the callback on for the versions that ask for it.

The page's side is `installAndroidBack(handlers)` in `platform/android-back.ts`, which returns the function that removes it.
What the handlers can count on:

- **A gesture whose `start` answered true ends in exactly one of `commit` and `cancel`.** `progress` and `cancel` come only
  after such a `start`; `progress` comes at most once a frame and never after the gesture ended. Removing or replacing the
  handlers during one cancels it.
- **`commit` also comes with no `start` that answered true**: an open sheet still closes on Back.
- **`start` then `commit` with nothing between is a button, or a flick quicker than a frame.** Android 14 reports a press of
  the Back button or key as a gesture from the left edge at (0, 0): the page gets `start("left")` and `commit`, and no
  progress. Do not tell the two apart by it.
- **`fraction` is the system's own smoothed progress**, counted from where it took the gesture. It lags the finger (a finger
  60% across read 0.48 on the emulator) and need not reach 1 before the commit.
- **One Back never acts twice.** The activity first asks the page only whether the object is there, and sends `commit` once it
  says so. With no answer in 1 s (hung, busy, reloading) the activity acts itself and `commit` is never sent: a `start` the
  page accepted ends in `cancel` instead, and with none the handlers hear nothing. Once `commit` is sent the activity acts
  only if the answer is not true. One still unanswered after 1 s frees Back for the next press, and nothing else happens.
  So `commit` may take as long as it needs, though a screen that answers late feels stuck.
- A gesture or press begun while a Back is unanswered is not reported, and does nothing.

**Selected text.** The toolbar over a selection closes first, in the activity, and the page hears nothing of that Back.

**Tauri's Back callback.** Tauri's app plugin adds a callback of its own, on while the web view has history, which would take
the gesture and step back without asking the page. The activity moves its own back on top each time the history changes.

## Opening from outside

- **While the app runs**, a link or a notification pushes its screen. Back is where the person was. If it is already on top,
  nothing moves. A notification that started the app arrives after the first screen is up and untouched: an address on the
  bottom bar then takes that screen's place, as it would cold.
- **Cold**, the screens it would have been reached through are put under it first: a chat over the chat list, a Todo over the
  board, a Todo's board over the Todo, a note over the notes list, a cron job over the cron list, a Settings section over
  Settings, a skill over Skills, a page's pushed view over the page, anything else over the chat list. The chain stops at the
  first address that is on the bottom bar, which is then the bottom screen. The stage writes it into history as it
  mounts, before anything is painted, so nothing under the screen is seen on the way, and replaces the current entry
  once, which brings the router's count level. Only the stage does this: a board member's app never mounts it, and keeps
  its own history.
- **A reload** finds its stack in `sessionStorage`, by the history entry it is on and its address. If it is not there, or
  the entry is one the router never counted (a new load in the same tab), it is a cold start.
- **A window made narrow** is a cold start on the address it is at.

## Not in this

- Tabs at desktop width, the tab layout and its storage.
- Board members' app, which has its own frame.
- A swipe from anywhere but the edge.

## Acceptance

1. On a phone or an emulator, recorded: a push, a swipe back that follows the finger, a swipe let go early, and a list and a
   chat each back at the scroll they were left at.
2. No tab strip at phone width. Desktop captures are the same as before.
3. Calendar day steps, swipe to done, chat row actions and sheets work, on the bottom screen and on a pushed one.
4. Android's Back, by gesture and by button: closes a sheet, goes back one screen, leaves from the bottom one without ending the
   process.
5. A link and a notification, cold and running, each open their screen with the back target above.
6. History length is stack depth after: list, chat, Todo, back, back; and after a round trip between two chats.
7. A new chat's first message does not remount its composer.
8. The initial critical path stays within `perf-budgets.json`, and desktop does not load the phone's chunk.

## Parts

1. **The stack**: `components/phone-stack/`: `stack.ts`, `ScreenRouter`, the stage (layers, motion, gesture), with tests against
   a browser router in jsdom (a memory router exposes no history index). Nothing uses it yet.
2. **Android's Back**: the activity, the page's side of `__HUNDREDFOLD_BACK__` against the interface above, the emulator run.
3. **The phone app**: `PhoneApp` and its screens, the fork in `WorkspaceShell`, cold starts, the removals, the guide
   (`docs/workspace.md`, "Use tabs on a phone"), a browser journey. Needs 1.
4. **On a device**: the whole of Acceptance on the emulator, with recordings. Needs 2 and 3.
