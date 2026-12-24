/**
 * An app's `icon.svg` as a picture (research R14). The file's markup never enters the document: it is handed to the
 * browser as an image, and a browser runs nothing in an SVG used as an image and loads nothing external from it.
 */

/** The most bytes an icon may be; the gateway enforces the same cap. */
export const ICON_MAX_BYTES = 16 * 1024

export interface IconImage {
  /** The whole file as a data URL. */
  url: string
  /** Drawn as one shape in the theme's colour, rather than in its own colours. */
  themed: boolean
}

/** A colour property given a value, as an attribute or a style declaration. `stop-color` and its like end in `color`. */
const COLOUR = /(?:fill|stroke|color)\s*(?:=\s*["']|:)([^"';}<]*)/gi
const NO_COLOUR = /^(?:|none|transparent|inherit|initial|unset)(?:\s*!important)?$/i

/** A file that uses `currentColor`, or names no colour at all, follows the theme. */
export function followsTheme(source: string): boolean {
  if (/currentColor/i.test(source)) return true
  return [...source.matchAll(COLOUR)].every((match) => NO_COLOUR.test(match[1]!.trim()))
}

/** A root sized to nothing, which not every engine reports as such (WebKit gives it a default size). */
const ZERO_SIZE = /\s(?:width|height)\s*=\s*["']\s*[0.]+(?:px|em|ex|pt|pc|mm|cm|in|%)?\s*["']/

function sizedToNothing(source: string): boolean {
  return ZERO_SIZE.test(/<svg\b[^>]*>/.exec(source)?.[0] ?? '')
}

/** Whether the browser can draw it: a file that is not well-formed SVG is an error here, and one with no size is blank. */
function decodes(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image.naturalWidth > 0 && image.naturalHeight > 0)
    image.onerror = () => resolve(false)
    image.src = url
  })
}

/** The picture for `source`, or null when it is oversize or the browser cannot draw it. */
export async function iconImage(source: string): Promise<IconImage | null> {
  if (new TextEncoder().encode(source).length > ICON_MAX_BYTES || sizedToNothing(source)) return null
  const url = `data:image/svg+xml,${encodeURIComponent(source)}`
  return (await decodes(url)) ? { url, themed: followsTheme(source) } : null
}
