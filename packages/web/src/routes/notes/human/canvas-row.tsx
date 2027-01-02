// The row a page ends with where its canvas has cards of its own (contracts/screens.md, "The canvas"). It opens the canvas.
import { useCallback, useSyncExternalStore } from "react"
import type * as Y from "yjs"
import { Shapes } from "@/components/ui/icon"

const WORDS = 40

type Blocks = Y.Map<Y.Map<unknown>>

/** The first words written in a block or anything in it. */
function firstWords(blocks: Blocks, id: string): string {
  const block = blocks.get(id)
  const own = String((block?.get("prop:text") as Y.Text | undefined) ?? "").trim()
  if (own) return own.length > WORDS ? `${own.slice(0, WORDS).trimEnd()}…` : own
  for (const child of (block?.get("sys:children") as Y.Array<string> | undefined) ?? []) {
    const words = firstWords(blocks, child)
    if (words) return words
  }
  return ""
}

/** The first words of each card that is on the canvas alone; an empty one has none. */
export function canvasCards(doc: Y.Doc): string[] {
  const blocks = doc.getMap("blocks") as Blocks
  return [...blocks.entries()]
    .filter(([, block]) => block.get("sys:flavour") === "affine:note" && block.get("prop:displayMode") === "edgeless")
    .map(([id]) => firstWords(blocks, id))
}

function useCanvasCards(doc: Y.Doc): string[] {
  const subscribe = useCallback((changed: () => void) => {
    doc.on("update", changed)
    return () => doc.off("update", changed)
  }, [doc])
  // As a string, so that a change elsewhere in the note draws nothing anew.
  return JSON.parse(useSyncExternalStore(subscribe, () => JSON.stringify(canvasCards(doc)))) as string[]
}

export function CanvasRow({ doc, onOpen }: { doc: Y.Doc; onOpen(): void }) {
  const cards = useCanvasCards(doc)
  if (!cards.length) return null
  const words = cards.filter(Boolean).join(" · ")
  return (
    <button type="button" data-note-canvas-row onClick={onOpen} className="ml-[9px] flex min-h-11 w-[calc(100%-9px)] cursor-pointer items-center gap-2 border-0 border-t border-solid border-[var(--separator)] bg-transparent p-0 text-left text-[length:var(--text-footnote)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
      <Shapes size={16} aria-hidden className="shrink-0" />
      <span className="shrink-0 font-[var(--weight-medium)]">On the canvas</span>
      {/* Inline, over a rule of the editor's page that stretches it. */}
      <span className="min-w-0 truncate text-[var(--text-tertiary)]" style={{ alignSelf: "center" }}>{words}</span>
    </button>
  )
}
