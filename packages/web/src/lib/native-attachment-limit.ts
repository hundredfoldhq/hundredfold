import { NATIVE_MAX_UPLOAD_BYTES, nativeBridge } from "@/platform/native-bridge"

const MEGABYTE = 1024 * 1024

/** Rounded up to a tenth, so a file just over the limit never reads as the limit itself ("8.0 MB ... up to 8 MB"). */
function megabytes(bytes: number): string {
  const value = Math.ceil((bytes / MEGABYTE) * 10) / 10
  return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`
}

/**
 * Splits files into the ones the app can send and a message for the rest. Only the native shell has a limit of its own
 * (`NATIVE_MAX_UPLOAD_BYTES`): the gateway takes more, but the shell carries the whole file across in one message, so
 * it refuses a larger one and the send would fail with no reason. Refusing it here, when it is attached, names the limit.
 */
export function refuseOversizeAttachments(files: readonly File[]): { accepted: File[]; error: string | null } {
  if (!nativeBridge()) return { accepted: [...files], error: null }
  const accepted = files.filter((file) => file.size <= NATIVE_MAX_UPLOAD_BYTES)
  const refused = files.filter((file) => file.size > NATIVE_MAX_UPLOAD_BYTES)
  if (refused.length === 0) return { accepted, error: null }
  const limit = megabytes(NATIVE_MAX_UPLOAD_BYTES)
  if (refused.length > 1) return { accepted, error: `${refused.length} files are too large to attach in the app, which sends files up to ${limit}.` }
  const [file] = refused
  return { accepted, error: `${file.name || "The file"} (${megabytes(file.size)}) is too large to attach in the app, which sends files up to ${limit}.` }
}
