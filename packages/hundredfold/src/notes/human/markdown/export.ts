/**
 * A person's note as the Markdown file of its export: what an agent reads of it, under its title, with each picture and
 * file at the place it has beside that Markdown once unpacked. One whose bytes are gone is named, and whatever the text
 * cannot show is said to be left out. The document is only read.
 */
import type * as Y from "yjs"
import { namer } from "./export-names.js"
import { addressOf, blocksOf, childIds, flavourOf, type FileAddresses, pageNotes, sourceOf, type YBlock } from "./note.js"
import { readNote, titleOf } from "./read.js"
import { type Block, type Delta, plain } from "./types.js"
import { write } from "./write.js"

/** A file the note's folder holds whole. */
export interface ExportFile {
  source: string
  name: string
  type: string
}

export interface Exported {
  markdown: string
  /** The files the note has now, and where each goes beside the Markdown. */
  files: Array<{ source: string; path: string }>
}

/** What the caller knows of the note that its files do not say. */
export interface Told {
  /** The name of each file the note has had, by source, for one that is gone. */
  names?: Readonly<Record<string, string>>
  /** There is something on the canvas, whose layout no text has. */
  canvas?: boolean
  /** It holds a block of a kind the text cannot show as it is. */
  omitted?: boolean
}

const MISSING = "missing:"
const CANVAS_FILES = "Pictures and files on the canvas"
const NO_LAYOUT = "The layout of the canvas is not drawn here."
const NOT_SHOWN = "Some blocks cannot be shown here."
const NO_FILE = " (missing file)"

type Names = NonNullable<Told["names"]>

const isFileBlock = (block: YBlock): boolean => ["affine:image", "affine:attachment"].includes(flavourOf(block))

/** Where each file the note's blocks name goes: a picture among the pictures, whatever else among the files. */
function placed(doc: Y.Doc, files: readonly ExportFile[]): Map<string, string> {
  const held = new Map(files.map((file) => [file.source, file]))
  const used = [...blocksOf(doc).values()].filter(isFileBlock)
  const pictured = new Set(used.filter((block) => flavourOf(block) === "affine:image").map(sourceOf))
  const name = namer()
  const paths = new Map<string, string>()
  for (const source of used.map(sourceOf)) {
    const file = held.get(source)
    if (file && !paths.has(source)) paths.set(source, name(pictured.has(source) ? "pictures" : "files", file.name, file.type))
  }
  return paths
}

const paragraph = (text: Delta, children: Block[] = []): Block => ({ kind: "paragraph", type: "text", text, children })

/** What a picture or file is called: by its block, or else, where its bytes are gone, as it was stored. */
const calledBy = (block: Block & { kind: "image" | "file" }, gone: string | undefined, names: Names): string | undefined =>
  (block.kind === "image" ? block.caption : block.name) || (gone !== undefined && Object.hasOwn(names, gone) ? names[gone] : "")

/** A picture stays a picture. A file becomes a link, which opens it, and one that is not there is named. */
function fileBlock(block: Block & { kind: "image" | "file" }, names: Names): Block {
  const address = block.address.replace(/#file$/, "")
  const gone = address.startsWith(MISSING) ? address.slice(MISSING.length) : undefined
  const called = calledBy(block, gone, names)
  const what = block.kind === "image" ? "picture" : "file"
  if (!address || gone !== undefined) {
    return paragraph([{ insert: called ? `Missing ${what}: ${called}` : `Missing ${what}` }], block.children)
  }
  if (block.kind === "image") return { ...block, address }
  return paragraph([{ insert: called || address.split("/").at(-1)!, attributes: { link: address } }], block.children)
}

/** An address of one of the note's files, however its end was written. */
const bare = (address: string): string => address.replace(/#file$/, "").replace(/%3d/gi, "=")

interface Links {
  /** Where each of the note's files is in the zip, by the address the app has it at. */
  held: ReadonlyMap<string, string>
  /** What the address of any file of this note begins with. */
  own: string
}

/**
 * Links to the note's own files lead to the unpacked ones. One to a file that is not in the zip would lead nowhere, so its
 * words stay without it and say so, and the rest of the text is as it was.
 */
function relinked(delta: Delta, { held, own }: Links): Delta {
  return delta.flatMap((run, at): Delta => {
    const { link, ...kept } = run.attributes ?? {}
    if (link === undefined) return [run]
    const path = held.get(bare(link))
    if (path !== undefined) return [{ ...run, attributes: { ...kept, link: path } }]
    if (!link.startsWith(own)) return [run]
    const words = { ...run, attributes: kept }
    return delta[at + 1]?.attributes?.link === link ? [words] : [words, { insert: NO_FILE }]
  })
}

function rewritten(blocks: Block[], links: Links, names: Names): Block[] {
  return blocks.map((block): Block => {
    const children = rewritten(block.children, links, names)
    if (block.kind === "image" || block.kind === "file") return fileBlock({ ...block, children }, names)
    if (block.kind === "paragraph" || block.kind === "list") return { ...block, text: relinked(block.text, links), children }
    if (block.kind === "table") return { ...block, rows: block.rows.map((row) => row.map((cell) => relinked(cell, links))), children }
    return { ...block, children }
  })
}

/** The picture and file blocks that are not on the page: those in cards and straight on the canvas. */
function offPage(doc: Y.Doc): YBlock[] {
  const blocks = blocksOf(doc)
  const onPage = new Set<YBlock>()
  const walk = (block: YBlock): void => {
    onPage.add(block)
    for (const id of childIds(block)?.toArray() ?? []) {
      const child = blocks.get(id)
      if (child && !onPage.has(child)) walk(child)
    }
  }
  pageNotes(doc).forEach(walk)
  return [...blocks.values()].filter((block) => isFileBlock(block) && !onPage.has(block))
}

/**
 * The canvas block holds its words inside a code fence, where no link works, and has no line at all for a picture
 * put straight on the canvas: so what is there is linked once more under it.
 */
function canvasFiles(doc: Y.Doc, addresses: FileAddresses, names: Names): string {
  const linked = offPage(doc).map((block) => {
    const kind = flavourOf(block) === "affine:image" ? "image" as const : "file" as const
    const title = titleOf(block) ?? ""
    const base = { address: addressOf(block, addresses), children: [] }
    return fileBlock(kind === "image" ? { ...base, kind, caption: title } : { ...base, kind, name: title }, names)
  })
  if (!linked.length) return ""
  return write([{ kind: "paragraph", type: "h2", text: [{ insert: CANVAS_FILES }], children: [] }, ...linked],
    { isNoteFile: () => true }).markdown
}

export function exportNote(doc: Y.Doc, title: string, files: readonly ExportFile[], { fileAddress }: FileAddresses,
  { names = {}, canvas = false, omitted = false }: Told = {}): Exported {
  const paths = placed(doc, files)
  const addresses: FileAddresses = { fileAddress: (source) => paths.get(source) ?? `${MISSING}${source}` }
  const links: Links = { held: new Map([...paths].map(([source, path]) => [bare(fileAddress(source)), path])), own: fileAddress("") }
  const targets = new Set(paths.values())
  const { markdown } = readNote(doc, addresses, {
    blocks: (blocks) => rewritten(blocks, links, names),
    isLinked: (address) => targets.has(address),
  })
  const heading: Block = { kind: "paragraph", type: "h1", text: [{ insert: title }], children: [] }
  const top = plain(heading.text).trim() ? write([heading]).markdown : ""
  const leftOut = [canvas ? NO_LAYOUT : "", omitted ? NOT_SHOWN : ""]
  return {
    markdown: `${[top, ...leftOut, markdown, canvasFiles(doc, addresses, names)].filter(Boolean).join("\n\n")}\n`,
    files: [...paths].map(([source, path]) => ({ source, path })),
  }
}
