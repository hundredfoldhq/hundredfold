// Going back to an earlier version takes everybody's later changes with it, so it says so and is asked about first.
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { versionTime } from "./undo-changes"

interface RestoreDialogProps {
  /** When the version is from. */
  at: string
  open: boolean
  /** How the restore can be taken back from where this is asked. */
  takeBack: string
  onClose(): void
  onRestore(): void
}

export function RestoreDialog({ at, open, takeBack, onClose, onRestore }: RestoreDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent>
        <DialogTitle>Restore the note as it was at {versionTime(at)}?</DialogTitle>
        <p className="m-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          Everything written since {versionTime(at)}, by everybody, is taken out of the note. {takeBack}
        </p>
        <DialogFooter>
          <Button autoFocus variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="secondary" onClick={() => { onClose(); onRestore() }}>Restore</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
