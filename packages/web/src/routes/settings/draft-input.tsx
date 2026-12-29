import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { FieldNote, FieldRefusal, SettingsInput } from "./shared"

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

/** The text being typed, and the handing of it over: once, and only if `refusal` has nothing against it. */
export function useDraft(onCommit: (text: string) => void, refusal?: (text: string) => string | null) {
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

  const type = (text: string) => {
    typed.current = text
    setDraft(text)
  }
  return { draft, type, commit }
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
  emptyNote,
}: {
  value: string
  onCommit: (text: string) => void
  placeholder?: string
  refusal?: (text: string) => string | null
  /** Said under the field while it is empty. */
  emptyNote?: string
}) {
  const { draft, type, commit } = useDraft(onCommit, refusal)
  const objection = draft === null ? null : refusal?.(draft)
  const note = (draft ?? value) === "" ? emptyNote : undefined

  return (
    <>
      <SettingsInput
        value={draft ?? value}
        placeholder={placeholder}
        onChange={type}
        onBlur={commit}
        onEnter={commit}
      />
      {objection ? <FieldRefusal>{objection}</FieldRefusal> : note && <FieldNote>{note}</FieldNote>}
    </>
  )
}

/** What an empty allow list means: it differs from one connector to the next. */
export const EMPTY_ALLOW_LIST = {
  anyone: "Empty: anyone can message this bot.",
  discord: "Empty: anyone can message this bot, unless Guild ID or Channel ID limits it.",
  selfOnly: "Empty: only your own note-to-self chat can message this bot.",
}

/** A comma-separated allow list of names. Only an emptied field saves an empty list: blanks or commas alone are a slip. */
export function ListInput({
  value,
  onCommit,
  placeholder,
  emptyNote,
}: {
  value: string | Array<string | number> | undefined
  onCommit: (list: string[]) => void
  placeholder: string
  emptyNote: string
}) {
  return (
    <DraftInput
      value={listText(value)}
      refusal={(text) => (text !== "" && parseList(text).length === 0 ? "Not saved: empty the field to clear the list." : null)}
      onCommit={(text) => onCommit(parseList(text))}
      placeholder={placeholder}
      emptyNote={emptyNote}
    />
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
