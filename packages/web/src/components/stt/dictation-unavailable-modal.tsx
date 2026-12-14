import { Link } from "react-router-dom"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/**
 * Shown when a dictation mic (Notes, Todo quick capture) is tapped while voice mode's speech engine is off or
 * not ready. Dictation has no engine of its own: it runs on the one voice mode is set up with, so the way out
 * is the voice settings. Shared by both mics. A transient notice, so it is the app's dialog.
 */

interface DictationUnavailableModalProps {
  open: boolean
  reason: string | null
  onClose: () => void
}

export function DictationUnavailableModal({ open, reason, onClose }: DictationUnavailableModalProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent showCloseButton={false} className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Dictation needs voice mode</DialogTitle>
          <DialogDescription>{reason ?? "Dictation uses voice mode's speech engine."}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Link to="/settings" onClick={onClose} className={buttonVariants()}>
            Open settings
          </Link>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
