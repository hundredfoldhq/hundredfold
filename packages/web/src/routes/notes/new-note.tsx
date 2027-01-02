import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { InlineMessage } from "@/components/ui/inline-message"
import { useMember } from "@/hooks/use-principal"
import { useFirstNoteWarning } from "./first-note"
import { makeNote } from "./human/api"
import { noteHref } from "./note-address"
import { HUMAN_NOTES_KEY } from "./people"
import { useNoteChoice } from "./shelf-state"
import { useCreateNote } from "./use-notes"

/**
 * New note: a person's own from All and Mine, and an agent's file in the open folder from the Agents filter. None is made
 * from Shared.
 */
export function useNewNote() {
  const navigate = useNavigate()
  const member = useMember() !== null
  const { filter, folder } = useNoteChoice(member)
  const client = useQueryClient()
  const createAgent = useCreateNote()
  const createOwn = useMutation({ mutationFn: () => makeNote(""), onSuccess: () => client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY }) })
  const agents = filter === "agents"
  const first = useFirstNoteWarning()

  // A refusal is shown from the mutation, so there is nothing to do with it here.
  async function make() {
    if (agents) {
      const made = await createAgent.mutateAsync({ title: "New Note", body: "", ...(folder ? { folder } : {}) }).catch(() => null)
      if (made) void navigate(noteHref({ kind: "agent", path: made.note.path }))
      return
    }
    first.before(() => { void makeOwn() })
  }

  async function makeOwn() {
    const made = await createOwn.mutateAsync().catch(() => null)
    if (made) void navigate(noteHref({ kind: "human", id: made.note.id }))
  }

  const offered = filter === "agents" ? !member : filter !== "shared"
  return { offered, make: () => { void make() }, warning: first.warning, error: offered ? (agents ? createAgent.error : createOwn.error) : null }
}

/** Why the last New note made none. It stays until the next try. */
export function CreateError({ error, className }: { error: Error | null; className?: string }) {
  if (!error) return null
  return <InlineMessage level="error" className={className}>The note was not created: {error.message}</InlineMessage>
}
