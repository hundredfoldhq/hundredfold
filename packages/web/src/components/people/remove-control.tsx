import { useState } from "react"
import { Button } from "@/components/ui/button"

/** Taking someone off a board, asked once more before it is done. */
export function RemoveControl({ name, isSelf, busy, onRemove }: { name: string; isSelf: boolean; busy: boolean; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const verb = isSelf ? "Leave" : "Remove"
  if (!confirming) {
    return (
      <div>
        <Button size="sm" variant="ghost" aria-label={`${verb} ${name}`} onClick={() => setConfirming(true)}>
          {isSelf ? "Leave board" : "Remove"}
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-footnote)]">
      <span className="text-[var(--text-secondary)]">{isSelf ? "Leave this board?" : `Remove ${name} from this board?`}</span>
      <Button size="sm" variant="destructive" disabled={busy} onClick={() => { setConfirming(false); onRemove() }}>{verb}</Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
    </div>
  )
}
