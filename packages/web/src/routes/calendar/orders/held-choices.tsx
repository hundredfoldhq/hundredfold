import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { InlineMessage } from "@/components/ui/inline-message"
import { endTitle, goAhead, waitFor, type AfterOrderWire, type OrderDraft } from "@/lib/orders"
import { PickerPopover, PickerSheet } from "@/routes/todos/pickers/picker-shell"
import { EarlierList } from "./earlier-list"

/* What a person is asked of a held Todo or repeat (FR-033). It knows nothing of the page it is on: the page says what
 * applying a choice does, and what dropping the later one is called there. */

export interface HeldChoicesProps {
  /** The orders that hold it (`heldBy`), at least one. */
  held: readonly AfterOrderWire[]
  later: "todo" | "series"
  /** It, and whatever else cannot be waited for. */
  exclude: ReadonlySet<string>
  sheet: boolean
  /** Rejects with why it was refused, which is said here with what was typed left as it was. */
  apply: (drafts: OrderDraft[]) => void | Promise<unknown>
  /** "Cancel this one too", or "End the repeat"; absent for who may not. `blocked` says why it cannot be done yet. */
  drop?: { label: string; run: () => void; blocked?: string }
}

function question(held: readonly AfterOrderWire[], later: HeldChoicesProps["later"]): string {
  const names = [...new Set(held.map((entry) => (entry.earlier ? `“${endTitle(entry.earlier)}”` : endTitle(null))))]
  const said = names.join(" and ")
  const cancelled = `${said.charAt(0).toUpperCase()}${said.slice(1)} ${names.length === 1 ? "was" : "were"} cancelled`
  return later === "series" ? `${cancelled}, so none of its days get time until you choose.` : `${cancelled}, so this is waiting for your choice.`
}

function useApply(apply: HeldChoicesProps["apply"]) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const run = async (drafts: OrderDraft[]) => {
    setState({ busy: true, error: null })
    try {
      await apply(drafts)
      setState({ busy: false, error: null })
      return true
    } catch (cause) {
      setState({ busy: false, error: cause instanceof Error ? cause.message : "Couldn't save that change" })
      return false
    }
  }
  return { ...state, run }
}

export function HeldChoices({ held, later, exclude, sheet, apply, drop }: HeldChoicesProps) {
  const [picking, setPicking] = useState(false)
  const waitButton = useRef<HTMLButtonElement>(null)
  const { busy, error, run } = useApply(apply)
  const close = () => {
    setPicking(false)
    waitButton.current?.focus({ preventScroll: true })
  }
  const Shell = sheet ? PickerSheet : PickerPopover
  const skip = new Set([...exclude, ...held.flatMap((entry) => entry.earlier?.id ?? [])])
  return (
    <div role="group" aria-label="Waiting for your choice" data-testid="order-held" className="my-1.5 flex flex-col gap-2 rounded-[var(--radius-lg)] bg-[var(--fill-tertiary)] p-3">
      <p className="text-[12.5px] leading-snug text-[var(--text-primary)]">{question(held, later)}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" disabled={busy} onClick={() => void run(goAhead(held))}>Go ahead anyway</Button>
        <div className="relative">
          <Button ref={waitButton} type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" disabled={busy} aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            Wait for another Todo
          </Button>
          {picking && (
            <Shell title="Wait for another Todo" label="Wait for another Todo" role="dialog" autoFocusFirst={false} onClose={close} testId="order-wait-picker">
              <EarlierList repeats={[]} exclude={skip} sheet={sheet} onPick={(end) => void run(waitFor(held, end)).then((saved) => { if (saved) close() })} />
              {error && <InlineMessage level="warning" role="alert" className="px-2.5 pb-1 text-[12px]">{error}</InlineMessage>}
            </Shell>
          )}
        </div>
        {drop && <Button type="button" size="sm" variant="destructive-soft" className="pointer-coarse:min-h-11" disabled={busy || !!drop.blocked} onClick={drop.run}>{drop.label}</Button>}
      </div>
      {drop?.blocked && <p className="text-[12px] text-[var(--text-tertiary)]">{drop.blocked}</p>}
      {error && !picking && <InlineMessage level="warning" role="alert" className="text-[12px]">{error}</InlineMessage>}
    </div>
  )
}
