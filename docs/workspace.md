# The workspace

On a computer the main window holds chats, Todos, files, terminals and apps side by side. Each one opens in a tab, and you can
split the window into panes to see several at once. A phone shows [one screen at a time](#use-the-app-on-a-phone).

![Two chats open side by side in split panes](../assets/docs/workspace-split-panes.png)

## Open and keep tabs

Press a chat in the list to open it. Its tab has an *italic* title, which means it is a preview: the next chat you open replaces
it. That way you can look through the list without filling the window with tabs.

A preview becomes an ordinary tab when you double-click it or send a message in it.

- To close a tab, press its **×** or click it with the middle mouse button.
- To keep a tab for good, right-click it and choose **Pin tab**. Pinned tabs sit first and stay open when you close all tabs.
- To bring back a tab you closed, open the [command palette](search.md#run-a-command) and run **Reopen Closed Tab**.

Tabs that belong to the same Todo are grouped together and tinted.

## Split the window

There are three ways:

- **Drag.** Drag a chat from the list, or a tab, to the edge of a pane. Drop it in the middle of a pane to add it there as a tab.
- **The layout menu.** Press **Layout** at the top right of a pane and choose **Split right**, **Split down** or **2 × 2**. The
  pane needs at least two tabs to split, and four for **2 × 2**.
- **The keyboard.** Press Ctrl+\ (⌘\ on a Mac). If the pane has one tab, the new pane opens on a new chat.

**Open beside**, in the menu of a pane, also puts another chat next to the one you are reading.

Drag the line between two panes to resize them. A choice in the layout menu that would leave a pane too small to read is greyed
out, with the reason.

Your layout is remembered in this browser, so each device has its own.

## Use the app on a phone

A phone has no tabs. Opening a chat, a Todo, a file or a page puts its screen over the one you were on. To go back, do any of
these:

- Press the arrow at the top left.
- Swipe from the left edge of the screen. Let go early to stay where you are.
- On Android, use the system's Back.

The screen you go back to is as you left it: scrolled to the same place, with anything you were typing still there.

The bar at the bottom is on the first screen only. Pressing one of its icons swaps that screen, and **More** lists everything
else. Inside a [custom app](apps.md), back steps through the app's own pages before it leaves the app.

A link or a notification opens its screen. If the app was closed, the screens you would have come through are put under it, so
back still leads somewhere: a chat is over the chat list, and a Todo over the board.

A narrow window on a computer, and a tablet held upright, work the same way. Your tabs and split layout come back when you make
the window wide again.

## Rearrange the navigation

Open **Settings > Navigation**. There are three lists:

- **Sidebar:** the column of icons on a computer.
- **Phone bottom bar:** the first four items are on the bar. The fifth place is always **More**.
- **More screen:** everything that isn't on the bottom bar.

Drag a row by its handle, or use its up and down arrows. **Use the default order** puts a list back.

The order applies on every device. It is saved under `navigation` in `config.yaml`:

```yaml
navigation:
  sidebar: [chat, todos, calendar]
  bottomBar: [chat, todos, calendar, notes]
```

Items you leave out follow in their usual order.

## Related

- [Chats](chats.md)
- [Search and the command palette](search.md)
- [Keyboard shortcuts](keyboard-shortcuts.md)
- [Terminals](terminals.md)
- [Custom apps](apps.md)
