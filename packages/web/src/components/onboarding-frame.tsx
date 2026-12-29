import { Dialog, DialogContent } from "@/components/ui/dialog"

const BOX = "w-full max-w-[520px] rounded-[var(--radius-xl)] bg-overlay shadow-overlay overflow-hidden flex flex-col max-h-[90vh]"

interface OnboardingFrameProps {
  /** Run again over a set-up instance, the wizard is a modal that can be closed. A first run has nothing behind it. */
  rerun: boolean
  /** A save is under way, so Escape waits. */
  busy: boolean
  onClose?: () => void
  children: React.ReactNode
}

/** The box the setup wizard is drawn in. */
export function OnboardingFrame({ rerun, busy, onClose, children }: OnboardingFrameProps) {
  if (!rerun) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]">
        <div className={`animate-fade-in mx-[var(--space-4)] ${BOX}`}>{children}</div>
      </div>
    )
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.() }}>
      <DialogContent
        aria-label="Setup"
        material="none"
        showCloseButton={false}
        dismissable={false}
        // The margin a narrow screen keeps is part of the width: the adapter centres the box itself.
        className={`${BOX} gap-0 p-0 max-w-[min(520px,calc(100%-2rem))] sm:max-w-[min(520px,calc(100%-2rem))]`}
        // An Escape that ends an input method's composition is not a request to close.
        onEscapeKeyDown={(event) => { if (busy || event.isComposing) event.preventDefault() }}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}
