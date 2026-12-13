# Data model: Hero UI and one tab system

## Tab ids

A tab is a string id. Chats keep the bare session id; every other kind has a prefix no session id
carries.

| Kind | Id | Singleton | Canonical path |
|---|---|---|---|
| chat | `<sessionId>` | per session | `/chat/<sessionId>` |
| console | `<sessionId>` of a terminal session (kind decided by the session's engine) | per session | `/consoles/<sessionId>` (new; `/chat/<id>` of a terminal also resolves here) |
| new-chat | `new:n=<serial>[&employee=<id>]` | no | `/` |
| file | `file:...` (as today) | per file | `/file?...` |
| image | `image:...` (as today) | per image | as today |
| todo | `todo:<TodoId>` | per Todo | `/todos/<TodoId>` |
| todo-board | `todo-board:<TodoId>` | per Todo | `/todos/<TodoId>/board` (new) |
| todos | `todos:` | yes | `/todos` or `/todos/b/<board>` (board is tab state) |
| subagent | `subagent:...` (as today) | per sub-agent | none (not deep-linkable today; unchanged) |
| app | `app:settings`, `app:org`, `app:cron`, `app:limits`, `app:notes`, `app:auto-dispatch`, `app:hooks`, `app:logs`, `app:skills`, `app:plugin:<pluginId>` | yes | `/settings[/<section>]`, `/org`, `/cron[/<id>]`, `/limits`, `/notes[/<path>]`, `/auto-dispatch`, `/hooks`, `/logs`, `/skills[/<name>]`, the plugin's route |

`/settings/plugins` resolves to `app:settings` with section `plugins`.

## Registry entry

```ts
interface TabKindDef<Ref, State = unknown> {
  kind: string
  owns(tabId: string): boolean            // prefix test
  parse(tabId: string): Ref | null
  idOf(ref: Ref): string
  singleton: boolean
  matchPath(pathname: string, search: string): { ref: Ref; state?: State } | null
  toPath(ref: Ref, state: State | undefined): string | null   // null: not deep-linkable
  title(ref: Ref, state?: State): string
  icon(ref: Ref): IconName
  render: React.LazyExoticComponent<React.ComponentType<{ tabId: string; ref: Ref; state?: State; setState(s: State): void }>>
  minWidth?: number                        // default 360
  group?(ref: Ref): string | null          // the Todo id this tab belongs to (U5, plan D14)
}
```

## Layout v2 (localStorage `hundredfold-chat-split-layout`)

```jsonc
{
  "version": 2,
  // unchanged from v1 (routes/chat/layout/split-layout.ts SplitLayout):
  "root": { /* groups { type, id, tabs[], activeTab, previewTab? }, splits { type, id, direction, children[], sizes[] } */ },
  "auto": false,
  "focusedGroupId": "g3",
  "focusHistory": ["..."],              // every tab, least to most recently focused (already persisted in v1)
  "pinned": ["..."],
  // new in v2; keyed by tab id, dropped with its tab:
  "tabState": {
    "app:settings": { "section": "engines" },
    "app:cron": { "jobId": "abc" },
    "todos:": { "board": "plt" },
    "<sessionId>": { "inspector": true }
  }
}
```

Rules: a tab id appears in at most one group across the tree (as v1); an app tab is ordered before
every non-app tab in its group; on restore, an id no registered kind owns is dropped, then a group
left empty is removed and the tree normalised (as v1's `normalizeLayout`). v1 payloads are upgraded
by adding `tabState: {}`. A v2 payload read by an older build is discarded by that build (accepted:
a downgrade loses the stored layout, nothing else).

`focusHistory` keeps its v1 meaning (eviction and fallback). Browser history entries carry the
focused tab id for Back/Forward (plan D7); they are not stored in the layout.

## Session context (read model, see `contracts/http.md`)

No storage change. Assembled per request from the session record, work-item links, child sessions,
uploads, the employee's config and (A4) the send-later store.
