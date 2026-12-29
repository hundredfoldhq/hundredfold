import { EXT_TO_LANG, MARKDOWN_EXTS, getExt } from "@/lib/file-language"

/** How the viewer shows a file. Only `file` ever leaves the bytes unshown. */
export type GatewayFileKind = "image" | "video" | "audio" | "pdf" | "markdown" | "html" | "text" | "file"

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
  // A bare name ("pdf") has no extension: only what follows a dot counts.
  if (ext === "pdf" && name.includes(".")) return "pdf"
  return TEXT_EXTS.has(ext) ? "text" : "file"
}

const TEXT_APPLICATION = /^application\/(?:json|ld\+json|xml|yaml|x-yaml|toml|javascript|x-javascript|ecmascript|typescript|x-sh|x-ndjson|sql|graphql|x-httpd-php)$/
const TEXT_SUFFIX = /\+(?:json|xml|yaml)$/
const MEDIA_PREFIXES: ReadonlyArray<readonly [string, GatewayFileKind]> = [["image/", "image"], ["video/", "video"], ["audio/", "audio"]]
/** The kinds that a whole type names, as against a prefix (`image/`) or the text types. */
const TYPE_KINDS: ReadonlyMap<string, GatewayFileKind> = new Map([
  ["application/pdf", "pdf"],
  ["application/x-pdf", "pdf"],
  ["text/markdown", "markdown"],
  ["text/x-markdown", "markdown"],
  ["text/html", "html"],
  ["application/xhtml+xml", "html"],
])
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
  const named = TYPE_KINDS.get(type)
  if (named) return named
  if (!isTextType(type)) return "file"
  if (HTML_EXTS.has(getExt(name))) return "html"
  return MARKDOWN_EXTS.has(getExt(name)) ? "markdown" : "text"
}

/** The Prism language for a text file's name ("text" when it has none registered). */
export function gatewayFileLanguage(name: string): string {
  return EXT_TO_LANG[getExt(name)] ?? "text"
}
