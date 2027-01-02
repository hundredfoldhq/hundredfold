/* How an entry stands, always in words: the bars and the icons only repeat them. */
import { Archive, Pin } from "@/components/ui/icon"
import type { MemoryEntryWire } from "@/lib/memory-api"
import { archivedWords, strengthWords } from "./labels"

export function StrengthBars({ bars }: { bars: 1 | 2 | 3 }) {
  return <span className="mem-bars" data-bars={bars} aria-hidden><i /><i /><i /></span>
}

export function StateMark({ entry }: { entry: Pick<MemoryEntryWire, "strength" | "pinned" | "archivedAt" | "archivedReason"> }) {
  if (entry.archivedAt) {
    return <span className="mem-str mem-str--archived"><Archive size={12} aria-hidden /><span>{archivedWords(entry)}</span></span>
  }
  if (entry.pinned) return <span className="mem-str"><Pin size={12} aria-hidden /><span>Pinned</span></span>
  const { word, bars } = strengthWords(entry.strength)
  return <span className="mem-str" data-bars={bars}><StrengthBars bars={bars} /><span>{word}</span></span>
}
