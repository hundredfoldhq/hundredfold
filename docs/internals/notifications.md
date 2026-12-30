# In-app messages

Contributor notes.

The web app has four ways to tell the person something. Pick by how long the thing stays true and how much of the screen it is about.

| Kind | Use it for | How |
|---|---|---|
| **Notice** | Something that has just happened, whose place on the page may already be gone: a Todo moved, a link copied, a write refused | `raiseNotice` (`lib/notices.ts`) |
| **Banner** | A state that lasts and affects a page or panel: a list that would not load, a file changed elsewhere, a boost that is on | `<Banner>` (`components/ui/banner.tsx`) |
| **Inline message** | What one field, form or button has to say about itself: a value it cannot take, a save that was refused | `<InlineMessage>` (`components/ui/inline-message.tsx`) |
| **System notification** | Something the person asked to be told about while they are not looking at the app | `platform/notices.ts`, `platform/phone-notices.ts` |

To choose between them:

1. Is the form, field or button that caused it still in front of the person? Use an inline message, and keep it until they try again.
2. Will it still be true in a minute? Use a banner, and take it away when it stops being true.
3. Otherwise raise a notice. Never put the only copy of something the person must act on in one: it leaves by itself.

A system notification that has no permission falls back to a notice.

## Notices

There is one stack, `components/ui/notices.tsx`, mounted for every signed-in page. Do not build another toast, and do not call
`window.alert` (the linter refuses it).

- **Title:** what happened, in one line. Put the reason or the next step in `description`.
- **Time on screen:** 6 seconds, or 8 with an action such as Undo. Set `dismissAfterMs` only for a notice too long to read in that time.
- **`key`:** names what the notice is about. A later one with the same key takes its place, so pressing Copy three times shows one
  notice. `dismissNotice(key)` takes back one that is no longer true, such as an Undo whose Todo has moved again.
- **Cap:** three from the dashboard and three from custom apps at once. The oldest goes first, a dashboard notice with an action is
  never pushed off, and an app can never push off one of the dashboard's.

A custom app's `host.notify` lands on the same stack.

## Levels

All three components take the same `level`. Words must carry the meaning without the colour.

| Level | Means | Announced as |
|---|---|---|
| `info` | Worth knowing, nothing to do | `status` |
| `success` | What the person asked for is done | `status` |
| `warning` | It works, but something needs a look | `status` |
| `error` | It failed, or it cannot go on | `alert` |

Pass `role` to a banner or an inline message only when the level says it wrongly. In the calendar, red means late, so a refused
write there is a `warning` with `role="alert"`.

## What is not a message

- A panel that is empty, loading or could not open its file. It stands in for the content.
- A dialog that asks a question (`lib/ask.ts`, never `window.confirm` or `window.prompt`).
- A control that shows its own result: a Copy button that turns into a tick, or the line in Settings that says
  `Saving…`, `Saved` or why the last change was refused, and stays until the next one.
