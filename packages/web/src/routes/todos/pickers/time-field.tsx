import { useEffect, useId, useRef, useState } from "react"
import { ChevronDown } from "@/components/ui/icon"
import { FieldList } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { nearestChoice, readTime, timeChoices, type TimeChoice } from "./time-text"

/* The drawn time field: the browser's own looks and reads differently on every device, and cannot say 24:00. It is typed
 * into, or opened on a list of quarter hours; either way it holds `HH:MM`. */

export interface TimeFieldProps {
  value: string
  onChange: (value: string) => void
  /** An end: it may be 24:00. */
  end?: boolean
  /** The start it follows: the list begins after it, and says how long each choice makes it. */
  after?: string
  placeholder?: string
  className?: string
  /** Enter, once what was typed has been taken. */
  onEnter?: (value: string) => void
  "aria-label"?: string
  "data-testid"?: string
}

function Choices({ id, choices, active, value, onPick }: { id: string; choices: TimeChoice[]; active: number; value: string; onPick: (value: string) => void }) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector(`[id="${id}-${active}"]`)?.scrollIntoView?.({ block: "nearest" }) }, [id, active])
  return (
    <div ref={list} id={id} role="listbox" aria-label="Times" className="flex max-h-[206px] w-[150px] flex-col overflow-y-auto overscroll-contain p-1.5 text-[13px] tabular-nums">
      {choices.map((choice, index) => {
        const picked = choice.value === value
        return (
          <div
            key={choice.value}
            id={`${id}-${index}`}
            role="option"
            aria-selected={picked}
            data-active={index === active}
            // The field keeps the focus, so a press here is never a blur of it.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onPick(choice.value)}
            className={cn(
              "flex min-h-8 flex-none cursor-pointer items-center justify-between rounded-[9px] px-2.5 pointer-coarse:min-h-11",
              picked ? "bg-[var(--accent)] text-[var(--accent-foreground)]" : "text-[var(--text-primary)] hover:bg-[var(--fill-tertiary)] data-[active=true]:bg-[var(--fill-tertiary)]",
              picked && "data-[active=true]:outline data-[active=true]:outline-2 data-[active=true]:-outline-offset-2 data-[active=true]:outline-[var(--accent-foreground)]",
            )}
          >
            {choice.value}
            {choice.length && <small className={cn("text-[12px]", !picked && "text-[var(--text-secondary)]")}>{choice.length}</small>}
          </div>
        )
      })}
    </div>
  )
}

/** What is typed, until the field is left: then it reads as the time it was taken for. */
function useDraft({ value, onChange, end = false }: TimeFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? value
  const read = draft === null ? value : readTime(draft, end)
  const type = (next: string) => {
    setDraft(next)
    // What cannot be read is handed on as it is, so that a form says so and does not keep the time before it.
    onChange(readTime(next, end) ?? next)
  }
  const settle = (): string => {
    if (draft !== null && read !== null) setDraft(null)
    return read ?? text
  }
  return { text, invalid: text.trim() !== "" && read === null, type, settle, clear: () => setDraft(null) }
}

const ARROWS: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 }

/** The list under the field: which choice is the active one, and what the keys do to it. The focus never leaves the field. */
function useChoices(props: TimeFieldProps, draft: ReturnType<typeof useDraft>) {
  const { value, onChange, end = false, after, onEnter } = props
  const choices = timeChoices(after, end)
  const [active, setActive] = useState<number | null>(null)
  // Moved to by the arrows, and so what Enter takes; merely opened on, it is not.
  const moved = useRef(false)
  const show = () => { moved.current = false; setActive(nearestChoice(choices, readTime(draft.text, end) ?? value)) }
  const hide = () => setActive(null)
  const pick = (next: string) => { draft.clear(); onChange(next); hide() }
  const arrow = (step: number) => {
    if (active === null) return show()
    moved.current = true
    setActive(Math.min(choices.length - 1, Math.max(0, active + step)))
  }
  const enter = (event: React.KeyboardEvent) => {
    if (active !== null && moved.current) {
      event.preventDefault()
      return pick(choices[active]!.value)
    }
    hide()
    onEnter?.(draft.settle())
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = ARROWS[event.key]
    if (event.key === "Enter") return enter(event)
    if (!step && !(event.key === "Escape" && active !== null)) return
    event.preventDefault()
    if (step) return arrow(step)
    // Only the list closes, and not what the field is in.
    event.stopPropagation()
    hide()
  }
  return { choices, active, show, hide, pick, onKeyDown }
}

const BOX = "input input--primary relative flex h-[34px] w-full min-w-0 items-center !p-0 focus-within:outline focus-within:outline-2 focus-within:outline-[var(--accent)]"

/** What a screen reader is told of the field and its list. */
const comboProps = (id: string, active: number | null) => ({
  role: "combobox", "aria-haspopup": "listbox", "aria-autocomplete": "none", "aria-expanded": active !== null,
  ...(active === null ? {} : { "aria-controls": id, "aria-activedescendant": `${id}-${active}` }),
} as const)

export function TimeField(props: TimeFieldProps) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const draft = useDraft(props)
  const { choices, active, show, hide, pick, onKeyDown } = useChoices(props, draft)
  return (
    <div ref={box} data-slot="time-field" className={cn(BOX, props.className)}>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        aria-label={props["aria-label"]}
        aria-invalid={draft.invalid || undefined}
        {...comboProps(id, active)}
        data-testid={props["data-testid"]}
        placeholder={props.placeholder ?? "--:--"}
        value={draft.text}
        onChange={(event) => { draft.type(event.target.value); hide() }}
        onClick={() => (active === null ? show() : hide())}
        onKeyDown={onKeyDown}
        onBlur={() => { draft.settle(); hide() }}
        // No width of its own: a text input asks for twenty letters, which would push a form out of its dialog.
        className="h-full w-0 min-w-0 flex-1 bg-transparent pl-3 pr-7 text-[14px] tabular-nums outline-none"
      />
      <ChevronDown size={12} aria-hidden className="pointer-events-none absolute right-2.5 text-[var(--text-secondary)]" />
      {active !== null && <FieldList anchor={box} onClose={hide}><Choices id={id} choices={choices} active={active} value={props.value} onPick={pick} /></FieldList>}
    </div>
  )
}
