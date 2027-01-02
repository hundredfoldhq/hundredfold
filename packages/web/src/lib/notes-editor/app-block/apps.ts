/** What the note's screen gives the editor for its custom apps. The editor knows no app: it makes room, and says for which. */
import { createIdentifier } from '@blocksuite/affine/global/di'
import type { ReadonlySignal } from '@preact/signals-core'
import type { AppPart, AppPlace } from '@hundredfold/gateway-events'

export interface NoteAppView {
  block: string
  /** Which app, and where in it. Null where what the note says is not plain. */
  place: AppPlace | null
  readOnly: boolean
  /** The person is using it. */
  inUse: boolean
  /** It stands on the canvas itself, which moves and resizes it, and not on the page or in a card. */
  onCanvas: boolean
  /** The canvas is only looked at, as on a phone: the app's name and the way to its own tab, and no app. */
  lookedAt: boolean
}

export interface NoteAppActions {
  /** The person began to use the app, or is no longer using it. */
  using(inUse: boolean): void
  /** The person is done in the app's box, by the keyboard or its menu: they are back in the note, with the app's block selected. */
  leave(): void
  /** Held in place on the canvas: it is neither resized nor removed. */
  isLocked(): boolean
  change(props: { path?: string; part?: AppPart; width?: number; height?: number }): void
  /** Whether there is anywhere to go, up or down the page. */
  canMove(by: -1 | 1): boolean
  move(by: -1 | 1): void
  remove(): void
}

/** An app that may be put in a note. */
export interface NoteAppChoice {
  name: string
  place: AppPlace
  /** Its picture, to be copied. */
  icon: Element | null
}

export interface NoteApps {
  /** The apps there are now, in their order. */
  list(): readonly NoteAppChoice[]
  /** Draws the app in `place` until what it returns is called. */
  show(place: HTMLElement, view: ReadonlySignal<NoteAppView>, actions: NoteAppActions): () => void
}

export const NoteAppsIdentifier = createIdentifier<NoteApps>('NoteApps')
