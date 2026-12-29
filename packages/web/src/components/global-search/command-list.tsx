import { Fragment } from "react"
import { formatKeybinding } from "@/lib/commands"
import type { CommandRow } from "./command-rows"

/* The command list. Every row reads "Category: Title" with the typed letters
 * marked, and its key binding sits at the right edge, as in VS Code. It wears the
 * result row's shape on purpose: ↑↓ and ⏎ mean what they meant a keystroke ago. */

const GROUP_HEAD = "px-2.5 pt-3 pb-1 text-[length:var(--text-caption1)] font-semibold text-[var(--text-tertiary)]"
const ROW = "flex min-h-[36px] cursor-default items-center gap-3 rounded-[var(--radius-md)] px-2.5 py-1.5"
const KEYS = "flex-none rounded bg-[var(--fill-tertiary)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-tertiary)]"

/** The label with the matched characters wrapped in marks. Runs of adjacent
 *  matches share one mark. */
function Highlighted({ label, positions }: { label: string; positions: number[] }) {
  if (positions.length === 0) return <>{label}</>
  const marked = new Set(positions)
  const parts: { text: string; hit: boolean }[] = []
  for (let index = 0; index < label.length; index += 1) {
    const hit = marked.has(index)
    const last = parts[parts.length - 1]
    if (last && last.hit === hit) last.text += label[index]
    else parts.push({ text: label[index], hit })
  }
  return (
    <>
      {parts.map((part, index) => part.hit
        ? <mark key={index} className="rounded bg-[var(--accent-fill)] px-0.5 text-[var(--accent-soft-foreground)]">{part.text}</mark>
        : <Fragment key={index}>{part.text}</Fragment>)}
    </>
  )
}

export interface CommandListProps {
  rows: readonly CommandRow[]
  selectedIndex: number
  onSelect: (index: number) => void
  onPick: (row: CommandRow) => void
}

export function CommandList({ rows, selectedIndex, onSelect, onPick }: CommandListProps) {
  if (rows.length === 0) {
    return (
      <p className="px-2.5 pt-4 text-[13.5px] text-[var(--text-tertiary)]" data-testid="command-list-empty">
        No command by that name
      </p>
    )
  }
  return (
    <div role="listbox" aria-label="Commands" className="flex flex-col">
      {rows.map((row, index) => {
        const selected = index === selectedIndex
        const binding = row.command.keybindings[0]
        const allBindings = row.command.keybindings.map(kb => formatKeybinding(kb)).join(", ")
        return (
          <Fragment key={row.id}>
            {(index === 0 || rows[index - 1].group !== row.group) && (
              <div className={GROUP_HEAD} role="presentation" data-testid="command-group">{row.group}</div>
            )}
            <div
              role="option"
              aria-selected={selected}
              data-testid={`command-row-${row.id}`}
              onPointerMove={() => onSelect(index)}
              onClick={() => onPick(row)}
              className={`${ROW} ${selected ? "bg-[var(--fill-primary)]" : "hover:bg-[var(--fill-secondary)]"}`}
            >
              <span className="min-w-0 flex-1 truncate text-[14px] tracking-[-0.005em] text-[var(--text-primary)]">
                <Highlighted label={row.label} positions={row.positions} />
              </span>
              {binding && (
                <kbd data-testid={`command-keys-${row.id}`} title={allBindings} className={KEYS} style={{ fontFamily: "inherit" }}>
                  {formatKeybinding(binding)}
                </kbd>
              )}
            </div>
          </Fragment>
        )
      })}
    </div>
  )
}
