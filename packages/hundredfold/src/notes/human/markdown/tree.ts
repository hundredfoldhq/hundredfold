/** Where each block is in a stored note, kept up to date as blocks are put in, moved and taken out. */
import type * as Y from "yjs"
import { blocksOf, childIds, type YBlock } from "./note.js"

export class Tree {
  private readonly parents = new Map<string, string>()
  /** Under each block, where one was last put in: the next is nearly always placed by it. */
  private readonly lately = new Map<string, number>()

  constructor(readonly doc: Y.Doc) {
    for (const [id, block] of blocksOf(doc)) for (const child of childIds(block)?.toArray() ?? []) this.parents.set(child, id)
  }

  block(id: string): YBlock | undefined {
    return blocksOf(this.doc).get(id)
  }

  parentOf(id: string): string | undefined {
    return this.parents.get(id)
  }

  /** Looks where it is likely to be first, since going through every child for each block placed is slow. */
  private indexIn(parent: string, id: string): number {
    const children = childIds(this.block(parent)!)
    const likely = this.lately.get(parent) ?? 0
    if (likely < children.length && children.get(likely) === id) return likely
    if (children.length && children.get(children.length - 1) === id) return children.length - 1
    return children.toArray().indexOf(id)
  }

  /** Learns where a block that was put in without it is. */
  adopt(id: string): void {
    for (const [parent, block] of blocksOf(this.doc)) {
      if (childIds(block)?.toArray().includes(id)) this.parents.set(id, parent)
    }
  }

  detach(id: string): void {
    const parent = this.parents.get(id)
    if (parent === undefined) return
    const at = this.indexIn(parent, id)
    if (at >= 0) childIds(this.block(parent)!).delete(at, 1)
    this.parents.delete(id)
  }

  /** Whether `id` is `under` or holds it. */
  holds(id: string, under: string): boolean {
    for (let at: string | undefined = under; at !== undefined; at = this.parents.get(at)) if (at === id) return true
    return false
  }

  insert(id: string, parent: string, at: number): void {
    childIds(this.block(parent)!).insert(at, [id])
    this.parents.set(id, parent)
    this.lately.set(parent, at)
  }

  push(id: string, parent: string): void {
    this.insert(id, parent, childIds(this.block(parent)!).length)
  }

  /** Puts `id` beside `anchor`: just after it, or just before. */
  beside(id: string, anchor: string, side: "after" | "before"): void {
    const parent = this.parents.get(anchor)!
    this.insert(id, parent, this.indexIn(parent, anchor) + (side === "after" ? 1 : 0))
  }

  /** Takes a block out for good. What it still holds takes its place. */
  remove(id: string): void {
    const block = this.block(id)
    if (!block) return
    for (const child of childIds(block).toArray().reverse()) {
      this.detach(child)
      this.beside(child, id, "after")
    }
    this.detach(id)
    blocksOf(this.doc).delete(id)
  }
}
