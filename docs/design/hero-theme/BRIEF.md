# Hero · Advanced (`hero-plus`)

The operator picked Hero and wants it in two versions: safe and advanced. This is **Advanced**: the same HeroUI theme and the same product layout, but more ambitious and feature-rich. The operator likes Orca's features: take ideas from it, do not copy it. Everything Safe shows, you show too, more fully.

**The test for every decision:** does it make the operator faster at running a company of agents, and does it still read as clean HeroUI rather than a busy dashboard? More capability, not more noise.

Direction for the v4 asks (you own the details):
- **Context outside the composer:** a collapsible **context inspector** on the right of the chat pane, Orca-style. Sections: Todos (main and mentioned, with status), Model (engine, model, effort, fallback, profile, Switch), Context window (62% with a breakdown bar by source and Compact now), Workspace (branch, ahead and dirty counts, changed files with +/− counts), Teammates, Attachments, Skills and tools, Spend, Scheduled sends. The composer is then minimal.
- **Todo links:** in the chat header and at the top of the inspector, with the main Todo primary.
- **Tabs:** the showpiece. Consider status glyphs with a running indicator, an unread badge, tab groups or colour-coded groups per pane, a hover preview card, an overflow "N more" quick switcher (⌃Tab), and a layout/snap menu (split right, split down, 2×2). Show at least the hover card or the switcher open in one screen.
- **Todo Activity filter:** filter tabs with counts, plus richer entries (inline diffs of field changes, run cards with handoff).
- **Consoles:** the sidebar plus split terminals in the work area (k1 beside k2), the employee console read-only with "Take over".
- **Calendar:** the scheduler as a visible collaborator: a proposal banner ("Scheduler proposes 3 changes", Review / Accept), per-day capacity (planned vs free), at-risk warnings on the blocks themselves, drag affordances.
- **Send later / dispatch later / attachment tab:** as CONTRACT v4, and richer where it helps (e.g. scheduled sends listed in the inspector, the image tab with zoom and a filmstrip of the Todo's attachments).

## v4.1: one tab system (operator decision, after picking this version)

Hero · Advanced is the chosen direction. Two requirements now apply to it, both in this contract and
in the implementation it hands off:

1. **Everything opens as a tab in one tab system.** Chats, consoles, Todos, the board, the calendar,
   files and images, and Settings (also Org, Cron and Limits) are tabs in the same pane and tab
   system. No screen opens as a dialog or a separate page. Settings uses that tabbed layout: it is a
   tab, with its own section navigation inside the tab.
2. **Switching section never swaps the open tabs.** The rail and the section sidebar (chat list,
   consoles list, and so on) change what you can *open*. The open tab set (panes, their tabs and
   splits) stays exactly the same when you move from Chats to Consoles to Calendar to Settings;
   only the active tab changes, and only when you open something.

3. **Todo detail: one tab row.** No second row of tabs under Activity. The single top-level row is
   **Overview · Comments · Activity · Sub-tasks · Sessions · Files** (`todoTabsV41`). Comments is its
   own tab. Activity is the history feed (field changes) with runs as plain lines in it
   (`runLines`: "Kavya worked on this · Completed", never "Run 2"); no All / History / Runs /
   Sessions filter bar. This replaces v4 ask 3 (the Jira-style filter) everywhere: todo, the Todo
   tab in the chat pane, m-todo.

4. **Todo detail: no repeats in the right rail.** Nothing that has its own tab appears again in the
   right-hand rail: no session tree (Sessions tab), no attachment list (Files tab), no sub-task list
   (Sub-tasks tab), no recent comments or activity. The rail keeps properties only (status, people,
   priority, labels, dates, Schedule, Dispatch, Auto-start, Spend).

In the mock-ups, every desktop screen therefore shows **the same open tab set** in its panes (one
shared definition), with that screen's own tab active. For example, the console screen activates the
"export tests" console tab in the same strip that holds the chats, and the settings screen activates
the Settings tab beside them.
