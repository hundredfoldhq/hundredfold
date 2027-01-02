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
import { noteSharing, shareNote, unshareNote, type Sharee, type Sharing, type ShareRole } from "./api"

const MAY: Record<ShareRole, string> = { edit: "Can edit", read: "Can read" }
const FAILED = "That did not work. Try again."
const ALIKE = "Someone else has the same name and boards. Ask an owner to change one of the names."

/** A name, with what tells it from another of the same where there is one. */
function Named({ one }: { one: Sharee }) {
  return (
    <span className="flex min-w-0 flex-col text-left">
      <span className="truncate">{one.name}</span>
      {one.hint && <span className="truncate text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{one.hint}</span>}
      {one.alike && <span className="whitespace-normal text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{ALIKE}</span>}
    </span>
  )
}

/** What to ask of one person: a right to give them, or null to take the note back. */
interface Change { person: string; name: string; role: ShareRole | null; added?: true }

/** The gateway's own words where it refused, which say what to do. */
const why = (error: Error): string => (error instanceof ApiError && error.status < 500 ? error.message : FAILED)

/** Why the change asked about one person was not made, naming them. */
const notMade = (error: Error, { name, added }: Change): string =>
  // Somebody who is not offered is answered as somebody who is not there, which reads oddly under a name just picked.
  added && error instanceof ApiError && error.status === 404 ? `This note can't be shared with ${name}.` : `${name}: ${why(error)}`

/** Whether the note holds custom apps, on the page or the canvas. */
const holdsApps = (doc: Y.Doc): boolean =>
  [...doc.getMap<Y.Map<unknown>>("blocks").values()].some((block) => block.get("sys:flavour") === APP_BLOCK)

function useHere() {
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  return here
}

/**
 * The changes asked for. Several can be out at once and each answers for itself: what failed is kept by person, and said
 * in the dialog, or as a notice once that is closed.
 */
function useChanges(noteId: string) {
  const client = useQueryClient()
  const here = useHere()
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map())
  const [adding, setAdding] = useState(0)
  const failed = (person: string, said?: string) => setFailures((before) => {
    const after = new Map(before)
    if (said) after.set(person, said)
    else after.delete(person)
    return after
  })
  const change = useMutation({
    mutationFn: ({ person, role }: Change) => (role ? shareNote(noteId, person, role) : unshareNote(noteId, person)),
    onMutate: ({ person, added }) => {
      failed(person)
      if (added) setAdding((out) => out + 1)
    },
    onError: (error, one) => {
      if (here.current) failed(one.person, notMade(error, one))
      else raiseNotice({ key: `note-share:${one.person}`, level: "error", title: notMade(error, one) })
    },
    // Whether or not it was made: a refusal can mean that what is shown is no longer so.
    onSettled: async (_data, _error, { added }) => {
      await client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
      if (added) setAdding((out) => out - 1)
    },
  })
  /** Whether it was made. */
  const ask = (one: Change): Promise<boolean> => change.mutateAsync(one).then(() => true, () => false)
  return { ask, failures, adding: adding > 0 }
}

function useSharing(noteId: string) {
  // Kept no longer than it is looked at, as the note is. Held as null until the first answer, and not as nothing: a
  // change told while that answer is out then drops it and asks again, where the library would otherwise wait for it and
  // show what was so before the change.
  const held = useQuery<Sharing | null>({
    queryKey: [...HUMAN_NOTES_KEY, noteId, "people"], queryFn: () => noteSharing(noteId),
    initialData: null, refetchOnMount: "always", gcTime: 0, retry: false,
  })
  return { held, ...useChanges(noteId) }
}

type Ask = ReturnType<typeof useChanges>["ask"]

function Right({ one, ask }: { one: Sharing["people"][number]; ask: Ask }) {
  const give = (role: ShareRole | null) => void ask({ person: one.id, name: one.name, role })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="min-h-11 shrink-0 gap-1 text-[var(--text-secondary)]" aria-label={`${[one.name, one.hint].filter(Boolean).join(", ")}: ${MAY[one.role]}`}>
          {MAY[one.role]}<ChevronDown size={14} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={one.role} onValueChange={(role) => give(role as ShareRole)}>
          <DropdownMenuRadioItem className="min-h-11" value="edit">{MAY.edit}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem className="min-h-11" value="read">{MAY.read}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-11" variant="destructive" onClick={() => give(null)}>Remove</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Whether the focus is still where a press of the button left it: on it, or nowhere in particular once it was disabled.
 * An answer can be long in coming, and by then somebody may be in a row's menu, which moving the focus would shut.
 */
const leftAlone = (button: HTMLElement | null): boolean => {
  const at = document.activeElement
  return at === button || at === document.body || at?.getAttribute("role") === "dialog"
}

/** One more to give it to: who, what they may do, and the one press that does it. */
function Add({ others, ask, adding, waiting }: { others: Sharing["others"]; ask: Ask; adding: boolean; waiting: boolean }) {
  const [person, setPerson] = useState("")
  const [role, setRole] = useState<ShareRole>("edit")
  const picker = useRef<HTMLButtonElement>(null)
  const pressed = useRef<HTMLButtonElement>(null)
  // Who is picked as of now, for an answer that comes after somebody else has been.
  const picked = useRef(person)
  const choose = (next: string) => {
    picked.current = next
    setPerson(next)
  }
  const chosen = others.find((one) => one.id === person)
  const add = async () => {
    if (!chosen || !(await ask({ person: chosen.id, name: chosen.name, role, added: true }))) return
    // What was chosen is cleared by its own share alone, and the next one starts where this one did.
    if (picked.current !== chosen.id) return
    choose("")
    setRole("edit")
    if (leftAlone(pressed.current)) picker.current?.focus()
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* On a line of its own where the dialog is narrow, so that a name has room. */}
      <div className="basis-full sm:min-w-40 sm:flex-1 sm:basis-0">
        <Select value={chosen?.id ?? ""} onValueChange={choose}>
          {/* The focus starts here and not on the button that closes: focusing it opens nothing. */}
          <SelectTrigger ref={picker} autoFocus aria-label="Person" className="min-h-11"><SelectValue placeholder="Choose a person" /></SelectTrigger>
          <SelectContent>
            {/* Two of one name that nothing tells apart are shown, and neither can be picked. */}
            {others.map((one) => <SelectItem key={one.id} value={one.id} textValue={one.name} disabled={one.alike}><Named one={one} /></SelectItem>)}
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
      <Button ref={pressed} className="min-h-11" disabled={!chosen || waiting || adding} onClick={() => void add()}>
        {adding ? "Sharing…" : "Share"}
      </Button>
    </div>
  )
}

const Failure = ({ said }: { said: string }) => <InlineMessage level="error" role="alert">{said}</InlineMessage>

type Changes = ReturnType<typeof useChanges>

/** One more to add, where there is anybody, and everybody who has it. What failed is said beside what it was asked of. */
function Who({ sharing: { people, others }, changes: { ask, failures, adding }, waiting }: { sharing: Sharing; changes: Changes; waiting: boolean }) {
  const listed = new Set(people.map((one) => one.id))
  return (
    <>
      {[...failures].filter(([person]) => !listed.has(person)).map(([person, said]) => <Failure key={person} said={said} />)}
      {others.length > 0 ? <Add others={others} ask={ask} adding={adding} waiting={waiting} /> : (
        <p className="m-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          {people.length > 0 ? "There is nobody else to share with." : "There is nobody here to share with yet."}
        </p>
      )}
      {people.length > 0 && (
        <ul aria-label="Shared with" className="m-0 flex list-none flex-col p-0">
          {people.map((one) => (
            <li key={one.id}>
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 text-[length:var(--text-body)] text-[var(--text-primary)]"><Named one={one} /></span>
                <Right one={one} ask={ask} />
              </div>
              {failures.has(one.id) && <Failure said={failures.get(one.id)!} />}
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
  const { held, ...changes } = useSharing(noteId)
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
        {data && <Who sharing={data} changes={changes} waiting={waiting} />}
      </DialogContent>
    </Dialog>
  )
}
