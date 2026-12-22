import { authFetch } from "@/lib/auth"
import { cleanFileName, type GatewayFileRef } from "@/lib/gateway-file"
import { gatewayFileKind, TEXT_LIMIT_BYTES, type GatewayFileKind } from "@/lib/gateway-file-kind"
import { canSaveFiles, shellSavesFiles } from "@/lib/save-gateway-file"
import { NATIVE_MAX_RESPONSE_BYTES, nativeBridge } from "@/platform/native-bridge"

/** A file's bytes past this are not held in memory for a Save: the save fetches them when asked. */
const HOLD_LIMIT_BYTES = 50 * 1024 * 1024

export type GatewayFileProbe =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; kind: GatewayFileKind; mime: string; size: number | null; text?: string; bytes?: Blob; name?: string; ranges?: RangeSupport }

type Ready = Extract<GatewayFileProbe, { status: "ready" }>

/**
 * Whether the server reads a file by byte range, from `Accept-Ranges`: true for `bytes`, false for `none`, null when
 * it said nothing. Only a PDF's probe carries it: the renderer reads a PDF by range, and picks its fallback from this
 * and the size.
 */
export type RangeSupport = boolean | null

const failure = (message: string): GatewayFileProbe => ({ status: "error", message })

function declaredSize(res: Response): number | null {
  const header = res.headers.get("content-length")
  if (header === null) return null
  const size = Number(header)
  return Number.isFinite(size) ? size : null
}

/** The file name a `Content-Disposition` header carries (`filename*` first, then `filename`), cleaned; null when it names none. */
export function dispositionName(header: string | null): string | null {
  if (!header) return null
  const extended = /filename\*\s*=\s*utf-8''([^;]+)/i.exec(header)
  if (extended) {
    try { return cleanFileName(decodeURIComponent(extended[1].trim())) } catch { /* fall through to the plain form */ }
  }
  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header)
  const bare = quoted ? null : /filename\s*=\s*([^;]+)/i.exec(header)
  return cleanFileName(quoted ? quoted[1].replace(/\\(.)/g, "$1") : bare?.[1])
}

function declaredRanges(headers: Headers): RangeSupport {
  const unit = headers.get("accept-ranges")?.trim().toLowerCase()
  if (!unit) return null
  return unit === "none" ? false : unit.includes("bytes") ? true : null
}

function isTextKind(kind: GatewayFileKind): boolean {
  return kind === "text" || kind === "markdown" || kind === "html"
}

function kindFor(mime: string, name: string, size: number | null): GatewayFileKind {
  const kind = gatewayFileKind(mime, name)
  return isTextKind(kind) && size !== null && size > TEXT_LIMIT_BYTES ? "file" : kind
}

/** Past this a file's bytes are not read here: the browser's hold limit, and in the shell also what its bridge can return. */
export function holdLimit(): number {
  return nativeBridge() ? Math.min(HOLD_LIMIT_BYTES, NATIVE_MAX_RESPONSE_BYTES) : HOLD_LIMIT_BYTES
}

function isMedia(kind: GatewayFileKind): boolean {
  return kind === "image" || kind === "video" || kind === "audio"
}

/**
 * Whether a file card's bytes are worth reading: only to hold them for a Save, so not where nothing can save them, nor
 * in the desktop shell, whose Save fetches the file itself and streams it to disk (so a file of any size can be saved).
 */
function holds(size: number | null): boolean {
  return size !== null && size <= holdLimit() && canSaveFiles() && !shellSavesFiles()
}

function settledByHeaders(kind: GatewayFileKind, size: number | null): boolean {
  if (isMedia(kind) || kind === "pdf") return true
  return kind === "file" && (size === null ? !canSaveFiles() : !holds(size))
}

/** What the headers alone settle: media is left to its own element, a file is not held when it is too big or nothing can save it. Null: read the body. */
function kindFromHeaders(res: Response, name: string, mime: string, size: number | null): Ready | null {
  const kind = kindFor(mime, name, size)
  if (!settledByHeaders(kind, size)) return null
  void res.body?.cancel().catch(() => {})
  return { status: "ready", kind, mime, size, ...(kind === "pdf" ? { ranges: declaredRanges(res.headers) } : {}) }
}

/**
 * What a HEAD told. `gone`: the file does not exist. null: it told nothing (a 405, a network error, or a 404 that a
 * one-byte read does not repeat: a gateway older than its HEAD route answers 404 to a HEAD for a file it has).
 */
type HeadAnswer = { gone: true } | { gone?: false; mime: string; size: number | null; served: string | null; ranges: RangeSupport } | null

async function headOf(file: GatewayFileRef, signal: AbortSignal): Promise<HeadAnswer> {
  try {
    const res = await authFetch(file.url, { method: "HEAD", signal })
    if (res.status === 404) return await stillThere(file, signal) ? null : { gone: true }
    if (!res.ok) return null
    return { mime: res.headers.get("content-type") ?? "", size: declaredSize(res), served: dispositionName(res.headers.get("content-disposition")), ranges: declaredRanges(res.headers) }
  } catch {
    if (signal.aborted) throw new Error("aborted")
    return null
  }
}

/** Whether a one-byte read finds the file that a HEAD said was not there. */
async function stillThere(file: GatewayFileRef, signal: AbortSignal): Promise<boolean> {
  const res = await authFetch(file.url, { signal, headers: { Range: "bytes=0-0" } })
  return res.status !== 404
}

const unreadable = (res: Response): GatewayFileProbe => failure(res.status === 404 ? "This file no longer exists." : "Can't open this file.")

/** Media the bridge can carry is left to its element; past the bridge limit its element could never load it, so it is a card. */
function playableThroughBridge(kind: GatewayFileKind, size: number | null): GatewayFileKind {
  return size !== null && size > NATIVE_MAX_RESPONSE_BYTES ? "file" : kind
}

/**
 * The native shell's probe. Its transport reads a whole response into memory before returning it, so a GET cannot be
 * cut short once the headers are in: every picture opened would be fetched here and again by its element, and a file
 * past the bridge's limit would fail outright instead of being offered for Save. So a HEAD comes first, and no
 * answer to it ever leads to an unbounded body read: media is left to its element (by its type, or by its name when
 * the HEAD told nothing), text is read with a range for no more than the limit, a file whose declared size is held
 * is read once when something here can save it, and everything else is a card. Media past the bridge limit is a card
 * too: the bridge refuses a body that size, so its element could never load it.
 */
async function probeNative(file: GatewayFileRef, signal: AbortSignal): Promise<GatewayFileProbe> {
  const head = await headOf(file, signal)
  if (head?.gone) return failure("This file no longer exists.")
  const known = head ?? { mime: "", size: null, served: null, ranges: null }
  const { mime, size, served } = known
  const kind = kindFor(mime, served ?? file.name, size)
  // A PDF is read by range by its renderer, whatever its size: never here, so past the bridge limit it is still a PDF.
  if (kind === "pdf") return named({ status: "ready", kind, mime, size, ranges: known.ranges }, served)
  if (isMedia(kind)) return named({ status: "ready", kind: playableThroughBridge(kind, size), mime, size }, served)
  if (isTextKind(kind)) return readText(file, signal, kind, mime, served)
  // A file is read once only to hold it for a Save: not when its size is unknown or too big, nor when nothing here saves.
  if (!holds(size)) return named({ status: "ready", kind: "file", mime, size }, served)
  const res = await authFetch(file.url, { signal })
  return res.ok ? named(await readBody(res, mime, "file"), served) : unreadable(res)
}

/** Text in the shell: one range read of at most the limit (plus a byte, to see that it is over). A server that ignores the range and sends more is a card. */
async function readText(file: GatewayFileRef, signal: AbortSignal, kind: GatewayFileKind, headMime: string, served: string | null): Promise<GatewayFileProbe> {
  const res = await authFetch(file.url, { signal, headers: { Range: `bytes=0-${TEXT_LIMIT_BYTES}` } })
  // A range that starts past the end of the file: it has no bytes, which as text is an empty one.
  if (res.status === 416) return named({ status: "ready", kind, mime: headMime, size: 0, text: "", bytes: new Blob([]) }, served)
  if (!res.ok) return unreadable(res)
  const mime = res.headers.get("content-type") ?? headMime
  const bytes = await res.blob()
  const name = served ?? dispositionName(res.headers.get("content-disposition"))
  if (bytes.size > TEXT_LIMIT_BYTES) return named({ status: "ready", kind: "file", mime, size: totalOf(res) ?? bytes.size }, name)
  return named(await fromBlob(bytes, mime, kind), name)
}

/** The whole file's size from a `Content-Range: bytes a-b/total` header, when there is one. */
export function totalOf(res: Response): number | null {
  const total = /\/(\d+)\s*$/.exec(res.headers.get("content-range") ?? "")
  return total ? Number(total[1]) : null
}

const named = (probe: Ready, name: string | null): Ready => (name ? { ...probe, name } : probe)

async function readBody(res: Response, mime: string, kind: GatewayFileKind): Promise<Ready> {
  return fromBlob(await res.blob(), mime, kind)
}

async function fromBlob(bytes: Blob, mime: string, kind: GatewayFileKind): Promise<Ready> {
  if (isTextKind(kind) && bytes.size <= TEXT_LIMIT_BYTES) {
    const text = await bytes.text()
    // A NUL byte is not text: a binary file served as text stays a card.
    if (!text.includes("\u0000")) return { status: "ready", kind, mime, size: bytes.size, text, bytes }
  }
  return { status: "ready", kind: "file", mime, size: bytes.size, bytes }
}

/**
 * What the file is, from the type it is served with: text is read (up to the limit), media is left to its own element
 * and a PDF to its renderer (the request is dropped once the headers are in, or in the native shell never made as a
 * GET), and anything else is held for Save.
 */
export async function probeGatewayFile(file: GatewayFileRef, signal: AbortSignal): Promise<GatewayFileProbe> {
  try {
    if (nativeBridge()) return await probeNative(file, signal)
    const res = await authFetch(file.url, { signal })
    if (!res.ok) return failure(res.status === 404 ? "This file no longer exists." : "Can't open this file.")
    const mime = res.headers.get("content-type") ?? ""
    const size = declaredSize(res)
    // The gateway names the file it serves; that is its own name, where a link's text is only what its writer called it.
    const served = dispositionName(res.headers.get("content-disposition"))
    const name = served ?? file.name
    return named(kindFromHeaders(res, name, mime, size) ?? await readBody(res, mime, kindFor(mime, name, size)), served)
  } catch {
    return failure("Can't open this file.")
  }
}
