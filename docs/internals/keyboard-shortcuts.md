Contributor notes. For how to use this, see [Keyboard shortcuts](../keyboard-shortcuts.md).

# Keyboard shortcuts and the command palette

Every shortcut is a **command**. One catalog (`packages/web/src/lib/commands/catalog.ts`) names each
command and the keys that run it; the keyboard dispatcher, the `?` card, Settings → Keyboard Shortcuts, the
palette and the desktop app's menu all read that one list. The behaviour behind a command is registered by
whichever part of the app owns it (`useRegisterCommands`), and a command with nothing registered, or one that
is disabled, is left out of the palette and its key does nothing.

`Mod` is Command on macOS and Control on Windows and Linux. A **chord** is two keys in turn: press the
first, release, then press the second. While a chord waits, the app says so ("Ctrl+K was pressed. Waiting
for the second key…"); an unknown second key cancels it and does nothing else. In the desktop app that key is
swallowed, Escape included (it neither types into the composer nor sends it, and never reaches a terminal), as in VS Code.

## Finding a command

There is one search. Type in Quick Open and the commands whose names match come first, above the Todos, chats,
notes and people that match; arrows run through both and Enter runs or opens the selected one. Each word typed has
to begin a word of the command's name ("close all", "side") or of another name it goes by, so an ordinary search is
not crowded by commands, and at most five are shown, Delete Session last. The "Navigation" and "Actions" headings are
not part of a name here; "Todo", "Cron" and "Help" are. A search narrowed to one kind (a filter row's search) lists no commands.

Show All Commands opens the same palette on the commands alone, marked by a **Commands** pill, with the ones used
last at the top and a looser match. Backspace in the empty field, or the pill's ×, goes to the full search. No
prefix is needed anywhere; typing `>` first still goes to the commands alone, for hands that know it from VS Code.

## Desktop app and browser

| Command | Desktop app | Browser |
|---|---|---|
| Show All Commands | Mod+Shift+P, F1 | F1 |
| Quick Open (search everything, commands included) | Mod+P | Mod+K |
| Keyboard Shortcuts | `?`, Mod+K Mod+S | `?`, Mod+K Mod+S |
| Open Settings | Mod+, | Mod+, |
| Toggle Sidebar | Mod+B, Mod+Alt+S | Mod+B, Mod+Alt+S |
| Split Right | Mod+\ | Mod+\ |
| Focus Pane Left / Right | Mod+K Mod+← / → | Mod+K Mod+← / → |
| Close All Tabs | Mod+K Mod+W | not bound |
| Close Other Tabs | not bound | not bound |
| New Tab, Reopen Closed Tab | Mod+N, Mod+Shift+T | palette only: the browser keeps Mod+N (new window) and Mod+Shift+T, so they are not bound |
| Close Tab | Mod+W | not bound: the browser keeps Mod+W for its own tab (palette only) |
| Next / Previous Tab | Ctrl+Tab, Ctrl+Shift+Tab, Mod+Shift+], Mod+Shift+[ | Mod+Shift+], Mod+Shift+[ |
| Go to Tab 1–8, Last Tab | Mod+1 … Mod+8, Mod+9, Mod+Alt+1 … Mod+Alt+9 | Mod+Alt+1 … Mod+Alt+9 |
| Reload Window | Mod+R | not offered |
| Switch Gateway | palette only | not offered |
| New Chat, Next / Previous Session, Next Agent, Copy Chat, Delete Session, Focus Chat | `N`, `J`, `K`, `E`, `C`, Backspace or Delete, `/` | the same |

Single plain keys (`N`, `J`, `?` and the rest) are ignored while a text field has the focus. Keys with a
modifier, F1 and Escape work from a composer or any other field.

In a browser, **Mod+K opens Quick Open and also starts a chord**: pressing a chord's second key before
typing anything closes the palette and runs the chord (so Mod+K Mod+S shows the shortcut card; pressing Mod+K a second time closes the palette and leaves the chord armed again). Any other key
ends the chord and goes to the palette. On the desktop app Mod+K is only the chord prefix. Mod+K Mod+W cannot
work in a browser, because the browser keeps Mod+W. Mod+P (print) and Mod+Shift+P (a private window in Firefox)
are never bound in a browser.

The embedded terminal keeps its own Ctrl keys. Mod+K, Mod+B, Mod+\ and the rest yield to it off macOS (the page's check; on Windows this has not been run); the
desktop app's tab keys, Mod+P, Mod+Shift+P and F1 win there, as the tab keys do in a browser's tab strip.

Palette-only commands (Todo: Assign…, Todo: Move…, Todo: New…, Cron: Run Now…, Switch Gateway, Close Other
Tabs) have no key.

What the tab and pane commands do:

- **Close Tab** (Mod+W) closes the tab in front of the focused pane. A pinned tab does not close from it: the key moves to the next tab of the pane (the previous one when the pinned tab is last), and pressing it again there closes that tab, or moves on again if it is pinned too. A pinned tab alone in its pane stays.
- **Close All Tabs** closes every unpinned tab in every pane; in a wide window it lands in the empty workspace, as closing the last tab by hand does. **Reopen Closed Tab** then brings back the tab that was in front.
- **Close Other Tabs** closes every unpinned tab except the one in front, in every pane (not only the focused pane, as VS Code's Close Other Editors does): it is Close All with the tab in front kept. Pinned tabs always stay, and a pane left with none closes.
- **Split Right** splits the focused pane. With two tabs or more it does what the layout menu's Split right does (the shown tab moves to the new pane); with one, the new pane gets a new chat's composer. It does nothing where the window has no room for another pane.
- **Focus Pane to the Left / Right** moves to the neighbouring pane as the panes are drawn, and does nothing at the edge. Split Right and the pane focus commands are not offered on a phone.
- **Switch Gateway** (desktop app) opens the gateway switcher at the top of the chat list, showing the list first if it is folded.

## The desktop menu

Single-key commands are also menu accelerators (Show All Commands, Quick Open and the tab keys everywhere; Toggle Sidebar, Split Right and
Settings on macOS only, because Ctrl+B and Ctrl+\ are the terminal's keys elsewhere and the menu would take them before the page can yield), because a native menu sees a key before the page does and on macOS the stock
Window menu would take Cmd+W. A menu toolkit has no chords, so Close All Tabs, Close Other Tabs and Keyboard
Shortcuts are menu items with no accelerator; the page owns the chords. A menu activation reaches the page
as a `hundredfold:menu-shortcut` event naming the command. While a chord is waiting, a menu event that
completes it counts as its second key and the menu's own action does not run (this is how Cmd+K Cmd+W works
on macOS, where Cmd+W never reaches the page as a key). That holds for 1.5 s after the prefix: a menu event
later than that (a mouse click on File > Close Tab after a stray Cmd+K) drops the chord and runs as itself.
A key has no such limit, as in VS Code: the chord waits until a key ends it. So on macOS, where Cmd+W arrives
only as a menu event, Cmd+K Cmd+W needs its second key within 1.5 s. The page ignores the same command arriving from the
other source within 150 ms, so a platform that delivers a key to both the menu and the page does not act twice.

## Verified in browsers

Run for real on Linux (X11, Xvfb), headed, with real key events sent through the X server (xdotool), not
synthetic events: **Chrome 155.0.8059.84** and **Firefox 162.0**. The desktop app was run on Linux (WebKitGTK) the
same way. macOS and Windows were not run.

| Key | Chrome 155 | Firefox 162 |
|---|---|---|
| F1 (commands) | reaches the page | reaches the page |
| Mod+K (quick open), and Mod+K Mod+S (shortcut card) | reaches the page; Firefox's own Ctrl+K (search bar) does not fire | reaches the page; the second key is taken, so no Save dialog opens |
| Mod+K Mod+← / → | both keys reach the page | both keys reach the page |
| Mod+B, Mod+Alt+S, Mod+, , Mod+\ | reach the page | reach the page |
| Mod+Shift+], Mod+Shift+[ | reach the page | reach the page |
| Mod+Alt+1 … Mod+Alt+9 (1 and 2 run) | reach the page | reach the page |
| the "Search or run a command" button | opens quick open | opens quick open |
| Mod+P | opens the browser's print preview (the page sees the key and ignores it) | the same |
| Mod+T, Mod+W | the browser opens / closes its tab; the page never sees the key | the same |
| Ctrl+Shift+P | not bound | opens a private window; the page never sees the P |

F1, Mod+K, Mod+K Mod+S, Mod+B, Mod+Alt+S, Mod+\ and Mod+, were also run with the focus in the composer, and work there. Mod+Shift+] and Mod+Shift+[ are matched on the
character a keyboard types with Shift held (`}` and `{`), since that is what the browser reports.

On the web, Close Tab (Mod+W) and the keys a browser keeps for itself (Mod+N opens a new window, Mod+T and
Mod+Shift+T its tabs, Ctrl+Tab, Mod+1–9) are therefore palette-only or unbound, and the palette, the `?` card and Settings list no key for them. On Windows the double delivery of a menu key and a page key has not been run.
