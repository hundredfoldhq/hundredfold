/**
 * The notes editor on a sample document, on a page of its own, for browser tests and pictures. It is built only
 * by `vite.notes-editor.config.ts`: no screen of the app leads here and none of it is in the shipped build.
 *
 *   ?mode=page|canvas  &dark=1  &readonly=1  &empty=1  &held=1 (a note that points elsewhere)
 *   &manual=1 (mount nothing until asked)
 *
 * A test can also swap the note for one stored elsewhere (`open`), and send it changes (`receive`).
 */
import * as Y from 'yjs'
import '@/routes/app.css'
import { loadNoteEditor, type NoteEditor } from '@/lib/notes-editor'
import { fillHeld, fillSample } from './notes-editor-sample'

const params = new URLSearchParams(location.search)
const dark = params.get('dark') === '1'
document.documentElement.dataset.theme = dark ? 'dark' : 'light'

const [{ mountNoteEditor }, { seedNote }] = await Promise.all([loadNoteEditor(), import('@/lib/notes-editor/seed')])

let doc = new Y.Doc()
const sample = params.get('held') === '1' ? fillHeld : fillSample
await seedNote(doc, params.get('empty') === '1' ? undefined : sample)

const element = document.getElementById('editor')!
let editor: NoteEditor | null = null

const harness = {
  get doc() {
    return doc
  },
  /** The note as it is stored. */
  state: (): number[] => [...Y.encodeStateAsUpdate(doc)],
  /** Puts a note stored elsewhere in this one's place. */
  open(update: number[]) {
    editor?.unmount()
    doc = new Y.Doc()
    Y.applyUpdate(doc, new Uint8Array(update))
    harness.mount()
  },
  /** A change made elsewhere to the note that is open. */
  receive(update: number[]) {
    Y.applyUpdate(doc, new Uint8Array(update))
  },
  mount(mode: 'page' | 'canvas' = params.get('mode') === 'canvas' ? 'canvas' : 'page', readOnly = params.get('readonly') === '1') {
    editor?.unmount()
    editor = mountNoteEditor(element, { doc, mode, readOnly, dark })
  },
  unmount() {
    editor?.unmount()
  },
  /** Every block in the document, as `flavour` or `flavour:type`. */
  blocks(): string[] {
    return [...doc.getMap<Y.Map<unknown>>('blocks').values()].map((block) => {
      const type = block.get('prop:type')
      const flavour = String(block.get('sys:flavour'))
      return typeof type === 'string' ? `${flavour}:${type}` : flavour
    })
  },
  text(): string {
    return [...doc.getMap<Y.Map<unknown>>('blocks').values()].map((block) => String(block.get('prop:text') ?? '')).join('\n')
  },
}

export type NoteEditorHarness = typeof harness
Object.assign(window, { notesEditor: harness })
if (params.get('manual') !== '1') harness.mount()
