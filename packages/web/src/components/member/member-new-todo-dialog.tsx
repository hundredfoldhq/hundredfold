import { useState, type FormEvent } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DIALOG_ACTION_CLASS, DIALOG_CANCEL_CLASS } from "@/components/ui/dialog-actions"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/api"
import { useDraftProject } from "@/routes/todos/projects/use-draft-project"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { operatorSafeTodoError } from "@/lib/todos"
import { InlineMessage } from "@/components/ui/inline-message"

interface MemberNewTodoDialogProps {
  department: string
  /** A project's ref: the Todo starts in it, as one made on that project's board does. */
  project?: string
  /** Files the Todo under this one: a sub-board's "+ New". */
  parentId?: string
  onClose: () => void
  onCreated: () => void
  /** Told the id of the Todo as it is made, before the dialog closes. */
  onTodoMade?: (todoId: string) => void
}

/** The select's value for no project: its items need one, and no ref is a single character. */
const NO_PROJECT = "-"

/** Which project the new Todo goes into, where the board has any. */
function ProjectSelect({ project }: { project: ReturnType<typeof useDraftProject> }) {
  if (project.offered.length === 0) return null
  return (
    <Select value={project.chosen?.ref ?? NO_PROJECT} onValueChange={(ref) => project.choose(project.offered.find((row) => row.ref === ref) ?? null)}>
      <SelectTrigger aria-label="Project" data-testid="member-new-todo-project" className="max-md:min-h-11">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_PROJECT}>No project</SelectItem>
        {project.offered.map((row) => <SelectItem key={row.ref} value={row.ref}>{row.name}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** A member's new Todo: a title and an optional description, filed on the board they are looking at.
 *  Nothing here assigns, schedules or starts anyone: the Todo lands unassigned in To do. */
export function MemberNewTodoDialog({ department, project: seeded, parentId, onClose, onCreated, onTodoMade }: MemberNewTodoDialogProps) {
  const qc = useQueryClient()
  const project = useDraftProject(department, !!parentId, seeded ?? null)
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const text = title.trim()
    if (!text || busy) return
    setBusy(true)
    setError(null)
    try {
      const made = await api.createWorkItem({ title: text, department: project.place ?? department, ...(parentId ? { parentId } : {}), ...(body.trim() ? { body: body.trim() } : {}) })
      onTodoMade?.(made.workItem.id)
      await qc.invalidateQueries({ queryKey: ["work-items"] })
      onCreated()
    } catch (caught) {
      setBusy(false)
      setError(operatorSafeTodoError(caught, caught instanceof Error ? caught.message : "Couldn't create the Todo"))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-[460px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false}>
        <DialogTitle>New Todo</DialogTitle>
        {/* `min-w-0`: as a grid item the form would otherwise be as wide as the longest project name, and push the dialog off a phone. */}
        <form onSubmit={(event) => void submit(event)} className="mt-2 flex min-w-0 flex-col gap-3" data-testid="member-new-todo">
          <Input autoFocus aria-label="Title" placeholder="What needs doing?" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} className="max-md:h-11" />
          <Textarea aria-label="Description" placeholder="Details (optional)" value={body} onChange={(e) => setBody(e.target.value)} rows={4} />
          <ProjectSelect project={project} />
          {error && <InlineMessage level="error" as="div">{error}</InlineMessage>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={DIALOG_CANCEL_CLASS}>Cancel</button>
            <button type="submit" disabled={busy || !title.trim()} data-testid="member-new-todo-create" className={DIALOG_ACTION_CLASS}>
              {busy ? "Creating…" : "Create"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
