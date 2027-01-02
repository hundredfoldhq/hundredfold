// In a Todo's properties, by what starts an agent on it: that its agents cannot use the operator's notes, and why behind a
// press. Where its writer was only not recorded, Review shows what is not recorded, whole, and lets the Todo's agents use
// the notes (FR-035). A finished or cancelled Todo says nothing.
import { useState, type ReactNode } from "react"
import { useMutation } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { InlineMessage } from "@/components/ui/inline-message"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { raiseNotice } from "@/lib/notices"
import { useIsTaskMobile } from "@/routes/todos/task-page/use-task-mobile"
import { takeTodoOn, useHasOwnNote, useTodoAuthors, type TodoAuthors, type TodoWords } from "./api"
import { CHANGED, ReadBox, Starts, useRead, useSettled } from "./read-first"
import { KEPT, todoWhy } from "./words"

const heading = ({ kind, name }: TodoWords): string =>
  kind === "comment" ? "Comment" : kind === "project" ? `Project: ${name}` : `Title and description: ${name}`

function Words({ texts }: { texts: TodoWords[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {texts.map((one, at) => (
        <li key={`${one.kind}-${at}`} className="min-w-0">
          <h3 className="m-0 break-words text-[length:var(--text-footnote)] font-[var(--weight-semibold)]">{heading(one)}</h3>
          {one.text
            ? <pre className="mt-1 whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-surface-secondary p-3 font-mono text-[length:var(--text-caption1)] leading-relaxed">{one.text}</pre>
            : <p className="mt-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">No description.</p>}
        </li>
      ))}
    </ul>
  )
}

interface ReviewProps {
  todoId: string
  held: Extract<TodoAuthors, { state: "unrecorded" }>
  replace: (next: TodoAuthors) => void
  reread: () => Promise<void>
  onClose: () => void
}

function Review({ todoId, held, replace, reread, onClose }: ReviewProps) {
  const phone = useIsTaskMobile()
  const read = useRead(held.fingerprint)
  const { settled, start } = useSettled(held.fingerprint)
  const take = useMutation({
    mutationFn: (fingerprint: string) => takeTodoOn(todoId, fingerprint),
    onSuccess: async (answer) => {
      if ("changed" in answer) return replace(answer.changed)
      raiseNotice({ key: `taken-on:todo:${todoId}`, level: "success", title: "You let this Todo’s agents use your notes." })
      onClose()
      await reread()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement={phone ? "sheet-bottom" : "center"} showCloseButton={false} className="flex max-h-[85dvh] flex-col gap-3">
        <Starts start={start} />
        <DialogTitle>Let this Todo’s agents use your notes?</DialogTitle>
        <DialogDescription>
          {todoWhy("unrecorded")} Read it first. If somebody changes it later, you may have to allow it again, and chats already started on it stay kept out.
        </DialogDescription>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {read.changed && <InlineMessage level="warning" className="mb-2">{CHANGED}</InlineMessage>}
          <Words texts={held.texts} />
        </div>
        {take.isError && <InlineMessage level="error">That did not work. Try again.</InlineMessage>}
        {read.changed && <ReadBox read={read} settled={settled} />}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className="min-h-11 w-full sm:w-auto" onClick={onClose}>Cancel</Button>
          <Button className="h-auto min-h-11 w-full whitespace-normal sm:w-auto" disabled={take.isPending || read.unread} onClick={() => { if (settled()) take.mutate(held.fingerprint) }}>Let its agents use my notes</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const press = "focus-outline relative cursor-pointer rounded-[var(--radius-sm)] border-0 bg-transparent p-0 font-[var(--weight-medium)] text-[var(--accent)] after:absolute after:-inset-x-2 after:-inset-y-3 after:content-['']"

/** Why, where there is nothing to do about it. */
function Why() {
  return (
    <Popover>
      <PopoverTrigger asChild><button type="button" className={press}>Why?</button></PopoverTrigger>
      <PopoverContent aria-label="Why its agents can’t use your notes" align="start" className="w-[min(92vw,280px)] p-4 text-[length:var(--text-footnote)]">
        {todoWhy("somebody_else")}
      </PopoverContent>
    </Popover>
  )
}

/** The one line, with what can be pressed to hear why: `onReview` where there is something to do about it. */
function Line({ state, onReview }: { state: "somebody_else" | "unrecorded"; onReview: () => void }) {
  return (
    <p data-kept-out-todo={state} className="m-0 py-1.5 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
      {KEPT}{" "}
      {state === "unrecorded" ? <button type="button" onClick={onReview} className={press}>Review</button> : <Why />}
    </p>
  )
}

/** Whether the review is open. It ends with what it was of: none waits to open again over words nobody asked to see. */
function useReviewing(of: boolean) {
  const [reviewing, setReviewing] = useState(false)
  if (reviewing && !of) setReviewing(false)
  return [reviewing && of, setReviewing] as const
}

/** The statuses of a Todo that no agent is going to be started on. */
const OVER: ReadonlySet<string> = new Set(["done", "cancelled"])

interface LineProps {
  todoId: string
  status: string
  /** The heading of the properties' part it is in, where nothing else is there to draw it. */
  heading?: ReactNode
}

export function TodoNotesLine({ todoId, status, heading: above }: LineProps) {
  const over = OVER.has(status)
  const own = useHasOwnNote()
  const wanted = own && !over
  const { data, replace, reread } = useTodoAuthors(todoId, wanted)
  const held = wanted && data?.state === "unrecorded" ? data : undefined
  const [reviewing, setReviewing] = useReviewing(held !== undefined)
  if (!wanted || !data || data.state === "clear") return null
  return (
    <>
      {above}
      <Line state={data.state} onReview={() => setReviewing(true)} />
      {reviewing && held && <Review todoId={todoId} held={held} replace={replace} reread={reread} onClose={() => setReviewing(false)} />}
    </>
  )
}
