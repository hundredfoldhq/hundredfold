/**
 * The MIT `@blocksuite/store` package as the editor runs it, for tests. It publishes TypeScript sources that
 * expect older class-field rules, so it is bundled with those rules before being loaded.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build } from "esbuild"
import type * as Y from "yjs"

export interface Text {
  length: number
  insert(content: string, index: number, attributes?: Record<string, unknown>): void
  delete(index: number, length: number): void
  format(index: number, length: number, attributes: Record<string, unknown>): void
  split(index: number, length?: number): Text
  join(other: Text): void
  clone(): Text
  applyDelta(delta: ({ retain: number } | { delete: number } | { insert: string })[]): void
}

export interface Model {
  id: string
  flavour: string
  text?: Text
  props: { type?: string; checked?: boolean }
  children: Model[]
}

export interface Store {
  spaceDoc: Y.Doc
  addBlock(flavour: string, props?: object, parent?: Model | string | null, index?: number): string
  deleteBlock(model: Model, options?: { bringChildrenTo?: Model; deleteChildren?: boolean }): void
  moveBlocks(models: Model[], parent: Model, sibling?: Model | null, before?: boolean): void
  updateBlock(model: Model, props: object): void
  transact(work: () => void): void
  /** The editor's own undo. */
  undo(): void
  captureSync(): void
  history: { undoManager: Y.UndoManager }
  getBlock(id: string): { model: Model } | undefined
  getParent(model: Model): Model | null
  /** Ends the workspace, which otherwise keeps a timer and everything in it. */
  close(): void
}

export interface BlockSuite {
  createStore(): Store
  text(content: string): Text
}

const PARENTS = ["affine:note", "affine:paragraph", "affine:list"]

/** The part of the package used here. Its own types do not check under this tsconfig, so it is described. */
interface Library {
  defineBlockSchema(schema: {
    flavour: string
    props: (internal: { Text: () => unknown }) => object
    metadata: { version: number; role: string; parent?: string[] }
  }): unknown
  TestWorkspace: new (options: { id: string }) => Workspace
  Text: new (content: string) => unknown
}

interface Workspace {
  meta: { initialize(): void }
  doc: Y.Doc
  createDoc(id: string): {
    spaceDoc: Y.Doc
    load(): void
    getStore(options: { extensions: unknown[] }): Omit<Store, "close"> & {
      schema: { register(schemas: unknown[]): void }
      dispose(): void
    }
  }
}

function schemas({ defineBlockSchema }: Library): unknown[] {
  const content = (flavour: string, props: Parameters<Library["defineBlockSchema"]>[0]["props"]) =>
    defineBlockSchema({
      flavour,
      props,
      metadata: { version: 1, role: "content", parent: PARENTS },
    })
  return [
    defineBlockSchema({ flavour: "affine:page", props: () => ({}), metadata: { version: 1, role: "root" } }),
    defineBlockSchema({
      flavour: "affine:note",
      props: () => ({}),
      metadata: { version: 1, role: "hub", parent: ["affine:page"] },
    }),
    content("affine:paragraph", (p) => ({ type: "text", text: p.Text(), collapsed: false })),
    content("affine:code", (p) => ({ text: p.Text(), language: null })),
    content("affine:list", (p) => ({ type: "bulleted", text: p.Text(), checked: false })),
    content("affine:divider", () => ({})),
  ]
}

function wrap(library: Library): BlockSuite {
  const blocks = schemas(library)
  let docs = 0
  return {
    createStore() {
      const workspace = new library.TestWorkspace({ id: `workspace-${++docs}` })
      workspace.meta.initialize()
      const doc = workspace.createDoc("note")
      doc.load()
      const store = doc.getStore({ extensions: [] })
      store.schema.register(blocks)
      return Object.assign(store, {
        close: () => {
          store.dispose()
          doc.spaceDoc.destroy()
          workspace.doc.destroy()
        },
      })
    },
    text: (content) => new library.Text(content) as Text,
  }
}

export async function loadBlockSuite(): Promise<BlockSuite> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..")
  // Inside the package, so that the bundle's `import "yjs"` is the one copy the code under test uses.
  const folder = path.join(root, "node_modules/.cache", `notes-blocksuite-${process.pid}-${Date.now()}`)
  const outfile = path.join(folder, "store.mjs")
  await build({
    stdin: {
      contents: `export * from "@blocksuite/store"; export { TestWorkspace } from "@blocksuite/store/test"`,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    external: ["yjs"],
    logLevel: "error",
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: false, experimentalDecorators: true } },
  })
  try {
    return wrap(await import(pathToFileURL(outfile).href))
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}
