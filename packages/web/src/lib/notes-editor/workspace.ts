/**
 * The editor works inside a "workspace" of documents. Ours holds one: the Yjs document it is given, which is the
 * note. The caller owns that document and it outlives the editor; everything else here is made for one mount
 * and dropped with it.
 */
import { MemoryBlobSource, BlobEngine, type BlobSource } from '@blocksuite/affine/sync'
import {
  AwarenessStore,
  nanoid,
  StoreContainer,
  type Doc,
  type DocMeta,
  type DocsPropertiesMeta,
  type ExtensionType,
  type GetStoreOptions,
  type Workspace,
  type WorkspaceMeta,
} from '@blocksuite/affine/store'
import { NoopLogger } from '@blocksuite/affine/global/utils'
import { Subject } from 'rxjs'
import { Awareness } from 'y-protocols/awareness.js'
import * as Y from 'yjs'

const NOTE_ID = 'note'

/** Pictures and files stay in memory, with the document they belong to, until the gateway stores them. */
const heldFiles = new WeakMap<Y.Doc, MemoryBlobSource>()

function filesOf(note: Y.Doc): MemoryBlobSource {
  let files = heldFiles.get(note)
  if (!files) heldFiles.set(note, (files = new MemoryBlobSource()))
  return files
}

function singleDocMeta(): WorkspaceMeta {
  const meta: DocMeta = { id: NOTE_ID, title: '', tags: [], createDate: Date.now() }
  let properties: DocsPropertiesMeta = {}
  return {
    get docMetas() {
      return [meta]
    },
    get properties() {
      return properties
    },
    get docs() {
      return [meta]
    },
    getDocMeta: (id) => (id === NOTE_ID ? meta : undefined),
    setDocMeta: (id, props) => {
      if (id === NOTE_ID) Object.assign(meta, props)
    },
    addDocMeta: () => {},
    removeDocMeta: () => {},
    setProperties: (next) => {
      properties = next
    },
    initialize: () => {},
    docMetaAdded: new Subject(),
    docMetaRemoved: new Subject(),
    docMetaUpdated: new Subject(),
  }
}

/** The workspace round the one document. `docs` is filled by the caller, which needs the workspace to make it. */
function noteWorkspace(root: Y.Doc, blobSync: BlobEngine, docs: Map<string, Doc>): Workspace {
  return {
    id: NOTE_ID,
    meta: singleDocMeta(),
    idGenerator: nanoid,
    blobSync,
    slots: { docListUpdated: new Subject<void>() },
    get doc() {
      return root
    },
    get docs() {
      return docs
    },
    createDoc: () => {
      throw new Error('A note editor holds one document')
    },
    getDoc: (id) => docs.get(id) ?? null,
    removeDoc: () => {},
    dispose: () => {},
  }
}

interface DocParts {
  note: Y.Doc
  workspace: Workspace
  awarenessStore: AwarenessStore
  storeExtensions: ExtensionType[]
}

/** The note as the editor knows a document. It is already loaded: the caller's document holds what it holds. */
function noteDoc({ note, workspace, awarenessStore, storeExtensions }: DocParts): Doc {
  const doc: Doc = {
    id: NOTE_ID,
    get meta() {
      return workspace.meta.getDocMeta(NOTE_ID)
    },
    ready: true,
    loaded: true,
    awarenessStore,
    workspace,
    get rootDoc() {
      return workspace.doc
    },
    spaceDoc: note,
    yBlocks: note.getMap('blocks') as Doc['yBlocks'],
    load: (init) => init?.(),
    getStore: (options: GetStoreOptions = {}) =>
      container.getStore({ ...options, id: options.id ?? note.guid, extensions: [...storeExtensions, ...(options.extensions ?? [])] }),
    removeStore: (options) => container.removeStore(options),
    remove: () => {},
    clear: () => {},
    dispose: () => {},
  }
  const container = new StoreContainer(doc)
  return doc
}

export function openWorkspace(note: Y.Doc, storeExtensions: ExtensionType[], files: BlobSource = filesOf(note)) {
  const root = new Y.Doc()
  // Who else is here. It is given a document of its own with the note's client id, because it listens on its
  // document and `destroy` does not stop that: on the note itself, every mount would leave a listener behind.
  const presence = new Y.Doc()
  presence.clientID = note.clientID
  const awareness = new Awareness(presence)
  const awarenessStore = new AwarenessStore(awareness)
  const blobSync = new BlobEngine(files, [], new NoopLogger())

  const docs = new Map<string, Doc>()
  const workspace = noteWorkspace(root, blobSync, docs)
  const doc = noteDoc({ note, workspace, awarenessStore, storeExtensions })
  docs.set(NOTE_ID, doc)
  const store = doc.getStore()
  // Without this nothing hears of the history, and the undo keys do nothing. Loading the whole store would also start
  // what writes into a note on its own, and what listens for other people's carets.
  store.history.loaded()

  return {
    store,
    close() {
      // The store keeps an undo manager and an observer on the note, and its own `dispose` leaves the first.
      store.history.undoManager.destroy()
      store.dispose()
      // Destroying the awareness also stops its timer and tells anybody listening that this page has left.
      awarenessStore.destroy()
      presence.destroy()
      blobSync.stop()
      root.destroy()
    },
  }
}
