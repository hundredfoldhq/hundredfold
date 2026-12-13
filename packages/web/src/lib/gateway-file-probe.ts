import { authFetch } from "@/lib/auth"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { gatewayFileKind, TEXT_LIMIT_BYTES, type GatewayFileKind } from "@/lib/gateway-file-kind"

/** A file's bytes past this are not held in memory for a Save: the save fetches them when asked. */
const HOLD_LIMIT_BYTES = 50 * 1024 * 1024

export type GatewayFileProbe =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; kind: GatewayFileKind; mime: string; size: number | null; text?: string; bytes?: Blob }

type Ready = Extract<GatewayFileProbe, { status: "ready" }>

const failure = (message: string): GatewayFileProbe => ({ status: "error", message })

function declaredSize(res: Response): number | null {
  const header = res.headers.get("content-length")
  if (header === null) return null
  const size = Number(header)
  return Number.isFinite(size) ? size : null
}

function isTextKind(kind: GatewayFileKind): boolean {
  return kind === "text" || kind === "markdown"
}

function kindFor(mime: string, name: string, size: number | null): GatewayFileKind {
  const kind = gatewayFileKind(mime, name)
  return isTextKind(kind) && size !== null && size > TEXT_LIMIT_BYTES ? "file" : kind
}

function settledByHeaders(kind: GatewayFileKind, size: number | null): boolean {
  if (kind === "image" || kind === "video" || kind === "audio") return true
  return kind === "file" && size !== null && size > HOLD_LIMIT_BYTES
}

/** What the headers alone settle: media is left to its own element, an oversized file is never held. Null: read the body. */
function kindFromHeaders(res: Response, name: string, mime: string, size: number | null): Ready | null {
  const kind = kindFor(mime, name, size)
  if (!settledByHeaders(kind, size)) return null
  void res.body?.cancel().catch(() => {})
  return { status: "ready", kind, mime, size }
}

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
 * One request settles what the file is, from the type it is served with: text is read there (up to the limit), media
 * is left to its own element (the request is dropped once the headers are in), and anything else is held for Save.
 */
export async function probeGatewayFile(file: GatewayFileRef, signal: AbortSignal): Promise<GatewayFileProbe> {
  try {
    const res = await authFetch(file.url, { signal })
    if (!res.ok) return failure(res.status === 404 ? "This file no longer exists." : "Can't open this file.")
    const mime = res.headers.get("content-type") ?? ""
    const size = declaredSize(res)
    return kindFromHeaders(res, file.name, mime, size) ?? await readBody(res, mime, kindFor(mime, file.name, size))
  } catch {
    return failure("Can't open this file.")
  }
}
