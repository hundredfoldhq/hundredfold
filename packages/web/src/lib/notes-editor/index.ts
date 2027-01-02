/**
 * The notes editor. Nothing of it is fetched until this is called, so the app starts no heavier for having it.
 */
import type { NoteEditorOptions } from './mount'

export type { NoteEditor, NoteEditorOptions } from './mount'
export type { NotePlace } from './place'
export { holdHistory } from './held'
export type { NoteAppChoice, NoteApps } from './app-block/apps'

/** The editor, and for a note that may be shown as a canvas the canvas's own parts, which a page never fetches. */
export async function loadNoteEditor(mode: 'page' | 'canvas' = 'page') {
  const [{ mountNoteEditor }, parts] = await Promise.all([import('./mount'), mode === 'canvas' ? import('./canvas-parts') : undefined])
  return {
    mountNoteEditor(element: HTMLElement, options: NoteEditorOptions) {
      if (options.mode === 'canvas' && !parts) throw new Error('The editor was loaded for a page alone')
      return mountNoteEditor(element, options, options.mode === 'canvas' ? parts : undefined)
    },
  }
}
