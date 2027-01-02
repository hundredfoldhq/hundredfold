/* The phone's way back from a Todo, on its own so that a screen can draw it before the Todo page has loaded. */
import { ChevronLeft } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"

export const PHONE_CRUMB_ROW = "flex min-h-[52px] items-center gap-2 px-3.5 pb-2 pt-[calc(10px+var(--safe-top,0px))]"

export function CrumbBack({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="task-crumb-back"
      onClick={onBack}
      className="-ml-2 min-h-11 flex-none gap-0.5 px-2 text-[15px] text-[var(--accent)]"
    >
      <ChevronLeft size={20} aria-hidden />
      {label}
    </Button>
  )
}
