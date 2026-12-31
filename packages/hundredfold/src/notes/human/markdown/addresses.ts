/** Which addresses written by an agent may become something the editor follows or loads. */

/** The schemes the editor itself allows in a link. */
const LINK_SCHEMES = new Set(["http:", "https:", "ftp:", "sftp:", "mailto:", "tel:"])
const NOTE_FILE = /^people\/([A-Za-z0-9_-]+)\.md$/
const NOTE_PAGE = /^\/notes\/people\/[A-Za-z0-9_-]+$/

const schemeOf = (address: string): string | null => {
  try {
    return new URL(address).protocol
  } catch {
    return null
  }
}

/**
 * The address a link is stored with, or null when it must stay words. A note's address becomes the app's address
 * for that note.
 */
export function linkAddress(address: string): string | null {
  const note = NOTE_FILE.exec(address)
  if (note) return `/notes/people/${note[1]}`
  if (NOTE_PAGE.test(address)) return address
  const scheme = schemeOf(address)
  return scheme !== null && LINK_SCHEMES.has(scheme) ? address : null
}

/** A picture that is on the internet. It loads when clicked, never by itself. */
export function isRemotePicture(address: string): boolean {
  const scheme = schemeOf(address)
  return scheme === "http:" || scheme === "https:"
}
