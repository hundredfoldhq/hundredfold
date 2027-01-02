/**
 * The pictures of an agents' note that its copy takes in: those the gateway serves as stored files, which the company's
 * agents and whoever copies could each open as they are. The copy is open to agents as the note's new owner's notes are,
 * so a file only one person may open must not become part of it. No other address is opened, and nothing is fetched.
 *
 * Whatever is open to a reader acting for nobody is open to every person. The one copying is asked as well, so that a
 * change to that rule opens nothing here.
 */
import type { Database } from "better-sqlite3"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { FileAccess } from "../../calendar/privacy/file-access.js"
import { Visibility, type Reader } from "../../calendar/privacy/readable.js"
import { getFile } from "../../sessions/file-registry.js"
import { FILES_DIR, UPLOADS_DIR } from "../../shared/paths.js"
import { isPicture, kindOf, NOTE_FILE_MAX_BYTES } from "./files.js"
import { sourceOfHash } from "./file-sources.js"
import type { Difference } from "./markdown/differences.js"

/** What one copy takes in. Past either, a picture stays a link and is said. */
export const COPY_PICTURES_MAX = { files: 200, bytes: 500 * 1024 * 1024 }

/** A stored file's address, as a note's Markdown writes it. */
const ADDRESS = /\/api\/files\/([A-Za-z0-9_-]{1,128})(?:\?(?:inline|download)=1)?/g

export interface TakenPicture {
  source: string
  name: string
  path: string
}

export interface Picture {
  address: string
  as: TakenPicture | { why: Difference }
}

const inside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target)
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}

/** Where a path really leads, if that is a file in one of the gateway's stores. */
function storedAt(candidate: string): string | undefined {
  try {
    const real = fs.realpathSync(candidate)
    return [FILES_DIR, UPLOADS_DIR].some((root) => fs.existsSync(root) && inside(fs.realpathSync(root), real)) ? real : undefined
  } catch {
    return undefined
  }
}

/** A picture's bytes under the name the editor gives them, or why there are none. */
async function taken(file: string, name: string, room: { bytes: number }): Promise<Picture["as"]> {
  const not = { why: "pictureNotTaken" as const }
  const stat = await fs.promises.stat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.size > NOTE_FILE_MAX_BYTES || stat.size > room.bytes) return not
  const bytes = await fs.promises.readFile(file).catch(() => undefined)
  if (!bytes || !isPicture(kindOf(bytes))) return not
  room.bytes -= bytes.length
  return { source: sourceOfHash(createHash("sha256").update(bytes).digest()), name, path: file }
}

/**
 * What each stored file named in the text becomes, as things stand now. `slots`: the person copying.
 */
export async function picturesIn(db: Database, text: string, slots: readonly string[]): Promise<Picture[]> {
  const readers: Reader[] = [{ kind: "nobody" }, { kind: "person", slots }]
  const access = readers.map((reader) => new FileAccess(new Visibility(db, () => reader)))
  const room = { bytes: COPY_PICTURES_MAX.bytes }
  const found: Picture[] = []
  const seen = new Set<string>()
  for (const [address, id] of text.matchAll(ADDRESS)) {
    if (seen.has(address)) continue
    seen.add(address)
    // Past what one copy takes in, nothing more is looked up.
    if (seen.size > COPY_PICTURES_MAX.files) {
      found.push({ address, as: { why: "pictureNotTaken" } })
      continue
    }
    const meta = getFile(id!)
    const where = meta && [path.join(FILES_DIR, meta.id, meta.filename), meta.path]
      .flatMap((one) => (one ? storedAt(one) ?? [] : []))[0]
    let as: Picture["as"] = { why: "pictureNotTaken" }
    if (meta && !access.every((one) => one.canRead(meta))) as = { why: "picturePrivate" }
    else if (meta && where) as = await taken(where, meta.filename, room)
    found.push({ address, as })
  }
  return found
}
