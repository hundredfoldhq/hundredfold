import { useId, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { MEMBER_BOARDS_KEY, useBoardAbilities, useMember } from "@/hooks/use-principal"
import { boardApi } from "@/lib/board-api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import { raiseNotice } from "@/lib/notices"
import { TODO_CACHE_ROOTS } from "@/lib/todo-caches"

/* The board header's Private switch. Turning it on takes effect at once; turning it off shows the board's Todos to
 * everyone who can read boards, so it asks first. A personal board has no switch: it is always private. */

/** Whether the viewer may change this board's setting: on a private board its owner alone; on any other, the operator,
 *  or a member who created it and still owns it. */
function useMaySetPrivate(department: DepartmentRowWire): boolean {
  const member = useMember()
  const abilities = useBoardAbilities(department.slug)
  if (department.personal || department.archived) return false
  if (department.private) return department.owned === true
  return member ? abilities?.role === "owner" && department.created === true : true
}

function useSetPrivate(slug: string, onDone: () => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ isPrivate }: { isPrivate: boolean }) => boardApi.setPrivate(slug, isPrivate, !isPrivate),
    onSuccess: async () => {
      // Which Todos everyone reads has changed, not only the board's row.
      const roots = [["departments"], [...MEMBER_BOARDS_KEY], ["work-item-tree"], ...TODO_CACHE_ROOTS]
      await Promise.all(roots.map((queryKey) => qc.invalidateQueries({ queryKey })))
      onDone()
    },
    onError: (error) => raiseNotice({ title: "The private setting was not changed", description: error.message, level: "error" }),
  })
}

function todosAndComments(count: number): string {
  if (count === 1) return "Its 1 Todo and its comments"
  return `Its ${count === 0 ? "" : `${count} `}Todos and their comments`
}

export function BoardPrivacySwitch({ department }: { department: DepartmentRowWire }) {
  const maySet = useMaySetPrivate(department)
  const [asking, setAsking] = useState(false)
  const id = useId()
  const change = useSetPrivate(department.slug, () => setAsking(false))
  if (!maySet) return null
  const isPrivate = department.private === true

  return (
    <>
      <span className="inline-flex h-10 flex-none items-center gap-2 rounded-full bg-[var(--fill-tertiary)] px-3">
        <Switch
          id={id}
          aria-label="Private board"
          data-testid="board-private-switch"
          checked={isPrivate}
          disabled={change.isPending}
          onCheckedChange={(next) => (next ? change.mutate({ isPrivate: true }) : setAsking(true))}
        />
        <label htmlFor={id} className="text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)]">
          Private
        </label>
      </span>
      <Dialog open={asking} onOpenChange={(next) => { if (!next) setAsking(false) }}>
        <DialogContent
          className="border-0"
          overlayClassName="bg-[var(--scrim)]"
          showCloseButton={false}
          role="alertdialog"
          dismissable={false}
          data-testid="board-public-dialog"
        >
          <DialogTitle>Make {departmentTitleOf(department, department.slug)} visible to everyone?</DialogTitle>
          <DialogDescription>
            {todosAndComments(department.todoCount)} will show to everyone who can read boards. Agents working on
            it will no longer be told it is private.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" size="sm" className="max-[700px]:min-h-11" autoFocus onClick={() => setAsking(false)} data-testid="board-public-cancel">
              Keep private
            </Button>
            <Button variant="destructive-soft" size="sm" className="max-[700px]:min-h-11" disabled={change.isPending} onClick={() => change.mutate({ isPrivate: false })} data-testid="board-public-confirm">
              Make not private
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
