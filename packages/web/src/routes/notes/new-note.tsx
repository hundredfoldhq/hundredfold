import { useNavigate } from "react-router-dom"
import { InlineMessage } from "@/components/ui/inline-message"
import { useMember } from "@/hooks/use-principal"
import { noteHref } from "./note-address"
import { useNoteChoice } from "./shelf-state"
import { useCreateNote } from "./use-notes"

/**
 * New note. It is offered from the Agents filter, where it makes an agent's file in the open folder. A person's note has
 * no route to make it with yet, so no other filter offers one.
 */
export function useNewNote() {
  const navigate = useNavigate()
  const member = useMember() !== null
  const { filter, folder } = useNoteChoice(member)
  const create = useCreateNote()

  async function make() {
    // A refusal is shown from `create.error`, so there is nothing to do with it here.
    const made = await create.mutateAsync({ title: "New Note", body: "", ...(folder ? { folder } : {}) }).catch(() => null)
    if (made) void navigate(noteHref({ kind: "agent", path: made.note.path }))
  }

  const offered = !member && filter === "agents"
  return { offered, make: () => { void make() }, error: offered ? create.error : null }
}

/** Why the last New note made none. It stays until the next try. */
export function CreateError({ error, className }: { error: Error | null; className?: string }) {
  if (!error) return null
  return <InlineMessage level="error" className={className}>The note was not created: {error.message}</InlineMessage>
}
