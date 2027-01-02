/**
 * A note as a download: a zip of one Markdown file and the pictures and files the note has now, for whoever may read it
 * (specs/025-notes-canvas, contracts/gateway.md). It is sent as it is made, and one file is open at a time.
 */
import { createReadStream, type ReadStream } from "node:fs"
import type { ServerResponse } from "node:http"
import { pipeline, Transform, type Readable } from "node:stream"
import { ZipFile } from "yazl"
import { clientGone, notFound } from "../../gateway/route-helpers.js"
import { logger } from "../../shared/logger.js"
import { noteFileNames, wholeNoteFiles, type StoredFile } from "./files.js"
import { linksExported } from "./link-titles.js"
import { exportOfNote } from "./live.js"
import { plainName } from "./markdown/export-names.js"
import { isDeleted, storedTitle } from "./note-rows.js"
import { access, holding, refused, whileDeleted, writer, type NoteAsk } from "./route-ask.js"

/** A picture is compressed already, so goes in as it is. An attached file may be anything, and is packed quickly. */
const packing = (path: string): { compressionLevel: number } => ({ compressionLevel: path.startsWith("pictures/") ? 0 : 1 })

interface Download {
  /** The name of the download and of its Markdown file, with no extension. */
  name: string
  markdown: string
  files: ReadonlyArray<{ file: string; path: string }>
}

/** Lets a piece through only while the asker may still read the note, so that access taken back stops what is being sent. */
const whileMay = (may: () => boolean): Transform => new Transform({
  transform(piece, _encoding, done) {
    if (may()) done(null, piece)
    else done(new Error("the asker may no longer read it"))
  },
})

function send(res: ServerResponse, { name, markdown, files }: Download, may: () => boolean): void {
  const zip = new ZipFile()
  let open: ReadStream | undefined
  const failed = (error: unknown): void => {
    logger.warn(`A note's export was not sent whole: ${error instanceof Error ? error.message : String(error)}`)
    open?.destroy()
    // Cut off rather than ended, so that what arrived is not taken for the whole.
    res.destroy()
  }
  zip.on("error", failed)
  // Kept as it is: words are small, and a reader that cannot unpack still finds them.
  zip.addBuffer(Buffer.from(markdown, "utf-8"), `${name}.md`, { compressionLevel: 0 })
  for (const { file, path } of files) {
    zip.addReadStreamLazy(path, packing(path), (done) => {
      open = createReadStream(file)
      open.on("error", failed)
      done(null, open)
    })
  }
  res.writeHead(200, {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${name.replace(/[^\w.\- ]/g, "_")}.zip"; filename*=UTF-8''${encodeURIComponent(`${name}.zip`)}`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  })
  pipeline(zip.outputStream as Readable, whileMay(may), res, (error) => {
    if (error) failed(error)
  })
  zip.end()
}

/** What the helper makes of the note, with the files it was given to make it from. */
async function madeOf(ask: NoteAsk, may: () => boolean) {
  const { db, home } = ask.gateway
  let given = wholeNoteFiles(db, home, ask.noteId)
  for (let tries = 1; ; tries++) {
    const work = exportOfNote(ask.noteId, given.map(({ source, name, type }) => ({ source, name, type })), noteFileNames(db, ask.noteId))
    const read = await holding(ask, (note) => note.read({ person: writer(ask) }, work, may))
    if ("refused" in read) return read
    // A file added while this waited its turn can be in what was read and not among those looked up before it.
    const had = new Set(given.map((file) => file.source))
    const now = wholeNoteFiles(db, home, ask.noteId)
    if (tries === 3 || now.every((file) => had.has(file.source))) return { result: read.result, given }
    given = now
  }
}

/** The Markdown's and the pictures' places in the zip. Nothing is named that the note does not hold now. */
export async function exportNote(ask: NoteAsk): Promise<void> {
  const { db } = ask.gateway
  if (isDeleted(db, ask.noteId)) return whileDeleted(ask.res)
  const may = (): boolean => access(ask) !== "none" && !isDeleted(db, ask.noteId)
  const read = await madeOf(ask, may)
  if ("refused" in read) return refused(ask.res, read.refused)
  // Asked again after the wait, and with nothing between this and the first byte.
  if (!may()) return notFound(ask.res)
  if (clientGone(ask.res)) return
  const at = new Map<string, StoredFile>(read.given.map((file) => [file.source, file]))
  send(ask.res, {
    name: plainName(String(storedTitle(db, ask.noteId) ?? ""), "Note", { spaces: true }),
    markdown: linksExported(db, ask.slots(), read.result.text),
    files: read.result.files.map(({ source, path }) => ({ file: at.get(source)!.path, path })),
  }, may)
}
