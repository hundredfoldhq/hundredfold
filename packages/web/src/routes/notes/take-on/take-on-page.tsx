// The jobs and hooks kept from the operator's notes, each with its whole prompt and its own button. There is no button
// for all of them: each prompt has to be seen. So a press counts only for words that have been under it: an entry keeps
// its place until the page is left, new words leave the button off until they are said to be read, and nothing is counted
// just after the words on the page changed.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ChevronLeft } from "@/components/ui/icon"
import { InlineMessage } from "@/components/ui/inline-message"
import { KEPT_OUT_KEY, takeOn, useKeptOut, type JobOrHook, type JobOrHookKind } from "./api"
import { KIND_NAMES, TITLE, whoWrote } from "./words"

/** How long after the words on the page change before a press counts: it may have been meant for what was there. */
export const SETTLE_MS = 800

const keyOf = (item: JobOrHook): string => `${item.kind}/${item.ref}`

interface Standing { item: JobOrHook; left: boolean }

/** The entries in the order first drawn: one that is no longer kept out stays where it was, and a new one goes last. */
function standing(before: readonly Standing[], data: readonly JobOrHook[]): Standing[] {
  const now = new Map(data.map((one) => [keyOf(one), one]))
  const held = before.map(({ item }): Standing => {
    const next = now.get(keyOf(item))
    now.delete(keyOf(item))
    return next ? { item: next, left: false } : { item, left: true }
  })
  return [...held, ...[...now.values()].map((item) => ({ item, left: false }))]
}

/** Whether these words have been on the page long enough for a press to be about them. */
function useSettled(words: string): () => boolean {
  const since = useRef(0)
  useLayoutEffect(() => { since.current = Date.now() }, [words])
  return () => Date.now() - since.current >= SETTLE_MS
}

function useTakeOn() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: takeOn,
    onSuccess: (answer, asked) => {
      if ("changed" in answer) {
        client.setQueryData<JobOrHook[]>(KEPT_OUT_KEY, (list) => list?.map((one) => (keyOf(one) === keyOf(asked) ? answer.changed : one)))
        return
      }
      void client.invalidateQueries({ queryKey: KEPT_OUT_KEY })
    },
  })
}

/** Whether these words are new since the entry was drawn, and since they were last said to be read. */
function useRead(words: string) {
  const [first] = useState(words)
  const [read, setRead] = useState(first)
  return { unread: words !== read, changed: words !== read || words !== first, setRead }
}

type Read = ReturnType<typeof useRead>

const Done = ({ words }: { words: string }) => <p role="status" className="mt-3 flex min-h-11 items-center text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{words}</p>

/** The button, or what became of the entry. Both take the same room, so that nothing below moves. */
function Allow({ item, left, settled, read }: Standing & { settled: () => boolean; read: Read }) {
  const take = useTakeOn()
  if (take.data !== undefined && "taken" in take.data && take.variables?.fingerprint === item.fingerprint) return <Done words="You let its agents use your notes." />
  if (left) return <Done words="It is no longer on this list." />
  return (
    <>
      {read.changed && (
        <label className="mt-3 flex min-h-11 items-center gap-2 text-[length:var(--text-footnote)]">
          <Checkbox checked={!read.unread} onChange={(event) => { if (settled()) read.setRead(event.target.checked ? item.fingerprint : "") }} />
          I’ve read the new version
        </label>
      )}
      <Button variant="secondary" className="mt-3 h-auto min-h-11 whitespace-normal" disabled={take.isPending || read.unread} onClick={() => { if (settled()) take.mutate(item) }}>
        Let its agents use my notes
      </Button>
      {take.isError && <InlineMessage level="error" className="mt-2">That did not work. Try again.</InlineMessage>}
    </>
  )
}

function Prompt({ text }: { text: string | null }) {
  if (!text) return <p className="mt-2 rounded-[var(--radius-md)] bg-surface-secondary p-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">It has no prompt of its own.</p>
  return <pre className="mt-2 whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-surface-secondary p-3 font-mono text-[length:var(--text-caption1)] leading-relaxed text-[var(--text-primary)]">{text}</pre>
}

function Entry({ item, left, named, settled }: Standing & { named: boolean; settled: () => boolean }) {
  const heading = useId()
  const box = useRef<HTMLLIElement>(null)
  const read = useRead(item.fingerprint)
  useEffect(() => { if (named) box.current?.scrollIntoView?.({ block: "start" }) }, [named])
  return (
    <li ref={box} aria-labelledby={heading} aria-current={named || undefined} data-take-on={keyOf(item)} className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--separator)] p-4 aria-[current]:border-[var(--accent)]">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 id={heading} className="m-0 min-w-0 break-words text-[length:var(--text-subheadline)] font-[var(--weight-semibold)]">{item.name}</h2>
        <span className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{KIND_NAMES[item.kind]}</span>
      </div>
      {read.changed && <InlineMessage level="warning" className="mt-2">This changed while you were reading. Here it is as it is now.</InlineMessage>}
      <Prompt text={item.prompt} />
      {item.writers.length > 0 && <p className="mt-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{whoWrote(item)}</p>}
      <Allow item={item} left={left} settled={settled} read={read} />
    </li>
  )
}

function Entries({ open }: { open: { kind: JobOrHookKind; ref: string } | null }) {
  const { data, isPending, isError, isFetching, isFetchedAfterMount } = useKeptOut()
  // Nothing held from before this page opened is shown: it may have changed since.
  const fresh = isFetchedAfterMount ? data : undefined
  const [held, setHeld] = useState<{ from?: JobOrHook[]; list: Standing[] }>({ list: [] })
  if (fresh && held.from !== fresh) setHeld({ from: fresh, list: standing(held.list, fresh) })
  const settled = useSettled(held.list.map(({ item }) => `${keyOf(item)} ${item.fingerprint}`).join("\n"))
  const quiet = (words: string) => <p className="mt-6 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{words}</p>
  if (data === null) return quiet("This list is not available.")
  if (!held.from) return quiet(isError ? "The list could not be loaded." : isPending || isFetching ? "Loading…" : "This list is not available.")
  if (held.list.length === 0) return quiet("Every job and hook can use your notes.")
  return (
    <>
      <p className="mt-2 text-pretty text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Nobody is recorded as having written these prompts, or somebody else did. Read a prompt before you let its agents use your notes. If it changes later, you have to allow it again.
      </p>
      <ul className="mt-5 flex list-none flex-col gap-3 p-0">
        {held.list.map(({ item, left }) => <Entry key={keyOf(item)} item={item} left={left} named={open?.ref === item.ref && open.kind === item.kind} settled={settled} />)}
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
