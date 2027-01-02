/**
 * The notes editor on a sample document, on a page of its own, for browser tests and pictures. It is built only
 * by `vite.notes-editor.config.ts`: no screen of the app leads here and none of it is in the shipped build.
 *
 *   ?mode=page|canvas  &dark=1  &readonly=1  &empty=1  &held=1 (a note that points elsewhere)
 *   &manual=1 (mount nothing until asked)  &blocks=300 (a long note of that many blocks)
 *   &try=1 (a bar to switch, undo and redo, and room for the on-screen keyboard: for trying it on a phone)
 *
 * A test can also swap the note for one stored elsewhere (`open`), and send it changes (`receive`).
 */
import * as Y from 'yjs'
import '@/routes/app.css'
import { loadNoteEditor, type NoteEditor } from '@/lib/notes-editor'
import { markInput } from '@/lib/notes-live/input-marks'
import { recordActions } from './notes-editor-actions'
import { fillHeld, fillLong, fillSample } from './notes-editor-sample'
import { addTryBar } from './notes-editor-try'

/**
 * The editor opens a canvas with the whole of it in view, and the app then moves to the note's own card. The journeys
 * here were written against the first view, so it is put back, and the page says when it has been.
 */
function lookAsAtFirst(mode: 'page' | 'canvas'): void {
  delete document.body.dataset.looked
  if (mode !== 'canvas') return
  type View = { zoom: number; center: { x: number; y: number }; setViewport(zoom: number, center: [number, number], smooth: boolean): void }
  const view = () => (document.querySelector('affine-edgeless-root') as unknown as { gfx?: { viewport: View } } | null)?.gfx?.viewport
  const after = (frames: number, then: () => void): void => void requestAnimationFrame(() => (frames > 1 ? after(frames - 1, then) : then()))
  after(1, () => {
    const first = view() && { zoom: view()!.zoom, center: [view()!.center.x, view()!.center.y] as [number, number] }
    after(3, () => {
      if (first) view()?.setViewport(first.zoom, first.center, false)
      // What lies over the cards is drawn again a little after the view moves.
      after(3, () => { document.body.dataset.looked = '' })
    })
  })
}

const params = new URLSearchParams(location.search)
const dark = params.get('dark') === '1'
document.documentElement.dataset.theme = dark ? 'dark' : 'light'

const [{ mountNoteEditor }, { seedNote }] = await Promise.all([loadNoteEditor('canvas'), import('@/lib/notes-editor/seed')])

let doc = new Y.Doc()
const long = Number(params.get('blocks') ?? 0)
const sample = long > 0 ? fillLong(long) : params.get('held') === '1' ? fillHeld : fillSample
await seedNote(doc, params.get('empty') === '1' ? undefined : sample)

const element = document.getElementById('editor')!
let editor: NoteEditor | null = null
let showHistory: (mounted: NoteEditor | null) => void = () => {}

/** Puts the block at `index` under the one before it, or after the one that follows. */
function move(blocks: Y.Map<Y.Map<unknown>>, parent: Y.Array<string>, index: number, how: 'indent' | 'reorder'): void {
  const [before, id] = [parent.get(index - 1), parent.get(index)]
  parent.delete(index, 1)
  if (how === 'indent') (blocks.get(before)!.get('sys:children') as Y.Array<string>).push([id])
  else parent.insert(index + 1, [id])
}

const actions = recordActions()
markInput(actions)

const harness = {
  /** From here on, what is written to the note, as the live connection would send it: one entry for each update. */
  record: (): void => actions.record(doc),
  /** `true` for an update that is one action's, `false` for one written outside any. */
  sent: (): boolean[] => actions.sent(),
  /** What the editor handed back as having no place in the note. */
  unplaced: [] as string[],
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
    editor = mountNoteEditor(element, { doc, mode, readOnly, dark, onUnplaced: (words) => harness.unplaced.push(words) })
    showHistory(editor)
    lookAsAtFirst(mode)
  },
  unmount() {
    editor?.unmount()
    showHistory(null)
  },
  undo: () => editor?.undo(),
  redo: () => editor?.redo(),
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
  /** Each block under the page in reading order, with what a cut and a paste have to bring back. Ids are left out. */
  kept(): string[] {
    const blocks = doc.getMap<Y.Map<unknown>>('blocks')
    const of = (id: string): string[] => {
      const block = blocks.get(id)!
      const props = ['type', 'checked', 'text', 'sourceId', 'name', 'width', 'height'].map((key) => String(block.get(`prop:${key}`) ?? ''))
      const elements = block.get('prop:elements') as { get(key: string): unknown } | undefined
      const drawn = elements?.get('value') as Y.Map<Y.Map<unknown>> | undefined
      const shapes = drawn ? [...drawn.values()].map((element) => `element:${String(element.get('type'))}:${String(element.get('text') ?? '')}`).sort() : []
      const children = (block.get('sys:children') as Y.Array<string>).toArray()
      return [`${String(block.get('sys:flavour'))}|${props.join('|')}`, ...shapes, ...children.flatMap(of)]
    }
    const page = [...blocks.entries()].find(([, block]) => block.get('sys:flavour') === 'affine:page')!
    return of(page[0])
  },
  /** Every piece of text in the note, table cells among them, with its formatting. */
  texts: () => allTexts(doc).map((text) => text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]),
  /** Somebody else's copy of the note puts words into the piece of text that holds `find`, at `index`. */
  typeElsewhere(find: string, index: number, words: string, over = 0): void {
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const theirs = allTexts(other).find((text) => text.toString().includes(find))!
    theirs.delete(index, over)
    theirs.insert(index, words)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)))
  },
  /**
   * Somebody else's copy of the note removes the block that holds `find`, puts a list item with its words in its
   * place, splits it at `at`, puts it under the block before it, or moves it down one.
   */
  blockElsewhere(find: string, what: 'remove' | 'turn' | 'split' | 'indent' | 'reorder', at = 0): void {
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const blocks = other.getMap<Y.Map<unknown>>('blocks')
    const [id, block] = [...blocks.entries()].find(([, one]) => String(one.get('prop:text') ?? '').includes(find))!
    const parent = [...blocks.values()].map((one) => one.get('sys:children') as Y.Array<string>).find((children) => children.toArray().includes(id))!
    const index = parent.toArray().indexOf(id)
    const text = block.get('prop:text') as Y.Text
    other.transact(() => {
      if (what === 'indent' || what === 'reorder') return move(blocks, parent, index, what)
      if (what !== 'remove') {
        const made = new Y.Map<unknown>()
        for (const [key, value] of block.entries()) made.set(key, value instanceof Y.Text ? new Y.Text(value.toString().slice(at)) : value instanceof Y.Array ? new Y.Array() : value)
        made.set('sys:id', `${id}-new`)
        if (what === 'turn') {
          made.set('sys:flavour', 'affine:list')
          made.set('prop:type', 'bulleted')
        }
        blocks.set(`${id}-new`, made)
        parent.insert(what === 'split' ? index + 1 : index, [`${id}-new`])
      }
      if (what === 'split') text.delete(at, text.length - at)
      else {
        parent.delete(parent.toArray().indexOf(id), 1)
        blocks.delete(id)
      }
    })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)))
  },
  /** Formats the letters of `word` where it first appears. */
  format(word: string, attributes: Record<string, unknown>): void {
    const text = allTexts(doc).find((one) => one.toString().includes(word))!
    text.format(text.toString().indexOf(word), word.length, attributes)
  },
}

function allTexts(note: Y.Doc): Y.Text[] {
  return [...note.getMap<Y.Map<unknown>>('blocks').values()].flatMap((block) => [...block.values()].filter((value): value is Y.Text => value instanceof Y.Text))
}

export type NoteEditorHarness = typeof harness
Object.assign(window, { notesEditor: harness })
if (params.get('try') === '1') showHistory = addTryBar(element, harness)
if (params.get('manual') !== '1') harness.mount()
