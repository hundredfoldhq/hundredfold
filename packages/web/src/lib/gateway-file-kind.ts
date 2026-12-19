import { EXT_TO_LANG, MARKDOWN_EXTS, getExt } from "@/lib/file-language"

/** How the viewer shows a file. Only `file` ever leaves the bytes unshown. */
export type GatewayFileKind = "image" | "video" | "audio" | "markdown" | "html" | "text" | "file"

/** The largest text the viewer reads and highlights; a bigger one is a file card with Save/Share. */
export const TEXT_LIMIT_BYTES = 1024 * 1024

/**
 * Past either of these a text is shown as plain text: syntax highlighting (and its line numbers) makes a node per
 * token, and a megabyte of source is hundreds of thousands of them, which stalls a phone's main thread until the
 * OS kills the app.
 */
export const HIGHLIGHT_LIMIT_BYTES = 100 * 1024
export const HIGHLIGHT_LIMIT_LINES = 3000

/** Whether `text` is small enough, in bytes and in lines, to be highlighted (or rendered as markdown). */
export function withinHighlightLimit(text: string): boolean {
  // A character is at least one byte, so a text with more characters than the byte cap is over it without encoding.
  if (text.length > HIGHLIGHT_LIMIT_BYTES) return false
  if (new TextEncoder().encode(text).length > HIGHLIGHT_LIMIT_BYTES) return false
  let lines = 1
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    if (++lines > HIGHLIGHT_LIMIT_LINES) return false
  }
  return true
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg", "apng"])
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"])
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "ogg", "oga", "flac", "aac", "opus"])
const HTML_EXTS = new Set(["html", "htm"])
const TEXT_EXTS = new Set(["txt", "log", "csv", "tsv", "env", "conf", "cfg", "properties", "ndjson", "jsonl", "diff", "patch", ...Object.keys(EXT_TO_LANG)])

function essence(mime: string | null | undefined): string {
  return (mime ?? "").split(";")[0].trim().toLowerCase()
}

function kindFromExtension(name: string): GatewayFileKind {
  const ext = getExt(name)
  if (IMAGE_EXTS.has(ext)) return "image"
  if (VIDEO_EXTS.has(ext)) return "video"
  if (AUDIO_EXTS.has(ext)) return "audio"
  if (MARKDOWN_EXTS.has(ext)) return "markdown"
  if (HTML_EXTS.has(ext)) return "html"
  return TEXT_EXTS.has(ext) ? "text" : "file"
}

const TEXT_APPLICATION = /^application\/(?:json|ld\+json|xml|yaml|x-yaml|toml|javascript|x-javascript|ecmascript|typescript|x-sh|x-ndjson|sql|graphql|x-httpd-php)$/
const TEXT_SUFFIX = /\+(?:json|xml|yaml)$/
const MEDIA_PREFIXES: ReadonlyArray<readonly [string, GatewayFileKind]> = [["image/", "image"], ["video/", "video"], ["audio/", "audio"]]
const GENERIC_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"])

function isTextType(type: string): boolean {
  return type.startsWith("text/") || TEXT_APPLICATION.test(type) || TEXT_SUFFIX.test(type)
}

/**
 * The kind of a file from the type the gateway served it with, falling back to the name's extension when the type
 * says nothing (absent, or the generic `application/octet-stream`). The type wins over the name: a `.txt` served as
 * `image/png` is a picture.
 */
export function gatewayFileKind(mime: string | null | undefined, name: string): GatewayFileKind {
  const type = essence(mime)
  if (GENERIC_TYPES.has(type)) return kindFromExtension(name)
  const media = MEDIA_PREFIXES.find(([prefix]) => type.startsWith(prefix))
  if (media) return media[1]
  if (type === "text/markdown" || type === "text/x-markdown") return "markdown"
  if (type === "text/html" || type === "application/xhtml+xml") return "html"
  if (!isTextType(type)) return "file"
  if (HTML_EXTS.has(getExt(name))) return "html"
  return MARKDOWN_EXTS.has(getExt(name)) ? "markdown" : "text"
}

/**
 * The `srcdoc` for the sandboxed preview of an HTML file: the file's own text under a policy of its own, which holds
 * wherever the viewer runs. The frame is also `sandbox=""` (see `HtmlPreview`), so the page has an opaque origin and
 * no script; this policy is the second lock and also keeps the page off the network: it may draw inline styles and
 * `data:` pictures and fonts, and nothing else (no fetch, no remote picture, no frame, form or base). It is the
 * first thing in the document, after a doctype when the file has one, so it covers all of the file.
 */
export const HTML_PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; script-src 'none'"
export function htmlPreviewDocument(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html)
  if (!doctype) return `<!doctype html>${meta}${html}`
  return `${doctype[0]}${meta}${html.slice(doctype[0].length)}`
}

/** The Prism language for a text file's name ("text" when it has none registered). */
export function gatewayFileLanguage(name: string): string {
  return EXT_TO_LANG[getExt(name)] ?? "text"
}
