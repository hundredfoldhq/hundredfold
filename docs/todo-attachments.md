# Todo attachments

Files attached to a Todo, or to one of its comments. Bytes are stored once,
content-addressed, under `<instance>/attachments/`; each attachment is a row
with a filename, type, size and uploader.

## Versions

A Todo keeps **one current file per filename**. Attaching a file whose name is
already on the Todo makes the new file current and keeps the earlier one as an
*earlier version* (listed under `earlierVersions`, still downloadable by id).
Nothing is stored for this: it is derived on read from the filenames, the newest
upload winning. Files attached to a comment are never versioned; each comment's
files are their own record.

**Removing** the current file makes the previous version current again.
Removing a file whose content another row also holds keeps the stored bytes
until the last row is gone.

**Replacing** names the file to revise instead of relying on the name:

- the new file becomes the current one under the target's filename, and the
  target stays reachable as an earlier version;
- with a different `filename`, the whole version chain moves to the new name,
  so the earlier versions follow it. The new name must not already be a
  different file on the Todo (attach it normally to supersede that one);
- only a current, Todo-level file can be replaced. A file attached to a comment,
  or one that has already been replaced, is refused. Remove and re-attach a
  comment file instead.

A rename rewrites the filename on the earlier rows of the chain; their original
`attachment_added` audit events keep the old name, and only the new event
records `renamedFrom`.

A replace is checked in full before any byte is stored, and it never deletes
anything, so a refused replace leaves the attachment exactly as it was.

## Who may do what

| Action | Who |
|---|---|
| Attach to a Todo | any identified caller |
| Attach to a comment | the comment's author, or the operator |
| Remove an attachment | the uploader, or the operator |
| Replace an attachment | the uploader, or the operator |

Replace is held to the removal rule, not the attach rule, because it names one
specific file and can rename its chain. A plain same-name attach by anyone
still adds a new current version, as before; it never removes the earlier one.
Board members (the people with a limited account) can add a file to a Todo they
can comment on, but the gateway has no member route that removes or replaces one,
so the web UI hides Remove for them. That is unchanged.

The caps apply to a replacement like any upload: 25 MB per file, 200 MB per
Todo (earlier versions count, since they still hold bytes), and the file must not
be empty or identical to the one it replaces.

## HTTP API

| Route | Purpose |
|---|---|
| `POST /api/work-items/:id/attachments` | Attach. Multipart (`file`, optional `filename`, `commentId`, `replaces`), or JSON `{ path, filename?, commentId?, replaces? }` where the gateway reads `path` on its own disk. `201 { attachment }`; `attachment.supersedes` names the row this one replaced. |
| `GET /api/work-items/:id/attachments` | List the current files. `?includeSuperseded=1` lists every version, each marked `supersededBy`. |
| `GET /api/work-items/:id/attachments/:aid` | Stream or `?download=1`. `?thumb=1` returns an image thumbnail. |
| `DELETE /api/work-items/:id/attachments/:aid` | Remove. `200 { removed: true }`; `403` for anyone but the uploader or operator; `404` when unknown. |

`replaces` takes an attachment id (`wia_…`). Without a `filename` the target's
name is kept (the uploaded part's own filename is ignored). It cannot be
combined with `commentId`. Replace refusals:

| Status | `code` | When |
|---|---|---|
| 400 | | `replaces` is not an attachment id (`wia_…`), or is combined with `commentId` |
| 403 | | not the uploader or operator |
| 404 | | `replaces` is not an attachment on this Todo |
| 409 | `attachment_unchanged` | same name and identical bytes |
| 409 | `attachment_not_replaceable` | a comment file, or already replaced |
| 409 | `attachment_name_taken` | the new `filename` is another file on the Todo |
| 413 | `attachment_too_large` | over the per-file or per-Todo cap |

## MCP tools

- `attach_to_work_item { id, path, commentId?, filename?, replaces? }` reads
  `path` on the **host the session runs on** and uploads the bytes, so a session
  on a remote build host works. The path must be absolute (or `~/…`); the same
  vetting (file-read policy, no secrets, non-empty), department scope and
  25 MB cap apply. With `replaces: "wia_…"` it replaces that attachment as above.
  A missing, empty or oversized local file is refused before the gateway is
  called.
- `remove_work_item_attachment { id, attachmentId }` calls the DELETE route and
  returns its refusal verbatim for a caller who is not the uploader or operator.
- `list_work_item_attachments { id }` lists the current files with their
  `earlierVersions` nested, each with `localPath` and `downloadUrl`.

## Files tab

The Todo page's Files tab lists each file on its own full-width row with its
complete name, type icon, size and (for a comment's file) a link back to the
comment. Image files show a preview in a landscape box at about 1.6:1, in a
strip that scrolls sideways when there are many. Earlier versions sit under the
current file. Remove asks for confirmation and is reachable by tap as well as
hover.
