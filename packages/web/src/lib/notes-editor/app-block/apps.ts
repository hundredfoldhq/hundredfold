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
}

export interface NoteAppActions {
  /** The person began to use the app, or is no longer using it. */
  using(inUse: boolean): void
  /** The person came out of the app by the keyboard: it is the note's again, with the app's block selected. */
  leave(): void
  change(props: { path?: string; part?: AppPart; width?: number; height?: number }): void
  remove(): void
}

export interface NoteApps {
  /** Draws the app in `place` until what it returns is called. */
  show(place: HTMLElement, view: ReadonlySignal<NoteAppView>, actions: NoteAppActions): () => void
}

export const NoteAppsIdentifier = createIdentifier<NoteApps>('NoteApps')
