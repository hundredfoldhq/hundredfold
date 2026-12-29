/* The entry's words, in "New entry" and in an edit alike. */
import { useId, useLayoutEffect, useRef } from "react"
import { Textarea } from "@/components/ui/textarea"

/** The gateway's limit, in characters. */
const MAX_TEXT = 4000

export const KINDS = [{ value: "fact", label: "Fact" }, { value: "log", label: "Log" }]

/** What stops the words being saved, or null. */
export function textProblem(text: string): string | null {
  if (!text.trim()) return "Write something to remember."
  return [...text].length > MAX_TEXT ? "That is over 4,000 characters." : null
}

/** `late` says the field came some time after it was asked for, when the focus may be in use elsewhere. */
export function TextField({ label, text, onText, late }: { label: string; text: string; onText: (next: string) => void; late: boolean }) {
  const id = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (!late || document.activeElement === document.body) box.current?.focus()
  }, [late])
  const length = [...text].length
  const over = length > MAX_TEXT
  return (
    <div className="mem-fld">
      <label htmlFor={id}>{label}</label>
      <Textarea
        id={id} ref={box} rows={5} value={text} aria-invalid={over || undefined} aria-describedby={`${id}-hint`} onChange={(event) => onText(event.target.value)}
        // A browser leaves a field alone that is partly in view, which in a short window is half of it.
        onFocus={(event) => event.currentTarget.scrollIntoView?.({ block: "nearest" })}
      />
      <p id={`${id}-hint`} className="mem-fld__h">
        <span>One fact per entry.</span>
        <span className={over ? "mem-over" : undefined}>{length.toLocaleString("en-GB")} / 4,000</span>
      </p>
    </div>
  )
}
