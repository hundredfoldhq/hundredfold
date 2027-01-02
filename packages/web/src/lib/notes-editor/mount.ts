/**
 * The editor itself. It is large, so this module is only ever reached through `loadNoteEditor`.
 */
// First, so that its styles are ahead of the packages'.
import './styles/editor-css'
import { ColorScheme } from '@blocksuite/affine/model'
import { DocModeExtension, EditorSettingExtension, ThemeExtensionIdentifier, type DocModeProvider } from '@blocksuite/affine/shared/services'
import { BlockStdScope } from '@blocksuite/affine/std'
import type { ExtensionType, Store } from '@blocksuite/affine/store'
import { signal } from '@preact/signals-core'
import { installPdfPolyfills } from '@/lib/pdf/polyfills'
import { clipboardOverHttp } from '@/platform/clipboard-over-http'
import { Subject } from 'rxjs'
import type * as Y from 'yjs'
import type { BlobSource } from '@blocksuite/affine/sync'
import type { CanvasControls } from './canvas'
import type * as CanvasModule from './canvas-parts'
import { NoteAppsIdentifier, type NoteApps } from './app-block/apps'
import { NoteLinksIdentifier } from './note-links'
import type { NoteLinks } from '@/lib/note-link'
import { appDropOnPage, watchDrops, type NoteAppDrop } from './app-block/drop'
import { plainAppsOnly } from './app-block/text'
import { wholeLinkWords } from './note-links'
import { keepCaret } from './caret'
import { storeExtensions, viewsFor } from './extensions'
import { themeStyleSheet } from './theme'
import { forgetImageProxy } from './outside'
import { keepPastedAddresses } from './pasted-address'
import { tellOfSlash } from './phone-keys'
import { copyAndCut } from './copy-fallback'
import { textChange } from './text-change'
import { KeysAtCaret } from './keys-at-caret'
import { MoveKeys } from './move-keys'
import { placeNow, typeAt, type NotePlace } from './place'
import { holdStill } from './read-only'
import { putAway, takeHeld } from './held'
import { useHeldStyles } from './styles/registry'
import { TypedKeys } from './typed-keys'
import { openWorkspace } from './workspace'

export interface NoteEditorOptions {
  /** The note. It must already hold a page (see `seedNote`); the editor reads and writes it and leaves it open. */
  doc: Y.Doc
  mode: 'page' | 'canvas'
  readOnly: boolean
  /**
   * The canvas is only for looking at here, as on a phone: it pans and zooms and nothing else. The page is typed in as
   * ever, so this is not `readOnly`. What is drawn inside the editor reads it off `.human-note[data-canvas-view-only]`.
   */
  canvasViewOnly?: boolean
  dark: boolean
  /**
   * Told of words that were being typed with an input method when their place went: the block was removed or turned
   * into another, or the note was locked. They are in the note nowhere, so the screen has to offer them.
   */
  onUnplaced?(words: string): void
  /** Where the note's pictures and files are kept. Without it they stay in memory. */
  files?: BlobSource
  /** Draws the custom apps in the note. Without it each is an empty box. */
  apps?: NoteApps
  /** Says what the note's links to other notes are, and what may be linked to. Without it none is offered. */
  links?: NoteLinks
  /** Shown above the page, and scrolled with it: the screen's title. Not used on the canvas. */
  header?: HTMLElement
  /** The same below the page: what the screen ends it with. */
  footer?: HTMLElement
}

export interface NoteEditor {
  /**
   * Takes back, or does again, the last change made here. A phone's keyboard has no keys for either, so the screen
   * has to offer them. A read-only note takes neither.
   */
  undo(): void
  redo(): void
  /** Whether there is anything for each to do. */
  canUndo(): boolean
  canRedo(): boolean
  /** Told whenever either answer may have changed. Returns what stops the telling. */
  onHistory(listener: () => void): () => void
  /** Renames the note, as one step of the history. A read-only note keeps its title. */
  setTitle(title: string): void
  /** Where typing goes now, in the words or the title, for an editor that replaces this one. Nowhere else counts. */
  place(): NotePlace | undefined
  /** Types `words` at a place, taking the focus and the caret there unless told not to. False where nothing takes text. */
  typeAt(place: NotePlace, words: string, focus?: boolean): boolean
  /** Takes an app dragged over the note. None where nothing may be written. */
  appDrop: NoteAppDrop | null
  /** Writes a word still being composed into the note, ahead of the page being left. */
  finish(): void
  /** What the screen's canvas bar works, on a canvas alone. */
  canvas?: CanvasControls
  /** Takes the editor away. Safe to call twice, and after the element has left the document. */
  unmount(): void
}

/**
 * A piece of text that is not given the store's undo manager, such as a table cell, makes its own on the note
 * and never destroys it. The note outlives the editor, so they are destroyed here. They have to be found while
 * the editor is still in the page; the destroying waits until it has let go of them.
 *
 * Known limit: only text still on the page is found. The manager of a table cell or code block removed while the
 * editor was open stays on the note until the note itself goes, so a page left open for long gathers them.
 */
function textUndoManagers(host: HTMLElement, store: Store): Y.UndoManager[] {
  const texts = host.querySelectorAll<HTMLElement & { undoManager?: Y.UndoManager }>('rich-text')
  return [...texts].map((text) => text.undoManager).filter((manager) => manager !== undefined && manager !== store.history.undoManager) as Y.UndoManager[]
}

const pageViews = viewsFor()

/** What a canvas is mounted with, beside the page's own. */
export type CanvasParts = typeof CanvasModule

function editorExtensions(parts: CanvasParts | undefined, { dark, apps, links }: NoteEditorOptions): ExtensionType[] {
  const mode = parts ? 'edgeless' : 'page'
  const changes = new Subject<'page' | 'edgeless'>()
  const modes: DocModeProvider = {
    getEditorMode: () => mode,
    getPrimaryMode: () => mode,
    setEditorMode: () => {},
    setPrimaryMode: () => {},
    togglePrimaryMode: () => mode,
    onPrimaryModeChange: (handler) => changes.subscribe(handler),
  }
  const theme = signal(dark ? ColorScheme.Dark : ColorScheme.Light)
  return [
    ...(parts?.canvasViews ?? pageViews).get(mode),
    DocModeExtension(modes),
    TypedKeys,
    KeysAtCaret,
    MoveKeys,
    // The editor's own settings, all left as they are. Dragging a block by its handle fails without them.
    EditorSettingExtension({ setting$: signal({}) }),
    { setup: (di) => { if (apps) di.addImpl(NoteAppsIdentifier, () => apps) } },
    { setup: (di) => { if (links) di.addImpl(NoteLinksIdentifier, () => links) } },
    { setup: (di) => di.override(ThemeExtensionIdentifier, () => ({ getAppTheme: () => theme, getEdgelessTheme: () => theme })) },
  ]
}

/** The elements the editor is drawn in. */
function frame(mode: 'page' | 'edgeless', dark: boolean) {
  const host = document.createElement('div')
  host.className = 'human-note'
  host.dataset.theme = dark ? 'dark' : 'light'
  const viewport = document.createElement('div')
  viewport.className = mode === 'page' ? 'affine-page-viewport' : 'affine-edgeless-viewport'
  const container = document.createElement('div')
  container.className = mode === 'page' ? 'page-editor' : 'edgeless-editor-container'
  viewport.append(container)
  host.append(viewport)
  return { host, container }
}

/** What the screen draws above and below the page, and is scrolled with it. */
function around(container: HTMLElement, { header, footer }: NoteEditorOptions): void {
  if (header) container.before(header)
  if (footer) container.after(footer)
}

/** Puts the editor in the page, with what a phone's keyboard and clipboard need of it. */
function render(std: BlockStdScope, host: HTMLElement, container: HTMLElement): void {
  if (!std.store.readonly) tellOfSlash(host)
  container.append(std.render())
  copyAndCut(std, host)
}

/** What is done to what is pasted, ahead of its being in the note. */
function watchPaste(std: BlockStdScope, mode: 'page' | 'edgeless'): void {
  keepPastedAddresses(std, mode === 'edgeless')
  std.clipboard.use(plainAppsOnly)
  std.clipboard.use(wholeLinkWords)
}

/** A word still being composed is written now, while there is still a note to write it to. */
function writeComposed(doc: Y.Doc): void {
  window.dispatchEvent(new CustomEvent('hundredfold:closing', { detail: { doc } }))
}

/** Passes on what the editor could put nowhere (see our patch to its composition handling). */
function unplacedWords(doc: Y.Doc, tell: NoteEditorOptions['onUnplaced']): () => void {
  const listen = (event: Event) => {
    const { words, doc: from } = (event as CustomEvent<{ words: string; doc: unknown }>).detail
    if (from === doc) tell?.(words)
  }
  window.addEventListener('hundredfold:unplaced-words', listen)
  return () => window.removeEventListener('hundredfold:unplaced-words', listen)
}

/**
 * Ends a word still being composed, which puts it in the note, and leaves the caret and the keyboard where they are:
 * what a button changes is then changed under no composition. A phone's keyboard composes nearly all the time.
 */
function compositions(host: HTMLElement) {
  let composing = false
  // Whether it holds anything yet, which is something to undo before it is in the note.
  let holds = false
  const watchers = new Set<() => void>()
  const heard = (event: CompositionEvent) => {
    composing = event.type !== 'compositionend'
    holds = composing && !!event.data
    for (const watcher of watchers) watcher()
  }
  for (const type of ['compositionstart', 'compositionupdate', 'compositionend'] as const) host.addEventListener(type, heard, { capture: true })
  return {
    holds: () => holds,
    watch(watcher: () => void) {
      watchers.add(watcher)
      return () => void watchers.delete(watcher)
    },
    finish() {
      const at = document.activeElement
      if (!composing || !(at instanceof HTMLElement) || !host.contains(at)) return
      at.blur()
      at.focus()
    },
  }
}

/** What the screen needs to offer Undo and Redo. A read-only note has neither, nor has an editor taken away. */
function historyOf(store: Store, host: HTMLElement, readOnly: boolean, mounted: () => boolean): Pick<NoteEditor, 'undo' | 'redo' | 'canUndo' | 'canRedo' | 'onHistory'> {
  const composition = compositions(host)
  const open = () => mounted() && !readOnly
  const { undoManager } = store.history
  return {
    undo() {
      if (!open()) return
      composition.finish()
      store.undo()
    },
    redo() {
      if (!open()) return
      composition.finish()
      store.redo()
    },
    canUndo: () => open() && (composition.holds() || undoManager.canUndo()),
    canRedo: () => open() && undoManager.canRedo(),
    onHistory(listener) {
      const events = ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const
      for (const event of events) undoManager.on(event, listener)
      const unwatch = composition.watch(listener)
      return () => {
        unwatch()
        for (const event of events) undoManager.off(event, listener)
      }
    },
  }
}

/** Writes the difference alone, so that words somebody else is typing in the title are kept. */
function retitle(store: Store, next: string): void {
  const text = (store.root as { props?: { title?: { yText: Y.Text } } } | null)?.props?.title?.yText
  if (!text || store.readonly) return
  const { at, remove, insert } = textChange(text.toString(), next)
  store.transact(() => {
    if (remove) text.delete(at, remove)
    if (insert) text.insert(at, insert)
  })
}

/** Whether nothing may be written through this editor. */
const still = ({ readOnly, mode, canvasViewOnly }: NoteEditorOptions): boolean => readOnly || (mode === 'canvas' && !!canvasViewOnly)

/** The note as the editor's own, ready to be drawn. */
function openNote(options: NoteEditorOptions) {
  const workspace = takeHeld(options.doc) ?? openWorkspace(options.doc, storeExtensions, options.files)
  forgetImageProxy(workspace.store)
  workspace.store.readonly = still(options)
  if (!workspace.store.root) {
    workspace.close()
    throw new Error('This document holds no page to edit')
  }
  return workspace
}

function placeOf(std: BlockStdScope, host: HTMLElement, mounted: () => boolean): Pick<NoteEditor, 'place' | 'typeAt'> {
  return {
    place: () => (mounted() ? placeNow(std, host) : undefined),
    typeAt: (place, words, focus = true) => mounted() && typeAt(std, host, place, words, focus),
  }
}

/** What runs beside the editor while it stands: the caret's keeping, and on a canvas what its bar works. */
function keeping(std: BlockStdScope, host: HTMLElement, store: Store, { canvasViewOnly }: NoteEditorOptions, parts: CanvasParts | undefined) {
  const stopCaret = keepCaret(std, store.history.undoManager)
  const canvas = parts?.canvasOf(std, host, !!canvasViewOnly)
  return { controls: canvas?.controls, stop: () => { stopCaret(); canvas?.stop() } }
}

/** `parts` is given for a canvas and for nothing else: `loadNoteEditor` sees to it. */
export function mountNoteEditor(element: HTMLElement, options: NoteEditorOptions, parts?: CanvasParts): NoteEditor {
  // The canvas draws its cards only once `Promise.withResolvers` has answered, which Chrome before 119 and Safari
  // before 17.4 do not have. The app's own stand-in for it, written for pdf.js, is what the oldest web view needs.
  installPdfPolyfills()
  // Before the editor's widgets mount: each looks for it once.
  clipboardOverHttp()
  const mode = parts ? 'edgeless' : 'page'
  const workspace = openNote(options)
  const { store } = workspace

  // The theme first, so that the rest can set a variable of it anew.
  const releaseStyles = useHeldStyles(themeStyleSheet())
  const { host, container } = frame(mode, options.dark)
  element.append(host)
  if (mode === 'page') around(container, options)

  // The host element mounts its scope when it joins the document and unmounts it when it leaves, so calling
  // either here would do it twice, and every tool would then act twice.
  const std = new BlockStdScope({ store, extensions: editorExtensions(parts, options) })
  watchPaste(std, mode)
  // After the above, so that a read-only note is asked first.
  if (still(options)) holdStill(std, host)
  render(std, host, container)

  const history = historyOf(store, host, still(options), () => mounted), held = keeping(std, host, store, options, parts)
  const drops = watchDrops(std, host, still(options) ? null : (parts?.appDropOnCanvas ?? appDropOnPage))
  const stops = [unplacedWords(options.doc, options.onUnplaced), held.stop, drops.stop]
  let mounted = true
  return {
    ...history,
    setTitle: (title) => { if (mounted) retitle(store, title) },
    ...placeOf(std, host, () => mounted),
    canvas: held.controls,
    appDrop: drops.apps,
    finish: () => writeComposed(options.doc),
    unmount() {
      if (!mounted) return
      mounted = false
      const textUndo = textUndoManagers(host, store)
      writeComposed(options.doc)
      // Removing the host is what unmounts the scope. If the caller's element has already left the document,
      // that happened then.
      host.remove()
      for (const stop of stops) stop()
      for (const manager of textUndo) manager.destroy()
      putAway(options.doc, workspace)
      releaseStyles()
    },
  }
}
