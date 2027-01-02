/**
 * The sync frames of a note's live connection, as the gateway reads and writes them: one message of `y-protocols/sync`
 * behind the byte that says so. Nothing here looks into a document.
 */
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as syncProtocol from "y-protocols/sync"
import { NOTE_FRAME, noteFrame } from "../../shared/gateway-events.js"

export interface SyncMessage {
  /** A state vector to be answered, or an update to be taken. */
  asks: boolean
  /** An answer to the gateway's sync step 1: the last of what a page sends on connecting. */
  answers: boolean
  body: Uint8Array
}

/**
 * Undefined for what is not one whole message. `payload` has to own its memory: a length that says more than there is
 * must run off the end of it, and not into whatever the socket read beside it.
 */
export function readSync(payload: Uint8Array): SyncMessage | undefined {
  try {
    const decoder = decoding.createDecoder(payload)
    const type = decoding.readVarUint(decoder)
    if (type > syncProtocol.messageYjsUpdate) return undefined
    const body = decoding.readVarUint8Array(decoder)
    return decoding.hasContent(decoder) ? undefined : {
      asks: type === syncProtocol.messageYjsSyncStep1, answers: type === syncProtocol.messageYjsSyncStep2, body,
    }
  } catch {
    return undefined
  }
}

function syncFrame(type: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, type)
  encoding.writeVarUint8Array(encoder, body)
  return noteFrame(NOTE_FRAME.sync, encoding.toUint8Array(encoder))
}

export const askFrame = (stateVector: Uint8Array) => syncFrame(syncProtocol.messageYjsSyncStep1, stateVector)
export const answerFrame = (update: Uint8Array) => syncFrame(syncProtocol.messageYjsSyncStep2, update)
export const updateFrame = (update: Uint8Array) => syncFrame(syncProtocol.messageYjsUpdate, update)
