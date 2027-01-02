/**
 * The notes editor laid over a screen of the running app, for the check that the app looks the same with an editor
 * open as without (`e2e/ui-capture/notes-styles.mjs`). Built only by `vite.notes-editor-overlay.config.ts` and put
 * into the page by that check: no screen of the app leads here and none of it is in the shipped build.
 */
import * as Y from 'yjs'
import { loadNoteEditor, type NoteEditor } from '@/lib/notes-editor'
import { addHeldStyle } from '@/lib/notes-editor/styles/registry'
import { fillSample } from './notes-editor-sample'

let editor: NoteEditor | null = null
let panel: HTMLElement | null = null

const overlay = {
  async open(mode: 'page' | 'canvas') {
    const [{ mountNoteEditor }, { seedNote }] = await Promise.all([loadNoteEditor(mode), import('@/lib/notes-editor/seed')])
    const doc = new Y.Doc()
    await seedNote(doc, fillSample)
    panel = document.createElement('div')
    panel.id = 'notes-editor-overlay'
    // Over the right of the screen, and out of the pointer's way, so that what the app shows under it stays as it is.
    panel.style.cssText = 'position:fixed;inset:0 0 0 auto;width:640px;z-index:30;pointer-events:none;background:var(--bg)'
    document.body.append(panel)
    editor = mountNoteEditor(panel, { doc, mode, readOnly: false, dark: document.documentElement.dataset.theme === 'dark' })
  },
  close() {
    editor?.unmount()
    panel?.remove()
    editor = panel = null
  },
  /** Puts a rule on the page with the editor's styles without holding it, to show that the check finds one. */
  letThrough(css: string) {
    addHeldStyle(css)
  },
}

export type NoteEditorOverlay = typeof overlay
Object.assign(window, { notesOverlay: overlay })
