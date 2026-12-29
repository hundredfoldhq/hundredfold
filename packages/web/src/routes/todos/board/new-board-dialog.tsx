import { useState, type FormEvent } from "react"
import { useMutation } from "@tanstack/react-query"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DIALOG_ACTION_CLASS, DIALOG_CANCEL_CLASS } from "@/components/ui/dialog-actions"
import { Input } from "@/components/ui/input"
import { boardApi } from "@/lib/board-api"
import { useOpenOwnBoard } from "./own-boards"
import { InlineMessage } from "@/components/ui/inline-message"

const NAME_MAX = 80

/** A board of the person's own. It starts private, with them as its owner. Loaded when someone picks "New board". */
export function NewBoardDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("")
  const openBoard = useOpenOwnBoard()
  const create = useMutation({
    mutationFn: async (title: string) => {
      const made = await boardApi.create(title)
      await openBoard(made.department)
    },
    onSuccess: onClose,
  })
  const title = name.trim()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (title && !create.isPending) create.mutate(title)
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="max-w-[400px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false}>
        <DialogTitle>New board</DialogTitle>
        <DialogDescription>A board of your own, for a project. It is private until you say otherwise.</DialogDescription>
        <form onSubmit={submit} className="mt-4">
          <Input autoFocus value={name} maxLength={NAME_MAX} onChange={(event) => setName(event.target.value)} aria-label="Board name" placeholder="Board name" data-testid="new-board-name" />
          {create.isError && (
            <InlineMessage level="error" as="div" data-testid="new-board-error" className="mt-3">
              {create.error.message}
            </InlineMessage>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={onClose} className={DIALOG_CANCEL_CLASS}>Cancel</button>
            <button type="submit" disabled={!title || create.isPending} data-testid="new-board-submit" className={DIALOG_ACTION_CLASS}>
              {create.isPending ? "Creating…" : "Create board"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
