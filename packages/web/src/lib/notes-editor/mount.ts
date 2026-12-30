/**
 * The editor itself. It is large, so this module is only ever reached through `loadNoteEditor`.
 */
import { ColorScheme } from '@blocksuite/affine/model'
import { DocModeExtension, EditorSettingExtension, ThemeExtensionIdentifier, type DocModeProvider } from '@blocksuite/affine/shared/services'
import { BlockStdScope } from '@blocksuite/affine/std'
import type { ExtensionType, Store } from '@blocksuite/affine/store'
import { signal } from '@preact/signals-core'
import { Subject } from 'rxjs'
import type * as Y from 'yjs'
import './editor.css'
import { storeExtensions, viewExtensions } from './extensions'
import { themeStyleSheet } from './theme'
import { forgetImageProxy } from './outside'
import { keepPastedAddresses } from './pasted-address'
import { holdStill } from './read-only'
import { openWorkspace } from './workspace'

export interface NoteEditorOptions {
  /** The note. It must already hold a page (see `seedNote`); the editor reads and writes it and leaves it open. */
  doc: Y.Doc
  mode: 'page' | 'canvas'
  readOnly: boolean
  dark: boolean
}

export interface NoteEditor {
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

/** The theme's variables are on the page while at least one editor is. */
let themeUsers = 0
let themeStyle: HTMLStyleElement | null = null

function useTheme(): () => void {
  if (themeUsers++ === 0) {
    themeStyle = document.createElement('style')
    themeStyle.dataset.notesEditor = 'theme'
    themeStyle.textContent = themeStyleSheet()
    document.head.append(themeStyle)
  }
  return () => {
    if (--themeUsers > 0) return
    themeStyle?.remove()
    themeStyle = null
  }
}

function editorExtensions(mode: 'page' | 'edgeless', dark: boolean): ExtensionType[] {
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
    ...viewExtensions.get(mode),
    DocModeExtension(modes),
    // The editor's own settings, all left as they are. Dragging a block by its handle fails without them.
    EditorSettingExtension({ setting$: signal({}) }),
    { setup: (di) => di.override(ThemeExtensionIdentifier, () => ({ getAppTheme: () => theme, getEdgelessTheme: () => theme })) },
  ]
}

export function mountNoteEditor(element: HTMLElement, options: NoteEditorOptions): NoteEditor {
  const mode = options.mode === 'canvas' ? 'edgeless' : 'page'
  const workspace = openWorkspace(options.doc, storeExtensions)
  const { store } = workspace
  forgetImageProxy(store)
  store.readonly = options.readOnly
  if (!store.root) {
    workspace.close()
    throw new Error('This document holds no page to edit')
  }

  const releaseTheme = useTheme()
  const host = document.createElement('div')
  host.className = 'human-note'
  host.dataset.theme = options.dark ? 'dark' : 'light'
  const viewport = document.createElement('div')
  viewport.className = mode === 'page' ? 'affine-page-viewport' : 'affine-edgeless-viewport'
  const container = document.createElement('div')
  container.className = mode === 'page' ? 'page-editor' : 'edgeless-editor-container'
  viewport.append(container)
  host.append(viewport)
  element.append(host)

  // The host element mounts its scope when it joins the document and unmounts it when it leaves, so calling
  // either here would do it twice, and every tool would then act twice.
  const std = new BlockStdScope({ store, extensions: editorExtensions(mode, options.dark) })
  if (mode === 'edgeless') keepPastedAddresses(std)
  // After the above, so that a read-only note is asked first.
  if (options.readOnly) holdStill(std, host)
  container.append(std.render())

  let mounted = true
  return {
    unmount() {
      if (!mounted) return
      mounted = false
      const textUndo = textUndoManagers(host, store)
      // Removing the host is what unmounts the scope. If the caller's element has already left the document,
      // that happened then.
      host.remove()
      for (const manager of textUndo) manager.destroy()
      workspace.close()
      releaseTheme()
    },
  }
}
