import { useId, useState } from "react"
import { Button } from "@/components/ui/button"

/** Taking someone off a board, asked once more before it is done. Each step takes the place of the one before, so the button
 *  that held the keyboard is gone: the next one takes it. The question puts it on Cancel, so a held Enter removes nobody. */
export function RemoveControl({ name, isSelf, busy, onRemove, question }: { name: string; isSelf: boolean; busy: boolean; onRemove: () => void; question?: string }) {
  const [step, setStep] = useState<"start" | "asking" | "answered">("start")
  const questionId = useId()
  const verb = isSelf ? "Leave" : "Remove"
  if (step !== "asking") {
    return (
      <div>
        <Button size="sm" variant="ghost" autoFocus={step === "answered"} aria-label={`${verb} ${name}`} onClick={() => setStep("asking")}>
          {isSelf ? "Leave board" : "Remove"}
        </Button>
      </div>
    )
  }
  return (
    <div role="group" aria-labelledby={questionId} className="flex flex-wrap items-center gap-2 text-[length:var(--text-footnote)]">
      <span id={questionId} className="text-[var(--text-secondary)]">{isSelf ? "Leave this board?" : question ?? `Remove ${name} from this board?`}</span>
      <Button size="sm" variant="destructive" disabled={busy} onClick={() => { setStep("answered"); onRemove() }}>{verb}</Button>
      <Button size="sm" variant="ghost" autoFocus onClick={() => setStep("answered")}>Cancel</Button>
    </div>
  )
}
