/**
 * The MIME types the app has seen for gateway files, by address. A tab holds only a file's address and name, so a
 * name with no extension ("Screenshot", "PDF 3f2a") says nothing of its type; the surface that opened the file knew
 * it (`gatewayFileRef`'s `type`), and the tab's glyph asks here. In memory only: after a reload a tab is drawn from
 * its name alone.
 */
const HINTS = new Map<string, string>()
const HINT_LIMIT = 500
const MIME_SHAPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9*][a-z0-9!#$&^_.+*-]{0,127}$/i

/** Note the type of the file at `url` (a root-relative gateway address). Anything that is not a MIME type is ignored. */
export function rememberFileType(url: string, mime: string | null | undefined): void {
  const type = (mime ?? "").split(";")[0].trim().toLowerCase()
  if (!MIME_SHAPE.test(type)) return
  HINTS.delete(url)
  HINTS.set(url, type)
  if (HINTS.size > HINT_LIMIT) HINTS.delete(HINTS.keys().next().value as string)
}

/** The type last noted for the file at `url`, if any. */
export function fileTypeHint(url: string | null | undefined): string | undefined {
  return url ? HINTS.get(url) : undefined
}
