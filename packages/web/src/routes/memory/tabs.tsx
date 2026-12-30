/* The page's sections. */
import { MEMORY_TABS, type MemoryTab } from "./use-memory-address"

const LABEL: Record<MemoryTab, string> = { entries: "Entries", pinned: "Pinned", archive: "Archive", activity: "Activity" }

export function MemoryTabs({ tab, onTab }: { tab: MemoryTab; onTab: (next: MemoryTab) => void }) {
  return (
    <nav className="mem-tabs" aria-label="Memory sections">
      {MEMORY_TABS.map((each) => (
        <button key={each} type="button" className="mem-tab" aria-current={each === tab ? "page" : undefined} onClick={() => onTab(each)}>{LABEL[each]}</button>
      ))}
    </nav>
  )
}
