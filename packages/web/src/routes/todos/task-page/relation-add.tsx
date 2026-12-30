import { useEffect, useRef, useState } from "react"
import { X } from "@/components/ui/icon"
import { InlineMessage } from "@/components/ui/inline-message"
import { api, type WorkItemCompactWire, type WorkItemStatusWire } from "@/lib/api"
import { kindHint, KIND_WORDS, type OrderKind } from "@/lib/orders"
import { useOrderSearch } from "@/routes/calendar/orders/use-order-search"
import { StatusCircle } from "../state-glyph"
import type { RelationDisplayKind, RelationEditing } from "./relations"
import type { TodoOrders } from "./use-todo-orders"

/* Adding a relation: the kind, then a Todo found by what is typed. The two calendar orders are kinds here too, saved
 * through the calendar; a refusal of one is said here, with what was typed left as it was. */

type AddKind = RelationDisplayKind | OrderKind

const LINK_KINDS: Array<{ key: AddKind; label: string }> = [
  { key: "blocks", label: "Blocks" },
  { key: "blocked-by", label: "Blocked by" },
  { key: "relates", label: "Relates to" },
  { key: "duplicates", label: "Duplicates" },
]
const ORDER_KINDS: Array<{ key: AddKind; label: string }> = [
  { key: "after", label: KIND_WORDS.after },
  { key: "must_after", label: KIND_WORDS.must_after },
]

const isOrderKind = (kind: AddKind): kind is OrderKind => kind === "after" || kind === "must_after"

interface Found { id: string; title: string; status: string }

/** Saving an order from the form: what was refused is kept to be said, and a second press waits for the first. */
function useAddOrder(todo: TodoOrders | undefined) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const add = async (kind: OrderKind, found: Found): Promise<boolean> => {
    setState({ busy: true, error: null })
    try {
      await todo!.apply!([{ do: "set", kind, end: { type: "todo", ...found } }])
      setState({ busy: false, error: null })
      return true
    } catch (cause) {
      setState({ busy: false, error: cause instanceof Error ? cause.message : "Couldn't save that change" })
      return false
    }
  }
  return { ...state, add, clear: () => setState({ busy: false, error: null }) }
}

/** The Todos on offer for this kind, never the Todo itself. */
function useFound(id: string, kind: AddKind, query: string): { results: Found[]; failed: boolean } {
  const ordering = isOrderKind(kind)
  const links = useRelationSearch(id, ordering ? "" : query)
  const orders = useOrderSearch(ordering ? query : "")
  if (!ordering) return { results: links, failed: false }
  return { results: orders.results.flatMap((end) => (end.type === "todo" && end.id !== id ? [end] : [])).slice(0, 8), failed: orders.failed }
}

interface AddFormProps {
  id: string
  editing: RelationEditing
  todo?: TodoOrders
  /** Told of the earlier one of an order that was added. */
  onAdded: (earlier: string) => void
}

/** What the form holds: the kind, what is typed, and what picking a Todo does. */
function useAddForm({ id, editing, todo, onAdded }: AddFormProps) {
  const kinds = [...(editing.onAdd ? LINK_KINDS : []), ...(todo?.apply ? ORDER_KINDS : [])]
  const [kind, setKind] = useState<AddKind>(kinds[0].key)
  const [query, setQuery] = useState("")
  const saving = useAddOrder(todo)
  const addOrder = async (order: OrderKind, other: Found) => {
    if (saving.busy || !await saving.add(order, other)) return
    editing.onCancelAdd()
    onAdded(other.id)
  }
  const submit = (other: Found) => {
    if (isOrderKind(kind)) return void addOrder(kind, other)
    if (kind === "blocked-by") editing.onAdd!(other.id, "blocks", id)
    else editing.onAdd!(id, kind, other.id)
    editing.onCancelAdd()
  }
  return {
    kinds, kind, query, submit, error: saving.error,
    choose(next: AddKind) { setKind(next); saving.clear() },
    type(next: string) { setQuery(next); saving.clear() },
  }
}

function KindPills({ form, onCancel }: { form: ReturnType<typeof useAddForm>; onCancel: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-1.5">
      {form.kinds.map((option) => (
        <button
          key={option.key}
          type="button"
          data-testid={`relation-kind-${option.key}`}
          aria-pressed={form.kind === option.key}
          onClick={() => form.choose(option.key)}
          className={`focus-outline h-6 rounded-full px-2.5 text-[11.5px] font-medium outline-none pointer-coarse:h-9 ${
            form.kind === option.key
              ? "bg-[var(--fill-secondary)] text-[var(--text-primary)]"
              : "text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)]"
          }`}
        >
          {option.label}
        </button>
      ))}
      <button
        type="button"
        aria-label="Cancel adding a relation"
        data-testid="relation-add-cancel"
        onClick={onCancel}
        className="focus-outline ml-auto grid size-6 flex-none place-items-center rounded-md text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)] pointer-coarse:size-9"
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  )
}

function Results({ results, onPick }: { results: Found[]; onPick: (item: Found) => void }) {
  if (results.length === 0) return null
  return (
    <div className="mt-1.5 flex flex-col">
      {results.map((item) => (
        <button
          key={item.id}
          type="button"
          data-testid={`relation-result-${item.id}`}
          onClick={() => onPick(item)}
          className="focus-outline flex min-h-8 items-center gap-2 rounded-lg px-2 text-left text-[13px] outline-none hover:bg-[var(--fill-tertiary)] pointer-coarse:min-h-11"
        >
          <StatusCircle status={item.status as WorkItemStatusWire} size={16} />
          <span className="text-[11px] text-[var(--text-tertiary)]" style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>
            {item.id}
          </span>
          <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">{item.title}</span>
        </button>
      ))}
    </div>
  )
}

export function AddForm(props: AddFormProps) {
  const { id, editing } = props
  const form = useAddForm(props)
  const { results, failed } = useFound(id, form.kind, form.query)
  const inputRef = useRef<HTMLInputElement>(null)

  // A frame later: asked for from the More menu, the closing menu hands focus back to its button first.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [editing.addRequest])

  return (
    <div
      className="-mx-2.5 rounded-[10px] bg-[var(--fill-quaternary)] p-2"
      data-testid="relation-add-form"
      onKeyDown={(e) => {
        if (e.key === "Escape") editing.onCancelAdd()
      }}
    >
      <KindPills form={form} onCancel={editing.onCancelAdd} />
      {isOrderKind(form.kind) && <p data-testid="relation-kind-hint" className="px-1 pb-1.5 text-[11.5px] leading-snug text-[var(--text-tertiary)]">{kindHint(form.kind, "todo")}</p>}
      <input
        ref={inputRef}
        value={form.query}
        onChange={(e) => form.type(e.target.value)}
        placeholder="Search todos…"
        aria-label="Search todos to relate"
        data-testid="relation-search"
        className="w-full rounded-full bg-[var(--fill-tertiary)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)] pointer-coarse:py-2.5 pointer-coarse:text-[16px]"
      />
      {form.error && <InlineMessage level="warning" role="alert" className="mt-1.5 text-[12px]">{form.error}</InlineMessage>}
      {failed && <p className="px-2 pt-1.5 text-[11.5px] text-[var(--text-tertiary)]">Couldn&apos;t search Todos. Try again.</p>}
      <Results results={results} onPick={form.submit} />
    </div>
  )
}

/** Todos matching what is typed, never the Todo itself; nothing until two characters are typed. */
function useRelationSearch(id: string, query: string): WorkItemCompactWire[] {
  const [results, setResults] = useState<WorkItemCompactWire[]>([])
  useEffect(() => {
    const text = query.trim()
    if (text.length < 2) {
      setResults([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void api
        .searchWorkItems({ text, limit: 6 })
        .then((page) => {
          if (!cancelled) setResults(page.workItems.filter((item) => item.id !== id))
        })
        .catch(() => {
          if (!cancelled) setResults([])
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, id])
  return results
}
