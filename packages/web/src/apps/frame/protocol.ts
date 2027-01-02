/**
 * What the dashboard and an app's frame say to each other (docs/internals/app-frames.md).
 *
 * The frame holds code nobody has reviewed, so nothing it sends is trusted: every request names an operation, never a
 * gateway address, and the dashboard builds the address from the app the frame was made for (broker.ts).
 */
import type { HostEvent } from '../sdk/host-events'
import type { HostNotice } from '../sdk/host-bridge'
import type { HostState } from '../sdk/host-state'
import type { KeyStroke } from '@/lib/commands/types'
import type { ShortcutPlatform } from '@/lib/shortcut-platform'
import type { AppPart } from '../view-parts'
import type { FrameCannot } from './guest'

/**
 * The two messages that cross by `window.postMessage`. The frame's script says it is ready as its document starts, and
 * the dashboard answers with its port. Not the `<iframe>`'s `load` event: WebKit fires that for a navigation it has
 * just refused too, when the document and its port are still the ones in use.
 */
export const READY_MESSAGE = 'hundredfold:app-frame-ready'
export const CONNECT_MESSAGE = 'hundredfold:app-frame-connect'
/** Sent instead of ready by a frame that found the shell's own objects in its window (runtime/alone.ts). */
export const EXPOSED_MESSAGE = 'hundredfold:app-frame-exposed'

export const FRAME_PAGE = '/app-frame.html'
/** `allow-same-origin` is never here: without it the frame has an origin of its own, with no way into the dashboard. */
export const FRAME_SANDBOX = 'allow-scripts allow-forms allow-modals'

/** How the dashboard looks, so the frame looks the same: the root element's attributes and the stylesheets. */
export interface FrameLook {
  attributes: [string, string][]
  bodyClass: string
  sheets: string[]
  css: string[]
}

/** What an app may keep in each of `localStorage` and `sessionStorage`, in characters. All of it is in the dashboard's own. */
export const MAX_APP_STORAGE = 256 * 1024

export type StorageArea = 'local' | 'session'

/** An app's two storages, as pairs: a key can be any string, `__proto__` too. */
export type FrameStorage = Record<StorageArea, [string, string][]>

/** One write. A `null` value removes the key, and a `null` key empties the area. */
export interface StorageChange {
  area: StorageArea
  key: string | null
  value: string | null
}

export type FrameTask = { kind: 'view'; part: AppPart; path: string } | { kind: 'command'; commandId: string }

/** The keys that are the dashboard's, and the keyboard they are read under. */
export interface FrameKeys {
  strokes: KeyStroke[]
  platform: ShortcutPlatform
}

export interface FrameError {
  name: string
  message: string
}

export type ToFrame =
  | { type: 'load'; appId: string; name: string; source: string; task: FrameTask; inNote: boolean; state: HostState; look: FrameLook; keys: FrameKeys; storage: FrameStorage }
  | { type: 'path'; path: string }
  /** The focus that was taken from the frame is its own again: what had it in there may have it back. `since`: when the dashboard took it
   *  from the frame just now to give it again, by the computer's clock, which is the same in both. */
  | { type: 'refocus'; since?: number }
  | { type: 'look'; look: FrameLook }
  | { type: 'state'; state: HostState }
  /** The same app wrote in another of its frames. */
  | { type: 'storage'; change: StorageChange }
  | { type: 'event'; frame: HostEvent }
  | { type: 'reply'; id: number; value?: unknown; error?: FrameError }
  | { type: 'socket'; socket: number; event: 'open' | 'message' | 'close'; data?: string }

/** A request the dashboard answers with a `reply` of the same `id`. */
export type FrameRequest =
  | { type: 'call'; fn: string; body: string }
  | { type: 'write'; key: string; op: unknown }
  /** A file under the app's `assets/`, answered with its `Blob`. */
  | { type: 'asset'; path: string }
  | { type: 'verb'; verb: string; args: unknown[] }

export interface FrameKey {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export type FromFrame =
  | (FrameRequest & { id: number })
  | { type: 'socket'; socket: number; action: 'open' | 'close' }
  | { type: 'listen'; event: string }
  | { type: 'notify'; notice: HostNotice }
  | { type: 'navigate'; path: string }
  | { type: 'open'; url: string }
  /** A link was followed that a frame can do nothing with. The dashboard says so, as it knows where the app is. */
  | { type: 'cannot'; what: FrameCannot; address: string }
  | { type: 'storage'; change: StorageChange }
  | ({ type: 'key' } & FrameKey)
  | { type: 'loaded' }
  | { type: 'done'; error?: string }

/**
 * What the person did in a frame, said on a port of its own by the frame's script and by nothing else (runtime/presses.ts).
 * `inner` is answered when asked for: a frame inside it has the keyboard, and `innerUsed` if it was used lately.
 */
export type PersonReport = 'press' | 'came' | 'left' | 'tabbed' | 'inner' | 'innerUsed'
/**
 * All that is said there. `leave`: they pressed Escape and the app had no use for it, or pressed it twice. Of the frame's page: it is
 * going, or, when asked, that it is `here`.
 */
export type FrameReport = PersonReport | 'leave' | 'gone' | 'here'
export type FrameAsk = 'inner' | 'here'

/** What a `call` or a `write` answers: the gateway's status and body, as the page would have had them. */
export interface FrameResponse {
  status: number
  body: string
}
