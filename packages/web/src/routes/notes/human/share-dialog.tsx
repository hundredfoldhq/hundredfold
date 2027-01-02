// Sharing a note, by its owner (specs/025-notes-canvas, FR-030): who has it and what each may do, and one more to add.
// Each change is made as it is chosen, and the line under the title follows it.
import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { ChevronDown } from "@/components/ui/icon"
import { InlineMessage } from "@/components/ui/inline-message"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { APP_BLOCK } from "@hundredfold/gateway-events"
import type * as Y from "yjs"
import { ApiError } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import { HUMAN_NOTES_KEY } from "../people"
import { noteSharing, shareNote, unshareNote, type Sharing, type ShareRole } from "./api"

const MAY: Record<ShareRole, string> = { edit: "Can edit", read: "Can read" }
const FAILED = "That did not work. Try again."

/** What to ask of one person: a right to give them, or null to take the note back. */
interface Change { person: string; name: string; role: ShareRole | null; added?: true }

/** The gateway's own words where it refused, which say what to do. */
const why = (error: Error): string => (error instanceof ApiError && error.status < 500 ? error.message : FAILED)

/** Whether they are not somebody this note can be given to, which is answered as for somebody who is not there. */
const notOffered = (error: Error): boolean => error instanceof ApiError && error.status === 404
const whyNot = (error: Error, name: string): string => (notOffered(error) ? `This note can't be shared with ${name}.` : why(error))

/** Whether the note holds custom apps, on the page or the canvas. */
const holdsApps = (doc: Y.Doc): boolean =>
  [...doc.getMap<Y.Map<unknown>>("blocks").values()].some((block) => block.get("sys:flavour") === APP_BLOCK)

function useSharing(noteId: string) {
  const client = useQueryClient()
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  const key = [...HUMAN_NOTES_KEY, noteId, "people"]
  // Kept no longer than it is looked at, as the note is.
  const held = useQuery({ queryKey: key, queryFn: () => noteSharing(noteId), gcTime: 0, retry: false })
  const change = useMutation({
    mutationFn: ({ person, role }: Change) => (role ? shareNote(noteId, person, role) : unshareNote(noteId, person)),
    // Whether or not it was made: a refusal can mean that what is shown is no longer so.
    onSettled: () => client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY }),
    onError: (error, { name }) => {
      // Said where it can be seen, should the dialog have been closed while this waited.
      const title = notOffered(error) ? whyNot(error, name) : `Sharing with ${name} was not changed. ${why(error)}`
      if (!here.current) raiseNotice({ key: "note-share", level: "error", title })
    },
  })
  return { held, change }
}

type Changing = ReturnType<typeof useSharing>["change"]

function Right({ one, change }: { one: Sharing["people"][number]; change: Changing }) {
  const ask = (role: ShareRole | null) => change.mutate({ person: one.id, name: one.name, role })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="min-h-11 shrink-0 gap-1 text-[var(--text-secondary)]" aria-label={`${one.name}: ${MAY[one.role]}`}>
          {MAY[one.role]}<ChevronDown size={14} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={one.role} onValueChange={(role) => ask(role as ShareRole)}>
          <DropdownMenuRadioItem className="min-h-11" value="edit">{MAY.edit}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem className="min-h-11" value="read">{MAY.read}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-11" variant="destructive" onClick={() => ask(null)}>Remove</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One more to give it to: who, what they may do, and the one press that does it. */
function Add({ others, change, waiting }: { others: Sharing["others"]; change: Changing; waiting: boolean }) {
  const [person, setPerson] = useState("")
  const [role, setRole] = useState<ShareRole>("edit")
  const chosen = others.find((one) => one.id === person)
  const adding = change.isPending && change.variables?.added === true
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* On a line of its own where the dialog is narrow, so that a name has room. */}
      <div className="basis-full sm:min-w-40 sm:flex-1 sm:basis-0">
        <Select value={chosen?.id ?? ""} onValueChange={setPerson}>
          {/* The focus starts here and not on the button that closes: focusing it opens nothing. */}
          <SelectTrigger autoFocus aria-label="Person" className="min-h-11"><SelectValue placeholder="Choose a person" /></SelectTrigger>
          <SelectContent>
            {others.map((one) => <SelectItem key={one.id} value={one.id}>{one.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-32 flex-1 sm:w-32 sm:flex-none">
        <Select value={role} onValueChange={(next) => setRole(next as ShareRole)}>
          <SelectTrigger aria-label="What they may do" className="min-h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="edit">{MAY.edit}</SelectItem>
            <SelectItem value="read">{MAY.read}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Button className="min-h-11" disabled={!chosen || waiting || adding} onClick={() => chosen && change.mutate({ person: chosen.id, name: chosen.name, role, added: true })}>
        {adding ? "Sharing…" : "Share"}
      </Button>
    </div>
  )
}

/** One more to add, where there is anybody, and everybody who has it. */
function Who({ sharing: { people, others }, change, waiting }: { sharing: Sharing; change: Changing; waiting: boolean }) {
  return (
    <>
      {others.length > 0 ? <Add key={others.length} others={others} change={change} waiting={waiting} /> : (
        <p className="m-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          {people.length > 0 ? "There is nobody else to share with." : "There is nobody here to share with yet."}
        </p>
      )}
      {people.length > 0 && (
        <ul aria-label="Shared with" className="m-0 flex list-none flex-col p-0">
          {people.map((one) => (
            <li key={one.id} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate text-[length:var(--text-body)] text-[var(--text-primary)]">{one.name}</span>
              <Right one={one} change={change} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

export interface ShareDialogProps {
  noteId: string
  doc: Y.Doc
  /** How many apps the first draw said the page holds, which is known before the document is here. */
  drawnApps: number
  /** True until the whole note is here, when it is known what it holds. */
  waiting: boolean
  onClose(): void
}

export function ShareDialog({ noteId, doc, drawnApps, waiting, onClose }: ShareDialogProps) {
  const { held, change } = useSharing(noteId)
  const data = held.data
  const apps = drawnApps > 0 || holdsApps(doc)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent data-note-share className="flex max-h-[80vh] flex-col gap-3 overflow-y-auto">
        <DialogTitle>Share this note</DialogTitle>
        <div className="flex flex-col gap-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          <p className="m-0">Anyone you add can use this note with their agents too. They won't see its history from before.</p>
          {apps && <p className="m-0">They can also tell which apps are in it, even ones they can't open.</p>}
        </div>
        {held.isError && <InlineMessage level="error">{why(held.error)}</InlineMessage>}
        {change.isError && <InlineMessage level="error" role="alert">{whyNot(change.error, change.variables.name)}</InlineMessage>}
        {data && <Who sharing={data} change={change} waiting={waiting} />}
      </DialogContent>
    </Dialog>
  )
}
