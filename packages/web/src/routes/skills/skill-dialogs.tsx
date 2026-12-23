import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

const ERROR_CLASS =
  "mt-3 rounded-[var(--radius-md)] bg-danger-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]"

interface SkillDialogProps {
  name: string
  onClose: () => void
}

const failure = (error: unknown) => (error instanceof Error && error.message ? error.message : "Something went wrong")

/** Names the copy, makes it, and opens it. */
export function CopySkillDialog({ name, onClose }: SkillDialogProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [draft, setDraft] = useState(`${name}-copy`)
  const copy = useMutation({
    mutationFn: (next: string) => api.copySkill(name, next),
    onSuccess: (_data, next) => {
      void queryClient.invalidateQueries({ queryKey: ["skills"] })
      onClose()
      void navigate(`/skills/${encodeURIComponent(next)}`)
    },
  })
  const next = draft.trim()
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-[400px]" showCloseButton={false}>
        <DialogTitle>Make a copy of “{name}”</DialogTitle>
        <DialogDescription>The copy is yours to edit. Updates leave it alone unless a later release ships a skill with the same name.</DialogDescription>
        <form onSubmit={(event) => { event.preventDefault(); if (next && !copy.isPending) copy.mutate(next) }}>
          <label className="mt-3 block text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            Name
            <Input data-testid="skill-copy-name" value={draft} autoFocus spellCheck={false} autoCapitalize="none" onChange={(event) => setDraft(event.target.value)} className="mt-1" />
          </label>
          {copy.isError && <div role="alert" className={ERROR_CLASS}>{failure(copy.error)}</div>}
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" data-testid="skill-copy-confirm" disabled={!next || copy.isPending}>
              {copy.isPending ? "Copying…" : "Make a copy"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The confirmation before a skill the operator added is deleted. */
export function RemoveSkillDialog({ name, onClose }: SkillDialogProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const remove = useMutation({
    mutationFn: () => api.removeSkill(name),
    onSuccess: () => {
      void navigate("/skills", { replace: true })
      queryClient.removeQueries({ queryKey: ["skill", name] })
      // Gone from the list at once, not only when the list has been read again.
      queryClient.setQueryData<{ name: string }[]>(["skills"], (held) => held?.filter((s) => s.name !== name))
      void queryClient.invalidateQueries({ queryKey: ["skills"] })
    },
  })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-[400px]" showCloseButton={false}>
        <DialogTitle>Remove “{name}”?</DialogTitle>
        <DialogDescription>Its folder is deleted from this gateway, and agents can no longer load it. This can't be undone.</DialogDescription>
        {remove.isError && <div role="alert" className={ERROR_CLASS}>{failure(remove.error)}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" data-testid="skill-remove-confirm" disabled={remove.isPending || remove.isSuccess} onClick={() => remove.mutate()}>
            {remove.isPending ? "Removing…" : "Remove"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
