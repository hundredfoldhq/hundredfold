# Data model: Hero UI and one tab system

## Tab ids and canonical paths

A tab is a string id. Sessions keep the bare session id (a UUID, no colon). Every other kind owns a
prefix matching `^[a-z][a-z0-9-]*:`. An id with such a prefix that no kind owns is **unknown** and is
dropped on restore (plan D5).

| Kind | Id | Singleton | Canonical path |
|---|---|---|---|
| session (drawn as a chat, or as a console when the session is a terminal) | `<sessionId>` | per session | `/?session=<sessionId>` (`/chat/<id>` redirects there) |
| new-chat | `new:n=<serial>[&employee=<id>]` | no | `/` |
| file | `file:...` (as today) | per file | as today |
| view | `view:...` (legacy `image:...` parses as view) | per file | `/view?...` (as the viewer branch defines) |
| todo | `todo:<TodoId>` | per Todo | `/todos/<TodoId>` |
| todo-board | `todo-board:<TodoId>` | per Todo | none (opened from its Todo, as today) |
| todos | `todos:` | yes | `/todos`, or `/todos/b/<board>` with the board as tab state |
| subagent | `subagent:...` (as today) | per sub-agent | none (as today) |
| app: Settings | `app:settings` | yes | `/settings[/<section>]`; `/settings/plugins` is section `plugins` |
| app: Org | `app:org` | yes | `/org` |
| app: Cron | `app:cron` | yes | `/cron[/<jobId>]` (job as tab state) |
| app: Limits | `app:limits` | yes | `/limits` |
| app: Notes | `app:notes` | yes | `/notes[/<path>]` (path as tab state; only when notes are enabled) |
| app: Auto-Dispatch | `app:auto-dispatch` | yes | `/auto-dispatch` |
| app: Hooks | `app:hooks` | yes | `/hooks` |
| app: Activity | `app:logs` | yes | `/logs` |
| app: Skills | `app:skills` | yes | `/skills[/<name>]` (skill as tab state) |
| app: plugin route | `app:contrib:<contributionId>` | yes per contribution | the contribution's path with its `:param` values from tab state |

A deep link to a session that is a terminal focuses it like any session; it does not change the
rail section (plan D10). Neither does opening a page: only the Chats and Consoles rail items do, and
a link or reload on a page address opens on the last sidebar used (Chats when none).

## Registry entry

```ts
interface TabContext {
  /** The session behind a bare session id, from the sessions query cache; undefined until loaded. */
  session(id: string): SessionSummary | undefined
}

interface TabKindDef<Ref, State = unknown> {
  kind: string
  prefixes: string[]                        // [] only for the session kind; view owns ['view:', 'image:'] (legacy)
  parse(tabId: string): Ref | null
  idOf(ref: Ref): string
  singleton: boolean
  matchPath(location: { pathname: string; search: string }): { ref: Ref; state?: State } | null
  toPath(ref: Ref, state: State | undefined, ctx: TabContext): string | null   // null: not deep-linkable
  title(ref: Ref, state: State | undefined, ctx: TabContext): string
  icon(ref: Ref, ctx: TabContext): IconName
  render: React.LazyExoticComponent<React.ComponentType<{ tabId: string; ref: Ref; state?: State; setState(s: State): void }>>
  minWidth?: number                          // default 360
  group?(ref: Ref, ctx: TabContext): string | null   // the Todo this tab belongs to (U5, plan D14)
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
    "app:contrib:inbox-demo.route": { "params": { "messageId": "m1" } }
  }
}
```

Rules:
- A tab id appears in at most one group across the tree (as v1).
- A group's pinned tabs come first; an app tab is ordered before every other unpinned tab in its group.
- Every tab anchors the layout: it empties only when its last tab closes (plan D6). Document
  tabs opened from a chat still belong to it and close with it; anchoring decides only when the
  layout empties.
- On restore, unknown ids are dropped, then empty groups are removed and the tree normalised (as v1).
- v1 payloads are upgraded by adding `tabState: {}`.
- An older build reading a v2 payload discards it. This is accepted: a downgrade loses the stored
  layout and nothing else.

`focusHistory` keeps its v1 meaning (eviction and fallback). Browser history entries carry the
focused tab id for Back/Forward (plan D7); they are not stored in the layout. The working-set
projection (`hundredfold-chat-working-set`) is written as today, chats only.

## Settings sections (`app:settings` tab state `section`)

From `routes/settings/page.tsx` (one page today, lines 254–1365), in this order:

| Section id | Today's block |
|---|---|
| `appearance` | Appearance (`:254`); `TransparencyPicker` removed (U2) |
| `branding` | Branding (`:334`) |
| `pairing` | `PairingSection` (`:467`) |
| `people` | `PeopleEntry` (`:469`) |
| `shortcuts` | `ShortcutsSection` (`:471`) |
| `gateway` | Gateway Configuration (`:503`) |
| `engines` | Engine Configuration (`:532`) and `EnginesSection` (`:749`) |
| `sessions` | Sessions (`:756`) |
| `connectors` | Connectors (`:819`) |
| `cron` | Cron (`:1269`) |
| `logging` | Logging (`:1308`) |
| `voice` | `VoiceSection`, `VoiceStyleSection`, `VoiceModeSection` (`:1339-1349`) |
| `plugins` | `PluginsEntry` (`:1364`) and today's `/settings/plugins` page |
| `reset` | `ResetSection` (`:1365`) |

The save status and config-conflict notice (`:222-229`) stay visible above whichever section is shown.

## Session inspector (read model, see `contracts/http.md`)

No storage change. Assembled per request from the session record, work-item links, uploads, the
agent's config and (D16) the send-later store.
