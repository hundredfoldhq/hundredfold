import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { FieldRefusal, SettingsInput } from "./shared"

/** Closing or reloading the tab runs no cleanup, so the browser has to ask. */
function useAskBeforeClosing(unwritten: boolean) {
  useEffect(() => {
    if (!unwritten) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unwritten])
}

/**
 * A field whose value means something only once it is finished: a list, or an ID.
 * It holds what is being typed and hands it over when the reader presses Enter,
 * leaves the field or leaves the page. Written per keystroke, a list loses each
 * comma as it is typed, and half an ID is saved as though it were the whole one.
 * Text that `refusal` objects to is kept in the field, with the reason, and not written.
 */
export function DraftInput({
  value,
  onCommit,
  placeholder,
  refusal,
}: {
  value: string
  onCommit: (text: string) => void
  placeholder?: string
  refusal?: (text: string) => string | null
}) {
  const [draft, setDraft] = useState<string | null>(null)
  /** The same text, for a field that goes before it can render again. */
  const typed = useRef<string | null>(null)
  const commitRef = useRef(onCommit)

  function commit() {
    const text = typed.current
    if (text === null || refusal?.(text)) return
    typed.current = null
    setDraft(null)
    commitRef.current(text)
  }

  useLayoutEffect(() => {
    commitRef.current = onCommit
  })

  // A layout effect, so it runs before the page's own cleanup sends what is queued.
  useLayoutEffect(() => () => commit(), [])

  useAskBeforeClosing(draft !== null)
  const objection = draft === null ? null : refusal?.(draft)

  return (
    <>
      <SettingsInput
        value={draft ?? value}
        placeholder={placeholder}
        onChange={(text) => {
          typed.current = text
          setDraft(text)
        }}
        onBlur={commit}
        onEnter={commit}
      />
      {objection && <FieldRefusal>{objection}</FieldRefusal>}
    </>
  )
}

/** A stored list as its field shows it; config.yaml may also hold a single string. */
export function listText(list: string | Array<string | number> | undefined): string {
  return Array.isArray(list) ? list.join(", ") : list ?? ""
}

/** The entries of a comma-separated field. An emptied field is an empty list, which
 *  the gateway writes; a key left out of the save would keep the stored list. */
export function parseList(text: string): string[] {
  return text.split(",").map((entry) => entry.trim()).filter(Boolean)
}
