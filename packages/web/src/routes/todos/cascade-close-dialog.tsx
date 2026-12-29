import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { api, type WorkItemTreeNodeWire } from "@/lib/api"
import { usePendingCascadeClose, type CascadeCloseRequest } from "@/lib/cascade-close-confirm"
import { openDescendantsOf } from "@/lib/legal-targets"

const LISTED = 8

function messageOf(pending: boolean, open: number | undefined): string {
  if (pending) return "Counting its open sub-Todos…"
  if (open === undefined) return "This will also close its open sub-Todos. Are you sure?"
  return `This will also close ${open} sub-Todo${open === 1 ? "" : "s"}. Are you sure?`
}

function OpenList({ open }: { open: WorkItemTreeNodeWire[] }) {
  if (open.length === 0) return null
  return (
    <ul className="mt-3 max-h-48 list-none space-y-1 overflow-y-auto p-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]" data-testid="cascade-close-list">
      {open.slice(0, LISTED).map((node) => (
        <li key={node.id} className="truncate">
          <span className="font-medium text-[var(--text-primary)]">{node.id}</span> {node.title}
        </li>
      ))}
      {open.length > LISTED && <li>and {open.length - LISTED} more</li>}
    </ul>
  )
}

interface Counted {
  request: CascadeCloseRequest
  /** The open sub-Todos, or `undefined` when the tree could not be read. */
  open: WorkItemTreeNodeWire[] | undefined
}

/** The confirmation for a close that takes a Todo's open sub-Todos with it.
 *  `CascadeCloseHost` loads it the first time a close is asked about. It reads the tree afresh for every question, so the
 *  count it states is the gateway's now, never a card's roll-up or a cached tree
 *  from the last time the same Todo was asked about. */
export default function CascadeCloseDialog() {
  const request = usePendingCascadeClose()
  const [counted, setCounted] = useState<Counted | null>(null)
  useEffect(() => {
    if (!request) return
    let live = true
    api.getWorkItemTree(request.id).then(
      (result) => { if (live) setCounted({ request, open: openDescendantsOf(result.tree.root) }) },
      () => { if (live) setCounted({ request, open: undefined }) },
    )
    return () => { live = false }
  }, [request])
  // While the dialog fades out the request is already gone, so it goes on showing the last one asked: its Todo's name,
  // and its count or that it was still counting. The count alone cannot say which that was: it may not be in yet.
  const [asked, setAsked] = useState(request)
  if (request && request !== asked) setAsked(request)
  const shown = request ?? asked
  const counting = counted?.request !== shown
  const open = counting ? undefined : counted?.open
  const settle = (confirmed: boolean) => request?.settle(confirmed)

  return (
    <Dialog open={!!request} onOpenChange={(next) => { if (!next) settle(false) }}>
      <DialogContent
        className="max-w-[420px] border-0"
        overlayClassName="bg-[var(--scrim)]"
        showCloseButton={false}
        role="alertdialog"
        dismissable={false}
        data-testid="cascade-close-dialog"
      >
        <DialogTitle>Close {shown?.id}?</DialogTitle>
        <DialogDescription data-testid="cascade-close-message">
          {messageOf(counting, open?.length)}
        </DialogDescription>
        <OpenList open={open ?? []} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => settle(false)} data-testid="cascade-close-cancel">
            Cancel
          </Button>
          <Button size="sm" autoFocus disabled={counting} onClick={() => settle(true)} data-testid="cascade-close-confirm">
            Confirm
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
