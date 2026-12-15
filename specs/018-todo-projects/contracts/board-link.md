# Contract: board links and tabs

| Scope | Link | Today |
|---|---|---|
| Everything | `/todos/b/everything` | same |
| Attention | `/todos/b/attention` | same |
| One department | `/todos/b/platform` | same |
| Several departments | `/todos/b/growth~platform` | falls back to Everything |
| One project | `/todos/b/platform:website` | falls back to Everything |
| Several projects | `/todos/b/growth:launch~platform:website` | falls back to Everything |
| No project | `/todos/b/platform:-` | falls back to Everything |

- `:` and `~` may stand in a path unencoded. A department slug may hold neither, so the text alone says
  what each part is: with a colon it is a project (or no project), without one a department. The one
  kind of department that breaks this, an old one with a colon or `~` in its name, has no tick box
  and is reached through Everything, as today.
- A part accepts what a department slug may hold: letters, digits, `.`, `_` and `-`. Today's link pattern
  (`packages/web/src/routes/todos/board/board-route.ts:28`) is narrower and sends such a department to
  Everything, so this also mends those links. An exact match is tried before the lower-cased one.
- Parts are sorted and repeats dropped. Opening a link in another order rewrites it once, without a
  new history entry.
- Any link that holds `:` or `~` and cannot be read shows "This link is not a board" with a way to
  Everything: a mix of departments and projects, more than 20 parts, or a malformed part. One where
  nothing resolves says that the board is not available. Neither ever shows Everything, because that
  would look like the wrong Todos.
- An empty link, `home`, `my`, and any other text without `:` or `~` behave as today.
- The query string holds the filters, unchanged.

**Tabs.** A board in a tab of its own has the tab id `board:<key>`, where the key is the link's last
segment. One tab per key. It keeps its filters in the tab's own state, as a sub-Todo board's tab does
(`packages/web/src/routes/todos/board/sub-board-tab-state.ts`). Changing scope inside such a tab
replaces the tab, or brings the other tab forward when that scope is already open. An older build does
not know the prefix and drops the tab when it restores a layout, which is what it does with any
unknown tab (`packages/web/src/routes/chat/layout/tab-kind.ts`).
