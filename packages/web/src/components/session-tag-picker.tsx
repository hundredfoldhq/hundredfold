import { useMemo, type RefObject } from "react"
import { useQuery } from "@tanstack/react-query"
import { activeSessionTag, insertSessionTag } from "@hundredfold/gateway-events"
import { api, type Employee } from "@/lib/api"
import { getWorkItemSessionTree, sessionTreeQueryKey } from "@/lib/session-tree-api"
import {
  filterSessionTagCandidates,
  mergeSessionTagCandidates,
  searchedSessionCandidates,
  todoSessionCandidates,
  type SessionTagCandidate,
} from "@/lib/session-tag-candidates"
import { useTokenPicker, type TokenPicker } from "./token-picker"

/* The `~` session picker for a Todo's comment composer. While the caret sits at the end of a `~query` it
 * offers this Todo's sessions (linked, detached, and those they spawned) that match, then any other session
 * a search finds by id, employee or title. Choosing one writes the tag the gateway delivers by: `~` and the
 * first eight characters of its id. */

/** A search is not worth a request until there is something to match. */
const MIN_SEARCH_CHARS = 3

function useSessionTagCandidates(todoId: string | undefined, byName: ReadonlyMap<string, Employee>, enabled: boolean) {
  const { data: tree } = useQuery({
    queryKey: sessionTreeQueryKey(todoId ?? ""),
    queryFn: () => getWorkItemSessionTree(todoId!),
    enabled: enabled && !!todoId,
    staleTime: 10_000,
  })
  const ofTodo = useMemo(() => todoSessionCandidates(tree, byName), [tree, byName])
  return function useCandidates(query: string | null): SessionTagCandidate[] {
    const search = enabled && query !== null && query.length >= MIN_SEARCH_CHARS ? query : null
    const { data: found } = useQuery({
      queryKey: ["work-item-sessions", "tag-search", search ?? ""],
      queryFn: () => api.searchSessions(search!),
      enabled: search !== null,
      staleTime: 10_000,
    })
    return useMemo(() => {
      if (!enabled || query === null) return []
      const searched = searchedSessionCandidates(found ?? [], byName).filter((c) => c.id.toLowerCase().startsWith(query.toLowerCase()) || c.employee?.toLowerCase().includes(query.toLowerCase()) || c.title?.toLowerCase().includes(query.toLowerCase()))
      return mergeSessionTagCandidates(filterSessionTagCandidates(ofTodo, query), searched)
    }, [query, found, ofTodo, byName, enabled])
  }
}

export function useSessionTagPicker({
  value,
  setValue,
  todoId,
  employees,
  enabled = true,
  textareaRef,
}: {
  value: string
  setValue: (value: string) => void
  /** The Todo whose sessions lead the list. Without one the picker offers only what a search finds. */
  todoId: string | undefined
  /** False where the commenter may not tag a session (a board member): the picker offers nothing. */
  enabled?: boolean
  employees: ReadonlyMap<string, Employee>
  textareaRef: RefObject<HTMLTextAreaElement | null>
}): TokenPicker {
  const useCandidates = useSessionTagCandidates(todoId, employees, enabled)
  return useTokenPicker<SessionTagCandidate>({
    value,
    setValue,
    textareaRef,
    find: activeSessionTag,
    useCandidates,
    insert: (text, start, caret, candidate) => insertSessionTag(text, start, caret, candidate.id),
    renderList: ({ id, candidates, selected, onChoose }) => <SessionTagList id={id} candidates={candidates} selected={selected} onChoose={onChoose} />,
  })
}

function SessionTagList({
  id,
  candidates,
  selected,
  onChoose,
}: {
  id: string
  candidates: SessionTagCandidate[]
  selected: number
  onChoose: (candidate: SessionTagCandidate) => void
}) {
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="Tag a session"
      data-testid="session-tag-picker"
      className="absolute inset-x-0 bottom-full z-30 mb-1 max-h-[240px] overflow-y-auto rounded-[14px] bg-[var(--bg-secondary)] p-1 shadow-[var(--shadow-card)]"
    >
      {candidates.map((candidate, i) => (
        <li
          key={candidate.id}
          id={`${id}-${candidate.id}`}
          role="option"
          aria-selected={i === selected}
          data-testid={`session-tag-option-${candidate.id.slice(0, 8)}`}
          // mousedown, not click: the textarea must keep focus and its caret.
          onMouseDown={(event) => {
            event.preventDefault()
            onChoose(candidate)
          }}
          className={`flex cursor-pointer items-baseline gap-2 rounded-[10px] px-2.5 py-1.5 text-[13.5px] max-[700px]:min-h-[34px] ${
            i === selected ? "bg-[var(--fill-secondary)]" : ""
          }`}
        >
          <span className="font-medium text-[var(--text-primary)]">{candidate.employeeName}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">{candidate.title ?? ""}</span>
          {candidate.detached && <span className="flex-none text-[11px] text-[var(--text-quaternary)]">detached</span>}
          {candidate.status && <span className="flex-none text-[11px] text-[var(--text-tertiary)]">{candidate.status}</span>}
          <span className="flex-none text-[12px] text-[var(--text-tertiary)]">~{candidate.id.slice(0, 8)}</span>
        </li>
      ))}
    </ul>
  )
}
