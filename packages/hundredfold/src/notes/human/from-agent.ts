/**
 * An agents' note copied into a person's own notes (specs/025-notes-canvas, FR-013, FR-015, contracts/gateway.md): what
 * the copy would look like, and the copy. For a person at the app who may read agents' notes. The agents' note is only
 * read, and the copy is what was previewed or nothing.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import { badRequest, json, notFound } from "../../gateway/route-helpers.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import type { NoteSource } from "../store.js"
import { addsTooMuch, startsTooDeep } from "./agent-limits.js"
import { picturesIn, type Picture, type TakenPicture } from "./copy-pictures.js"
import { makeWhole } from "./copy-routes.js"
import { addNoteFile } from "./files.js"
import type { Composed, PictureAt } from "./helper-compose.js"
import { plainWords } from "./markdown/parse.js"
import { addNote } from "./note-rows.js"
import { offeredNote } from "./offered.js"
import { fields, refused, writer, type Ask } from "./route-ask.js"

/** What one copy may hold: as much as this many of an agent's saves. */
const COPY_SAVES = 3
/** The longest title a copy is given. A longer heading stays in the note as well, so none of it is lost. */
const TITLE_MAX = 240
const LARGE = "This note is too long to copy"
const DEEP = "Its blocks stand further under one another than a note's go, so it cannot be made a note"
const CHANGED = "The file has changed since you saw it"

const titleOf = (source: NoteSource): string =>
  Array.from(plainWords(source.note.title.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " "))).slice(0, TITLE_MAX).join("")

/** The note asked for, if this asker may copy it now. */
function offered({ gateway, slots }: Ask, fromNote: unknown): NoteSource | undefined {
  if (!gateway.agentNotes || slots().length === 0 || typeof fromNote !== "string") return undefined
  return offeredNote(gateway.home, gateway.agentNotes.alwaysInclude, fromNote)
}

const ownerAmong = (ask: Ask): string => (ask.slots().includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : writer(ask))

/** The folder of the same name, where the person has a note of their own in it, and the top otherwise. */
function folderFor(ask: Ask, folder: string): string {
  const has = folder !== "" && ask.gateway.db.prepare(
    "SELECT 1 FROM human_notes WHERE folder = ? AND deleted_at IS NULL AND owner IN (SELECT value FROM json_each(?))",
  ).get(folder, JSON.stringify(ask.slots()))
  return has ? folder : ""
}

const takenOf = (pictures: readonly Picture[]): Array<[string, TakenPicture]> =>
  pictures.flatMap(({ address, as }) => ("source" in as ? [[address, as] as [string, TakenPicture]] : []))

/** Stands for what was seen: the file's own revision, and which pictures were to be taken in. To be sent back as it is. */
const revisionFor = (source: NoteSource, pictures: readonly Picture[]): string => createHash("sha256")
  .update(JSON.stringify([source.note.revision, takenOf(pictures).map(([address, { source: held }]) => [address, held])]))
  .digest("hex")

/** Asked of the text's own lines, before anything is made of it or any file it names is looked for. */
function withinBounds(ask: Ask, { text }: NoteSource): boolean {
  if (addsTooMuch(text, "", COPY_SAVES)) json(ask.res, { error: LARGE }, 413)
  else if (startsTooDeep(text)) json(ask.res, { error: DEEP }, 413)
  else return true
  return false
}

/** What the copy would be, or undefined once the asker has been told why there is none. */
async function compose(ask: Ask, source: NoteSource, pictures: readonly Picture[]): Promise<Composed | undefined> {
  const request = {
    title: titleOf(source), markdown: source.text.replace(/^\uFEFF/, ""),
    pictures: pictures.map(({ address, as }): PictureAt => [address, "source" in as ? { source: as.source } : as]),
  }
  const composed = await ask.gateway.notes().compose({ person: writer(ask) }, request)
  if ("refused" in composed) return void refused(ask.res, composed.refused)
  if (!("refused" in composed.result)) return composed.result
  return void json(ask.res, { error: composed.result.refused === "deep" ? DEEP : LARGE }, 413)
}

export async function preview(ask: Ask): Promise<void> {
  const body = await fields(ask)
  if (!body) return
  const source = offered(ask, body.fromNote)
  if (!source) return notFound(ask.res)
  if (!withinBounds(ask, source)) return
  const pictures = await picturesIn(ask.gateway.db, source.text, ask.slots())
  const made = await compose(ask, source, pictures)
  if (!made) return
  // Asked again after the wait.
  if (!offered(ask, body.fromNote)) return notFound(ask.res)
  const { markdown, apps, differences, pictures: shown } = made
  json(ask.res, {
    title: titleOf(source), folder: folderFor(ask, source.note.folder), revision: revisionFor(source, pictures),
    markdown, apps, pictures: shown, differences,
  })
}

/** Gives the new note the pictures its document holds, each the bytes it was named for, one at a time. */
async function give(ask: Ask, noteId: string, made: Composed, pictures: readonly Picture[]): Promise<void> {
  const held = new Map(takenOf(pictures).map(([, picture]) => [picture.source, picture]))
  for (const source of made.files) {
    const picture = held.get(source)
    if (!picture) continue
    const bytes = await fs.promises.readFile(picture.path)
    if (!(await addNoteFile(ask.gateway.db, ask.gateway.home, noteId, { source, name: picture.name, bytes }))) {
      throw new Error("A stored picture changed while it was being copied")
    }
  }
}

/** What the request itself has to carry, or undefined once the asker has been told what is wrong with it. */
function seenRevision(ask: Ask, body: Record<string, unknown>): string | undefined {
  if (body.title !== undefined || body.folder !== undefined) return void badRequest(ask.res, "A copy takes its title and folder from the note it is made from")
  if (typeof body.revision !== "string") return void badRequest(ask.res, "Send the revision the preview gave")
  return body.revision
}

/** `POST /api/human-notes` with `fromNote`. */
export async function copyAgentNote(ask: Ask, body: Record<string, unknown>): Promise<void> {
  const source = offered(ask, body.fromNote)
  if (!source) return notFound(ask.res)
  const seen = seenRevision(ask, body)
  if (seen === undefined) return
  const changed = (): void => json(ask.res, { error: CHANGED, refused: "changed" }, 409)
  if (!withinBounds(ask, source)) return
  const pictures = await picturesIn(ask.gateway.db, source.text, ask.slots())
  if (seen !== revisionFor(source, pictures)) return changed()
  const made = await compose(ask, source, pictures)
  if (!made) return
  // Making it takes a while: who is asking, and what they may take in, are asked again as things now are.
  const now = offered(ask, body.fromNote)
  if (!now) return notFound(ask.res)
  if (seen !== revisionFor(now, await picturesIn(ask.gateway.db, now.text, ask.slots()))) return changed()
  if (ask.slots().length === 0) return notFound(ask.res)
  const { db } = ask.gateway
  return makeWhole(ask, {
    row: () => addNote(db, {
      owner: ownerAmong(ask), title: titleOf(source), folder: folderFor(ask, source.note.folder), madeFrom: source.note.path,
    }),
    files: (to) => give(ask, to, made, pictures),
    state: made.state,
    may: () => offered(ask, body.fromNote) !== undefined,
  })
}
