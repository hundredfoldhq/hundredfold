/**
 * The pictures and files a note's document names (specs/025-notes-canvas, T025). Pure, and free of the database, so that
 * whatever holds a document open can ask it.
 *
 * A block names its file by `prop:sourceId`, which the editor makes itself: the SHA-256 of the bytes, in the base64 that
 * is safe in an address, with its padding. The database and the folders go by the same hash in hex, as two names that
 * differ only in case are one file on some machines.
 */
import * as Y from "yjs"

/** Everything the note's blocks give as a source, once each. A picture that is on the internet is listed by its address. */
export function fileSources(doc: Y.Doc): string[] {
  const sources = new Set<string>()
  for (const block of doc.getMap<unknown>("blocks").values()) {
    const source = block instanceof Y.Map ? block.get("prop:sourceId") : undefined
    if (typeof source === "string" && source) sources.add(source)
  }
  return [...sources].sort()
}

/** The hash a source stands for, in hex. Undefined for anything that is not the editor's name for a file, to the letter. */
export function fileKey(source: string): string | undefined {
  if (!/^[A-Za-z0-9_-]{43}=$/.test(source)) return undefined
  const hash = Buffer.from(source, "base64url")
  return sourceOfHash(hash) === source ? hash.toString("hex") : undefined
}

/** The editor's name for a file with this hash. */
export const sourceOfHash = (hash: Buffer): string => `${hash.toString("base64url")}=`
