# Contract: board links and tabs

| Scope | Link | Today |
|---|---|---|
| Everything | `/todos/b/everything` | same |
| Attention | `/todos/b/attention` | same |
| One department | `/todos/b/platform` | same |
| Several departments | `/todos/b/growth~platform` | falls back to Everything |
| One project | `/todos/b/platform.website` | falls back to Everything |
| Several projects | `/todos/b/growth.launch~platform.website` | falls back to Everything |
| No project | `/todos/b/platform.-` | falls back to Everything |

- `.` and `~` are never percent-encoded in a path and neither is allowed in the slugs a link accepts
  (`packages/web/src/routes/todos/board/board-route.ts:28`).
- Parts are sorted and repeats dropped. Opening a link in another order rewrites it once, without a
  new history entry.
- A link that mixes departments and projects, or has more than 20 parts, shows "This link is not a
  board" with a way to Everything. So does one where nothing resolves. It never shows Everything in
  their place, because that would look like the wrong Todos.
- Anything else unreadable falls back to Everything, as today.
- The query string holds the filters, unchanged.

**Tabs.** A board in a tab of its own has the tab id `board:<key>`, where the key is the link's last
segment. One tab per key. It keeps its filters in the tab's own state, as a sub-Todo board's tab does
(`packages/web/src/routes/todos/board/sub-board-tab-state.ts`). Changing scope inside such a tab
replaces the tab, or brings the other tab forward when that scope is already open. An older build does
not know the prefix and drops the tab when it restores a layout, which is what it does with any
unknown tab (`packages/web/src/routes/chat/layout/tab-kind.ts`).
