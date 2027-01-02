/**
 * A note as a download: a zip of one Markdown file and the pictures and files the note has now, for whoever may read it
 * (specs/025-notes-canvas, contracts/gateway.md). It is sent as it is made, and one file is open at a time.
 */
import { createReadStream, type ReadStream } from "node:fs"
import type { ServerResponse } from "node:http"
import { pipeline, type Readable } from "node:stream"
import { ZipFile } from "yazl"
import { clientGone, notFound } from "../../gateway/route-helpers.js"
import { logger } from "../../shared/logger.js"
import { wholeNoteFiles, type StoredFile } from "./files.js"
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

function send(res: ServerResponse, { name, markdown, files }: Download): void {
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
  pipeline(zip.outputStream as Readable, res, (error) => {
    if (error) failed(error)
  })
  zip.end()
}

/** The Markdown's and the pictures' places in the zip. Nothing is named that the note does not hold now. */
export async function exportNote(ask: NoteAsk): Promise<void> {
  const { db, home } = ask.gateway
  if (isDeleted(db, ask.noteId)) return whileDeleted(ask.res)
  const may = (): boolean => access(ask) !== "none" && !isDeleted(db, ask.noteId)
  const stored = wholeNoteFiles(db, home, ask.noteId)
  const work = exportOfNote(ask.noteId, stored.map(({ source, name, type }) => ({ source, name, type })))
  const read = await holding(ask, (note) => note.read({ person: writer(ask) }, work, may))
  if ("refused" in read) return refused(ask.res, read.refused)
  // Asked again after the wait, and with nothing between this and the first byte.
  if (!may()) return notFound(ask.res)
  if (clientGone(ask.res)) return
  const at = new Map<string, StoredFile>(stored.map((file) => [file.source, file]))
  send(ask.res, {
    name: plainName(String(storedTitle(db, ask.noteId) ?? ""), "Note", { spaces: true }),
    markdown: read.result.markdown,
    files: read.result.files.map(({ source, path }) => ({ file: at.get(source)!.path, path })),
  })
}
