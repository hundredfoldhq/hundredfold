import { authFetch } from "@/lib/auth"
import { cleanFileName, type GatewayFileRef } from "@/lib/gateway-file"
import { gatewayFileKind, TEXT_LIMIT_BYTES, type GatewayFileKind } from "@/lib/gateway-file-kind"
import { NATIVE_MAX_RESPONSE_BYTES, nativeBridge } from "@/platform/native-bridge"

/** A file's bytes past this are not held in memory for a Save: the save fetches them when asked. */
const HOLD_LIMIT_BYTES = 50 * 1024 * 1024

export type GatewayFileProbe =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; kind: GatewayFileKind; mime: string; size: number | null; text?: string; bytes?: Blob; name?: string }

type Ready = Extract<GatewayFileProbe, { status: "ready" }>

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

function isTextKind(kind: GatewayFileKind): boolean {
  return kind === "text" || kind === "markdown"
}

function kindFor(mime: string, name: string, size: number | null): GatewayFileKind {
  const kind = gatewayFileKind(mime, name)
  return isTextKind(kind) && size !== null && size > TEXT_LIMIT_BYTES ? "file" : kind
}

/** Past this a file's bytes are not read here: the browser's hold limit, and in the shell also what its bridge can return. */
function holdLimit(): number {
  return nativeBridge() ? Math.min(HOLD_LIMIT_BYTES, NATIVE_MAX_RESPONSE_BYTES) : HOLD_LIMIT_BYTES
}

function isMedia(kind: GatewayFileKind): boolean {
  return kind === "image" || kind === "video" || kind === "audio"
}

function settledByHeaders(kind: GatewayFileKind, size: number | null): boolean {
  if (isMedia(kind)) return true
  return kind === "file" && size !== null && size > holdLimit()
}

/** What the headers alone settle: media is left to its own element, an oversized file is never held. Null: read the body. */
function kindFromHeaders(res: Response, name: string, mime: string, size: number | null): Ready | null {
  const kind = kindFor(mime, name, size)
  if (!settledByHeaders(kind, size)) return null
  void res.body?.cancel().catch(() => {})
  return { status: "ready", kind, mime, size }
}

const notFound = (status: number): GatewayFileProbe | null => (status === 404 ? failure("This file no longer exists.") : null)

/**
 * The native shell's answer to a probe. Its transport reads a whole response into memory before returning it, so a
 * GET cannot be cut short once the headers are in: every picture opened would be fetched here and again by its
 * element, and a file past the bridge's limit would fail outright instead of being offered for Save. A HEAD
 * carries the same headers and no body, which is all media and an oversized file need. Null: the headers did not
 * settle it (text to read, a small file to hold), or the gateway did not answer a HEAD, and the caller reads the body.
 */
async function probeByHead(file: GatewayFileRef, signal: AbortSignal): Promise<GatewayFileProbe | null> {
  let res: Response
  try {
    res = await authFetch(file.url, { method: "HEAD", signal })
  } catch {
    if (signal.aborted) return failure("Can't open this file.")
    return unprobed(file)
  }
  if (!res.ok) return notFound(res.status) ?? unprobed(file)
  const mime = res.headers.get("content-type") ?? ""
  const size = declaredSize(res)
  const served = dispositionName(res.headers.get("content-disposition"))
  const settled = kindFromHeaders(res, served ?? file.name, mime, size)
  return settled ? named(settled, served) : null
}

/** A HEAD that failed other than as "not found": media is still media by its name, anything else is read with a GET. */
function unprobed(file: GatewayFileRef): GatewayFileProbe | null {
  const kind = gatewayFileKind(null, file.name)
  return isMedia(kind) ? { status: "ready", kind, mime: "", size: null } : null
}

const named = (probe: Ready, name: string | null): Ready => (name ? { ...probe, name } : probe)

async function readBody(res: Response, mime: string, kind: GatewayFileKind): Promise<Ready> {
  const bytes = await res.blob()
  if (isTextKind(kind) && bytes.size <= TEXT_LIMIT_BYTES) {
    const text = await bytes.text()
    // A NUL byte is not text: a binary file served as text stays a card.
    if (!text.includes("\u0000")) return { status: "ready", kind, mime, size: bytes.size, text, bytes }
  }
  return { status: "ready", kind: "file", mime, size: bytes.size, bytes }
}

/**
 * What the file is, from the type it is served with: text is read (up to the limit), media is left to its own element
 * (the request is dropped once the headers are in, or in the native shell never made as a GET), and anything else is
 * held for Save.
 */
export async function probeGatewayFile(file: GatewayFileRef, signal: AbortSignal): Promise<GatewayFileProbe> {
  try {
    if (nativeBridge()) {
      const byHead = await probeByHead(file, signal)
      if (byHead) return byHead
    }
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
