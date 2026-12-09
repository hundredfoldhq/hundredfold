import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { api, type WorkItemTreeNodeWire } from "@/lib/api"
import { usePendingCascadeClose } from "@/lib/cascade-close-confirm"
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

/** The one confirmation for a close that takes a Todo's open sub-Todos with it,
 *  mounted once per app. It reads the tree itself (the same cache key the
 *  pickers use), so the count it states is the gateway's, not a card's roll-up. */
export function CascadeCloseHost() {
  const request = usePendingCascadeClose()
  const tree = useQuery({
    queryKey: ["work-item-tree", request?.id ?? ""],
    queryFn: () => api.getWorkItemTree(request!.id),
    enabled: !!request,
    staleTime: 0,
  })
  const open = openDescendantsOf(tree.data?.tree.root)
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
        <DialogTitle>Close {request?.id}?</DialogTitle>
        <DialogDescription data-testid="cascade-close-message">
          {messageOf(tree.isPending, tree.isSuccess ? open.length : undefined)}
        </DialogDescription>
        <OpenList open={tree.isSuccess ? open : []} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => settle(false)} data-testid="cascade-close-cancel">
            Cancel
          </Button>
          <Button size="sm" autoFocus disabled={tree.isPending} onClick={() => settle(true)} data-testid="cascade-close-confirm">
            Confirm
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
