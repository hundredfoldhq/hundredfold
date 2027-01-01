/**
 * The notes editor. Nothing of it is fetched until this is called, so the app starts no heavier for having it.
 */
export type { NoteEditor, NoteEditorOptions } from './mount'

export const loadNoteEditor = () => import('./mount')
