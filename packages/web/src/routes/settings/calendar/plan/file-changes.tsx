import type { ReactNode } from "react"
import { lineDiff, type DiffLine } from "@/lib/tool-summary"
import { cn } from "@/lib/utils"

/** Unchanged lines kept on each side of a change. */
const CONTEXT = 2

/** The changed lines with a little around them; a longer unchanged stretch is one gap. */
export function nearChanges(lines: readonly DiffLine[]): DiffLine[] {
  const near = lines.map((_, index) => lines.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((line) => line.sign !== " "))
  return lines.flatMap((line, index): DiffLine[] => {
    if (near[index]) return [line]
    return index === 0 || near[index - 1] ? [{ sign: "…", text: "" }] : []
  })
}

const ROW: Partial<Record<DiffLine["sign"], string>> = {
  "+": "bg-success-soft text-[var(--success-soft-foreground)]",
  "-": "bg-danger-soft text-[var(--danger-soft-foreground)]",
}
const SAID: Partial<Record<DiffLine["sign"], string>> = { "+": "added: ", "-": "removed: " }

export function ChangedLines({ before, after }: { before: string; after: string }) {
  const lines = nearChanges(lineDiff(before.split("\n"), after.split("\n")))
  return (
    <pre
      aria-label="What changed in the file"
      tabIndex={0}
      className="focus-outline m-0 max-h-64 overflow-auto rounded-[var(--radius-md)] bg-surface py-1 font-mono text-[length:var(--text-caption1)] leading-5 text-[var(--text-primary)] outline-none"
    >
      {lines.map((line, index) => (
        <span key={index} data-diff={line.sign} className={cn("flex min-w-0", ROW[line.sign])}>
          <span aria-hidden className="w-6 shrink-0 select-none text-center">{line.sign}</span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pr-2">
            <span className="sr-only">{SAID[line.sign] ?? ""}</span>
            {line.text || "​"}
          </span>
        </span>
      ))}
    </pre>
  )
}

/** Something was not written: what, and the ways on. */
export function NotWritten({ children, actions }: { children: ReactNode; actions: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col gap-[var(--space-3)]">
      <div className="flex flex-col gap-[var(--space-3)] rounded-[var(--radius-lg)] bg-warning-soft p-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]">
        {children}
      </div>
      {/* On the page's own ground: a button's soft tint loses its contrast over the notice's. */}
      <div className="flex flex-wrap gap-[var(--space-2)]">{actions}</div>
    </div>
  )
}

/** The file moved under an edit, and what changed in it. */
export function FileChanged({ before, after, children, actions }: { before: string; after: string; children: ReactNode; actions: ReactNode }) {
  return (
    <NotWritten actions={actions}>
      <p>{children}</p>
      <ChangedLines before={before} after={after} />
    </NotWritten>
  )
}
