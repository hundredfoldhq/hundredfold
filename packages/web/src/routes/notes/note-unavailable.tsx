import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { FileText, PanelLeft } from "@/components/ui/icon"

/** A tab's plain page where there is no note to draw: while it loads, or with the reason it cannot be shown. */
export function NoteUnavailable({ children, action, onShowList }: { children: ReactNode; action?: ReactNode; onShowList?: () => void }) {
  return (
    <section className="flex h-full min-w-0 flex-1 items-center justify-center bg-[var(--bg)] px-8 text-center">
      <div className="flex max-w-xs flex-col items-center gap-3 text-[var(--text-secondary)]">
        <span className="flex size-12 items-center justify-center rounded-full bg-[var(--fill-tertiary)]">
          <FileText size={22} aria-hidden />
        </span>
        <p role="status" className="text-pretty text-[length:var(--text-footnote)]">{children}</p>
        {action}
        {onShowList && (
          <Button variant="secondary" onClick={onShowList}>
            <PanelLeft size={17} aria-hidden />
            Show the note list
          </Button>
        )}
      </div>
    </section>
  )
}
