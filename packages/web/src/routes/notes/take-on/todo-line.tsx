// On a Todo whose agents cannot use the operator's notes: one quiet line saying so and why. Where its writer was only not
// recorded, Review shows what is not recorded, whole, and lets the Todo's agents use the notes (FR-035).
import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { InlineMessage } from "@/components/ui/inline-message"
import { raiseNotice } from "@/lib/notices"
import { takeTodoOn, useTodoAuthors, type TodoAuthors, type TodoWords } from "./api"
import { CHANGED, ReadBox, useRead, useSettled } from "./read-first"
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
  phone: boolean
  held: Extract<TodoAuthors, { state: "unrecorded" }>
  replace: (next: TodoAuthors) => void
  reread: () => Promise<void>
  onClose: () => void
}

function Review({ todoId, phone, held, replace, reread, onClose }: ReviewProps) {
  const read = useRead(held.fingerprint)
  const settled = useSettled(held.fingerprint)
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
        <DialogTitle>Let this Todo’s agents use your notes?</DialogTitle>
        <DialogDescription>
          Nobody is recorded as having written this. Read it first. If somebody changes it later, you may have to allow it again, and chats already started on it stay kept out.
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

export function TodoNotesLine({ todoId, phone, className }: { todoId: string; phone: boolean; className?: string }) {
  const { data, replace, reread } = useTodoAuthors(todoId)
  const [reviewing, setReviewing] = useState(false)
  if (!data || data.state === "clear") return null
  return (
    <>
      <InlineMessage level="info" className={className} data-kept-out-todo={data.state}>
        {KEPT} {todoWhy(data.state)}
        {data.state === "unrecorded" && (
          <>
            {" "}
            <button type="button" onClick={() => setReviewing(true)} className="focus-outline cursor-pointer rounded-[var(--radius-sm)] border-0 bg-transparent p-0 font-[var(--weight-medium)] text-[var(--accent)]">Review</button>
          </>
        )}
      </InlineMessage>
      {reviewing && data.state === "unrecorded" && (
        <Review todoId={todoId} phone={phone} held={data} replace={replace} reread={reread} onClose={() => setReviewing(false)} />
      )}
    </>
  )
}
