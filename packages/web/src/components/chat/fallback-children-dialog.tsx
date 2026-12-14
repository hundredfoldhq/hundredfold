import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DIALOG_ACTION_CLASS, DIALOG_CANCEL_CLASS } from '@/components/ui/dialog-actions'

/**
 * The question a fallback change on a session with child sessions asks: just this session, or
 * every session beneath it too. A child takes its parent's fallback only when it is created,
 * so a change made later reaches the ones already running only if the operator says so.
 */
export function FallbackChildrenDialog({ open, count, onChoose, onCancel, onExited }: {
  open: boolean
  count: number
  /** `true` applies the change to the children as well. */
  onChoose: (applyToChildren: boolean) => void
  onCancel: () => void
  /** The dialog has closed and left the page, however it was answered. */
  onExited?: () => void
}) {
  const noun = count === 1 ? 'child session' : 'child sessions'
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <DialogContent onExited={onExited} className="max-w-[420px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false} role="alertdialog">
        <DialogTitle>Apply the fallback to child sessions?</DialogTitle>
        <DialogDescription data-testid="fallback-children-question">
          Apply to just this session, or to all {count} {noun} beneath it as well? Sessions already running do not inherit a change made later.
        </DialogDescription>
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel} className={DIALOG_CANCEL_CLASS}>Cancel</button>
          <button type="button" onClick={() => onChoose(false)} className={DIALOG_CANCEL_CLASS + ' border border-[var(--separator)]'}>Just this one</button>
          <button type="button" onClick={() => onChoose(true)} className={DIALOG_ACTION_CLASS}>{count === 1 ? 'This one and its child' : `This one and all ${count}`}</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
