import { WITHHELD } from "../labels"

interface ChangeProps {
  todoId?: string
  title: string | null | undefined
  from?: string
  to: string
  why?: string | null
  withheld?: boolean
}

/** One thing that was or will be changed: its Todo, where it was and went, and why. */
export function ChangeLines({ todoId, title, from, to, why, withheld }: ChangeProps) {
  return (
    <div className="min-w-0 text-[12px] text-[var(--text-primary)]">
      <p className="truncate font-semibold">
        {todoId && <span className="font-[family-name:var(--font-code)] text-[11px] font-normal text-[var(--text-secondary)]">{todoId} </span>}
        {title}
      </p>
      <p className="tabular-nums text-[var(--text-secondary)]">
        {from && <><s>{from}</s> → </>}
        <span className="font-semibold text-[var(--text-primary)]">{to}</span>
      </p>
      {(why || withheld) && <p className="break-words"><span className="font-semibold text-[var(--text-secondary)]">Why </span>{withheld ? WITHHELD : why}</p>}
    </div>
  )
}

/** The same as a row of a group. */
export function ChangeRow(change: ChangeProps) {
  return <li className="min-w-0 rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-2 py-1"><ChangeLines {...change} /></li>
}

/** A heading with its count, and the changes under it. Nothing when there are none. */
export function ChangeGroup({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null
  return (
    <section aria-label={label}>
      <h4 className="pb-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">{label} {count}</h4>
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  )
}
