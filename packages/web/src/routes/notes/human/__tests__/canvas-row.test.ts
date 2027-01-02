import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { canvasCards } from "../canvas-row"

function block(doc: Y.Doc, id: string, flavour: string, props: Record<string, unknown> = {}, children: string[] = []) {
  const map = new Y.Map<unknown>(Object.entries({ "sys:flavour": flavour, "sys:children": Y.Array.from(children), ...props }))
  doc.getMap("blocks").set(id, map)
}

describe("the cards that are on the canvas alone", () => {
  it("names each by its first words, and leaves out the page's own", () => {
    const doc = new Y.Doc()
    block(doc, "page", "affine:note", { "prop:displayMode": "both" }, ["a"])
    block(doc, "a", "affine:paragraph", { "prop:text": new Y.Text("On the page.") })
    block(doc, "card", "affine:note", { "prop:displayMode": "edgeless" }, ["empty", "list"])
    block(doc, "empty", "affine:paragraph", { "prop:text": new Y.Text("") })
    block(doc, "list", "affine:list", { "prop:text": new Y.Text("") }, ["item"])
    block(doc, "item", "affine:list", { "prop:text": new Y.Text("Seeds to order, and a good deal more to do before spring.") })
    block(doc, "blank", "affine:note", { "prop:displayMode": "edgeless" }, [])
    expect(canvasCards(doc)).toEqual(["Seeds to order, and a good deal more to…", ""])
  })

  it("is empty for a note with none", () => {
    expect(canvasCards(new Y.Doc())).toEqual([])
  })
})
