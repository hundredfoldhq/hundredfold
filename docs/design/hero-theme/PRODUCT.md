# The shipped Hundredfold web UI: feature and layout inventory

The mock-ups restyle **this product**: same regions, same features, same words, apart from the departures in CONTRACT.md.
This inventory was read from `packages/web/src` on origin/main (802910ce5). For more detail, read the
source yourself, read-only: `git show origin/main:<path>`.
**The operator's changes** override the inventory where they conflict (see CONTRACT.md):
- Todo detail gets **tabs**.
- The theme is HeroUI as designed, not glass.

## 1. App shell

### Desktop
`components/page-layout.tsx`, `pill-nav.tsx`, `lib/nav.ts`

- **Left icon rail**, 56px, icons only.
  - Hovering or focusing an icon slides its label out as a pill.
  - The active item gets a soft grey fill, not the accent.
  - The top slot is the brand mark. On Chat it toggles Show/Hide chats.
- **Rail items, in order:** Chat, Todos (opens as a tab in Chat), Notes, Organization, Cron, Limits, Auto-Dispatch, Hooks, Activity, Skills, Settings.
- **Status bar** at the bottom right of every page except Chat: a Workspace switcher (Current / Online / Offline, Add workspace) and a theme cycle (Dark → Light → System).
- **⌘K palette.** It is a wide modal:
  - a large "Search …" input;
  - results on the left, grouped (Todos, Sessions, Notes, People, Cron, Skills, Pages, Recent), with match highlighting;
  - a preview pane on the right;
  - `>` switches to command mode: assign, move, run, new;
  - when a Todo is selected, a workbench lets you move, assign or comment on it.
- **Not present:** no notification bell and no user menu. Notifications arrive in the chat transcript.

### Mobile
- **Bottom tab bar**, icons only, at least 49px tall: Chat, Todos, Notes, More.
- **More** is an iOS-Settings-style grouped list of every other page, with coloured square icons and an Appearance segmented control.
- Large titles collapse into a sticky inline title.
- The primary action is a round FAB.

## 2. Chat
`routes/chat/*`, `components/chat/*`

Regions, left to right: rail (56px) | chat list | work area.

### Chat list
- **Size:** 280px by default, resizable from 160 to 480px; it folds below 120px.
- **Controls:**
  - segmented Focused / All / Tree;
  - New chat, Search (turns into an inline field), Select (a multi-select bar with Archive and Delete).
- **Sections:** Pinned, Today, Yesterday, Older (collapsible), Terminals, Team, then a "Scheduled" link row.
  - Team holds employee groups with counts, plus "Start a chat with…" rows.
- **Row:** emoji avatar, a one-line title, a status dot, and a department badge.
- **Status dots:**
  - blue, pulsing: running
  - orange: stalled
  - amber: usage limit
  - red: error
  - orange, pulsing: background work
  - grey: unread
  - none: read
- **Row menu:** Rename, Pin, Duplicate, Archive, Stop, Copy Session ID, Delete.

### Work area: panes and tabs
- **Splits:** a tree of row and column splits whose leaves are tab groups. Each pane is at least 340×340px.
- **Tab kinds:**

  | Kind | Icon | Content |
  |---|---|---|
  | chat | employee emoji | a chat |
  | new chat | pen | |
  | file | file | monospace title |
  | todo | list-todo | the full Todo page |
  | todos | list-checks | the board |
  | todo-board | layers | a sub-board |
  | subagent | bot | live read-only transcript |
  | image | image | |

- **Tab strip:**
  - a status dot per tab;
  - preview tabs are italic; double-click keeps one;
  - a pin/unpin icon on hover; pinned tabs come first and cannot be closed;
  - close × (middle-click also closes) and inline rename;
  - a right-click menu;
  - "Close all tabs" on the focused strip;
  - drag to reorder or to move a tab to another strip.
- **Pane title bar** (shown with two or more panes): a back chip, the tab strip, a ⋯ session menu, and a status dot that turns into × on hover.
- **Splitting:**
  - Drag a chat from the list, or a tab, onto the work area. **The drop overlay previews the exact rectangle the new pane will take.**
    - Dropping on an edge splits left, right, top or bottom.
    - Dropping in the middle adds it as a tab.
  - "Open beside" opens a picker pane.
  - Gutter splitters resize panes and work with the keyboard.
  - Shortcuts: ⌘W, ⌘⇧[ / ⌘⇧], ⌘1–9.

### Header (single pane)
- **Layout:** a floating header with a slim title (muted "#ID" prefix) on the left, and a pill on the right with New chat (N) and ⋯.
- **⋯ menu:** Search, Chat/CLI view, Open beside, Open in new tab, Pin, Duplicate, Child sessions, Archive, a Developer group, Delete.
- **Not in the header:** engine, model, context, cost and linked Todo. Model and context live in the composer.

### Thread
- **User messages:** bubbles that collapse with "Show more" past 240px. A failed send shows "Not delivered · Retry".
- **Assistant replies:** markdown. A completed turn shows Copy / Read aloud / Retry.
- **Folded work:** a finished turn folds everything before the answer (tool calls, interim prose, delegations) behind **"Worked for 7m · 6 tools · 3 teammates"**, with show/hide.
- **Tool calls:**
  - Collapsed, a tool call is a "Used <tool>" row with an icon.
  - Expanded, it is a card stacking command, file, result and diff, each with a copy button and "Show N more lines".
- **Thinking:** a quiet "Thought" disclosure, or a shimmering "Thinking…" while it streams.
- **Delegation cards:** employee plus state (Delegated / Working / Waiting / Replied / Couldn't finish). Clicking one opens **Thread Peek**: a 480px panel from the right with "Open full chat".
- **Other inline items:**
  - "Messaged session" rows, relays with hop badges, and callbacks grouped as "N reports";
  - fallback-hop cards ("Fell back from A to B: usage limit");
  - timestamp dividers, media and file chips, and "Jump to latest".

### Composer
- **Shape:** a borderless floating card, centred in the reading column.
- **Above it:** a Queued bar ("N queued · Send all now") and queued-message cards (edit, drop, move to front).
- **While a turn is running:** a compact "Queue / Send now" segment: the rounded left end of the send button (a chevron that opens a short list above it).
- **Placeholder:** "Type a message..." / "Queue another message..." / "Send now, interrupting the reply...".
- **Toolbar, left to right:**
  1. Attach (+)
  2. Model chip **"✦ Model · Effort ▾"**. Its dropdown has the engine header, a model list with search, effort pills, profile rows, a context footer, and Switch engine.
  3. **"Fallback: <model>"** chip
  4. **Context ring**. Its popover shows used/window, a bar, the model, auto-compact, and **Compact now**.
  5. Status line ("1 teammate working")
  6. Voice button
  7. One round button: send / stop / queue clock / interrupt.
- **Autocomplete:** slash commands (/new, /status, /compact, skills) and @mention popovers.
- **New-chat empty state:** an employee picker grouped by department.

### Mobile chat
- **Chat list:** full screen, two-line rows, swipe actions.
- **Thread:**
  - nav bar: ‹ back, centred title, compose, ⋯;
  - under it, a 44px horizontally scrolling **strip of open-chat tabs** (pinned first, the Todos tab, "updated" dot);
  - the composer at the bottom edge, with the tab bar hidden.

## 3. Todos

### Board
`/todos/b/:board`; it also renders as the "Todos" tab in Chat.

- **Header:**
  - the title **is** the board switcher: "Everything ▾", with lenses Attention (badge) and Everything, then departments with prefix and count;
  - open and blocked counts;
  - Quick capture, Share, and an accent "New Todo" button.
- **Filter bar:**
  - chips Person, Agent, Label and Sprint;
  - a "Filter" menu (Status / Department / Source / Date);
  - a compact search (`/`);
  - a "Show sub-Todos" switch;
  - active-filter chips.
- **Sprint strip:** name, dates, goal, open count, and Start or Complete.
- **Columns, in order:** To do | Blocked | In progress | In review, then a folded **Closed · N** rail.
  - Closed is a 44px vertical strip that expands into Done and Cancelled.
  - Column headers are sticky; only To do has "+".
- **Card, four fixed rows:**
  1. Mono ID, plus person and agent circles
  2. State glyph and title
  3. Priority bars, labels, and a roll-up chip (2/5) that opens a sub-Todo tray
  4. Cost and due date
  - Extras: a keep toggle, a red stop-reason lead (blocked), and a parent crumb.
- **Attention lens:** a list, max 680px, grouped Recovering automatically / Manager attention / Blocked, with quoted reasons.
- **Mobile:** a Filters button, a Board | List switch, column dots, and columns 84vw wide that snap.

### Todo detail
`/todos/:todoId`; also a `todo` tab inside chat panes.

- **Crumb bar:** board › ancestors › ID. On the right: copy ID, copy link, Keep, ⋯.
- **Main column:**
  - big editable title;
  - chip cluster: Status with live elapsed time, Priority, Agent, Person, Labels;
  - markdown body;
  - attachments;
  - Sub-tasks (nested, with status and assignee pickers);
  - **Activity**: one stream mixing comments (threaded, markdown, edit, reply), quiet one-line audit "whispers", and run attempts (Running → Completed / Blocked / Crashed / …) with a handoff block (Verified / Changed / Residual risk);
  - comment composer docked at the end.
- **Right rail** (260px, sticky):
  - Properties: Status, Priority, Agent, Person;
  - Dispatch, or "Held by X" with Open / Detach;
  - Auto-start switch;
  - **Session tree** (Working / Finished / Error, reviewer badge);
  - Labels;
  - Details: Department, Parent, Sprint, Start, Due, Created by, Spend $.

## 4. Other pages
All use a large-title scaffold.

- **Organization:** a node map of employees inside department group boxes. Clicking a node opens a 420–520px right detail panel (avatar, rank, department, engine/model, fallback, persona, Recent Sessions, Edit).
- **Cron list:**
  - a Jobs / Week segmented control, and All / Enabled / Disabled filters with counts;
  - **rounded inset groups per employee**;
  - each row: last-run glyph, schedule in words, cron expression in mono, next run, on/off toggle.
- **Cron detail:** Run now and a toggle in the header, an Overview group, and run history.
- **Limits:** "Engine usage windows and quotas". A grid of equal-height cards, one per engine or account, showing usage windows and a freshness badge.
- **Settings:**
  - a single 640px column of sections: Appearance (theme, accent swatches), Branding, Pairing, People, Keyboard Shortcuts, Gateway, Engine, Engine Fallbacks (drag-ordered chain), Sessions, Connectors, Voice, Plugins, Reset;
  - autosave with a save-status indicator.
- **Auto-Dispatch:** a board-walk card, a usage card with a chart, and the sessions started this week.
- **Hooks:** a hook list and a run log table.
- **Activity:** summary cards, Live Stream, and a log browser.
- **Notes:** Folders | list | editor.
- **Skills:** a list, then the rendered SKILL.md.
