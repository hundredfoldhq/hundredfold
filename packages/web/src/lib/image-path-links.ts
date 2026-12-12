/**
 * Image files a line of text names by path, so a tool card can make each one open like a path in a message does:
 * as a tab of the app, read where the session runs. Only the shape of the text is judged here; whether the file
 * exists, and whether it may be read, is the gateway's call when the link is opened.
 */
const IMAGE_PATH = String.raw`(?:~\/|\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:png|jpe?g|gif|webp)`
// A path starts a token: not mid-word, and not the tail of a URL or of a longer path.
const IMAGE_PATH_RE = new RegExp(`(^|[^A-Za-z0-9_./~:-])(${IMAGE_PATH})(?!\\.?[A-Za-z0-9_/-])`, 'gi')

export type LineSegment = { text: string; imagePath?: false } | { text: string; imagePath: true }

/** `line` cut into plain text and the image paths inside it; one plain segment when it names none. */
export function splitImagePaths(line: string): LineSegment[] {
  const segments: LineSegment[] = []
  let last = 0
  for (const match of line.matchAll(IMAGE_PATH_RE)) {
    const start = (match.index ?? 0) + match[1].length
    if (start > last) segments.push({ text: line.slice(last, start) })
    segments.push({ text: match[2], imagePath: true })
    last = start + match[2].length
  }
  if (last < line.length) segments.push({ text: line.slice(last) })
  return segments.length ? segments : [{ text: line }]
}
