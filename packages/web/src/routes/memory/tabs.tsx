/* The page's sections. */
import { MEMORY_TABS, type MemoryTab } from "./use-memory-address"

const LABEL: Record<MemoryTab, string> = { entries: "Entries", pinned: "Pinned", review: "Review", archive: "Archive", activity: "Activity" }

export function MemoryTabs({ tab, onTab, waiting }: { tab: MemoryTab; onTab: (next: MemoryTab) => void; waiting: number }) {
  return (
    <nav className="mem-tabs" aria-label="Memory sections">
      {MEMORY_TABS.map((each) => (
        <button key={each} type="button" className="mem-tab" aria-current={each === tab ? "page" : undefined} onClick={() => onTab(each)}>
          {LABEL[each]}
          {each === "review" && waiting > 0 && <>{" "}<span className="mem-tab__n">{waiting.toLocaleString("en-GB")}<span className="sr-only"> to decide</span></span></>}
        </button>
      ))}
    </nav>
  )
}
