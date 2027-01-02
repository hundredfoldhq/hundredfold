// The jobs and hooks kept from the operator's notes, each with its whole prompt and its own button. There is no button
// for all of them: each prompt has to be seen.
import { useEffect, useId, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { ChevronLeft } from "@/components/ui/icon"
import { InlineMessage } from "@/components/ui/inline-message"
import { raiseNotice } from "@/lib/notices"
import { KEPT_OUT_KEY, takeOn, useKeptOut, type JobOrHook, type JobOrHookKind } from "./api"
import { KIND_NAMES, TITLE, whoWrote } from "./words"

function useTakeOn(item: JobOrHook) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => takeOn(item),
    onSuccess: async (answer) => {
      if ("changed" in answer) {
        client.setQueryData<JobOrHook[]>(KEPT_OUT_KEY, (list) => list?.map((one) => (one.ref === item.ref && one.kind === item.kind ? answer.changed : one)))
        return
      }
      raiseNotice({ key: `taken-on:${item.kind}:${item.ref}`, level: "success", title: `${item.name}: its agents can use your notes now.` })
      await client.invalidateQueries({ queryKey: KEPT_OUT_KEY })
    },
  })
}

function Entry({ item, named }: { item: JobOrHook; named: boolean }) {
  const heading = useId()
  const box = useRef<HTMLLIElement>(null)
  // The text first drawn. Any other since, by a refused press or a fresh read, is said to be new.
  const [first] = useState(item.fingerprint)
  const take = useTakeOn(item)
  useEffect(() => { if (named) box.current?.scrollIntoView?.({ block: "start" }) }, [named])
  return (
    <li ref={box} aria-labelledby={heading} aria-current={named || undefined} data-take-on={`${item.kind}/${item.ref}`} className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--separator)] p-4 aria-[current]:border-[var(--accent)]">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 id={heading} className="m-0 min-w-0 break-words text-[length:var(--text-subheadline)] font-[var(--weight-semibold)]">{item.name}</h2>
        <span className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{KIND_NAMES[item.kind]}</span>
      </div>
      {item.fingerprint !== first && <InlineMessage level="warning" className="mt-2">The prompt changed while you were reading. This is the new text.</InlineMessage>}
      <pre className="mt-2 whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-surface-secondary p-3 font-mono text-[length:var(--text-caption1)] leading-relaxed text-[var(--text-primary)]">{item.prompt}</pre>
      {item.writers.length > 0 && <p className="mt-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{whoWrote(item)}</p>}
      <Button variant="secondary" className="mt-3 h-auto min-h-11 whitespace-normal" disabled={take.isPending} onClick={() => take.mutate()}>
        Let its agents use my notes
      </Button>
      {take.isError && <InlineMessage level="error" className="mt-2">That did not work. Try again.</InlineMessage>}
    </li>
  )
}

function Entries({ open }: { open: { kind: JobOrHookKind; ref: string } | null }) {
  const { data, isPending, isError } = useKeptOut()
  const quiet = (words: string) => <p className="mt-6 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{words}</p>
  if (data === null) return quiet("This list is not available.")
  if (!data) return quiet(isError ? "The list could not be loaded." : isPending ? "Loading…" : "This list is not available.")
  if (data.length === 0) return quiet("Every job and hook can use your notes.")
  return (
    <>
      <p className="mt-2 text-pretty text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Nobody is recorded as having written these prompts, or somebody else did. Read a prompt before you let its agents use your notes. If it changes later, you have to allow it again.
      </p>
      <ul className="mt-5 flex list-none flex-col gap-3 p-0">
        {data.map((item) => <Entry key={`${item.kind}/${item.ref}`} item={item} named={open?.ref === item.ref && open.kind === item.kind} />)}
      </ul>
    </>
  )
}

export function TakeOnPage({ open }: { open: { kind: JobOrHookKind; ref: string } | null }) {
  return (
    <div data-take-on-page data-scrollable className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto w-full max-w-[720px] px-5 pb-12 pt-6">
        <Link to="/notes" className="focus-outline inline-flex min-h-11 items-center gap-1 rounded-[var(--radius-sm)] text-[length:var(--text-footnote)] text-[var(--accent)]">
          <ChevronLeft size={16} aria-hidden />Notes
        </Link>
        <h1 className="mt-1 text-pretty text-[length:var(--text-title2)] font-[var(--weight-bold)] leading-[var(--leading-tight)]">{TITLE}</h1>
        <Entries open={open} />
      </div>
    </div>
  )
}
