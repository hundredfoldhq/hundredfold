/* The six filter fields: what each is set to, in words, and the panel that sets it. */
import type { ReactNode } from "react"
import { useProjectList } from "@/hooks/use-projects"
import type { MemoryStoreWire, MemoryWho } from "@/lib/memory-api"
import { parseDateRange } from "@/lib/todo-filter-params"
import { LazyDatePanel } from "@/routes/todos/filter-panels-lazy"
import { WRITTEN_CHOICES, type MemoryFilters } from "./filters"
import { KindPanel, ProjectPanel, SourcePanel, StrengthPanel, WriterPanel, type PanelProps } from "./filter-panels"
import { KIND_WORD, shortDate, STRENGTH, unseenWriter, whoName } from "./labels"

export type FieldId = "kind" | "writer" | "written" | "strength" | "project" | "source"

export interface FilterField {
  id: FieldId
  label: string
  /** What it is set to, or null: nothing. */
  value: string | null
  /** What it reads while unset. */
  unset: string
  clear: MemoryFilters
  panel: (done: () => void, touch: boolean) => ReactNode
}

interface Context extends PanelProps {
  stores: readonly MemoryStoreWire[]
  seen: ReadonlyMap<string, MemoryWho>
}

function writtenWords(value: string): string {
  const named = WRITTEN_CHOICES.find((choice) => choice.value === value)
  if (named) return named.label
  const range = parseDateRange(value)!
  const day = (iso: string) => shortDate(`${iso}T12:00:00`)
  if (range.from && range.to) return `${day(range.from)} to ${day(range.to)}`
  return range.from ? `From ${day(range.from)}` : `Until ${day(range.to!)}`
}

function useProjectWords(refs: readonly string[]): string | null {
  const projects = useProjectList(refs.length > 0)
  if (refs.length === 0) return null
  const first = projects.find((project) => project.ref === refs[0])?.name ?? refs[0]!.slice(refs[0]!.indexOf(":") + 1)
  return refs.length > 1 ? `${first} +${refs.length - 1}` : first
}

export function useFilterFields({ filters, onChange, stores, seen }: Context): FilterField[] {
  const panel = { filters, onChange }
  const projects = useProjectWords(filters.projects)
  const writer = filters.writer ? seen.get(filters.writer) : undefined
  return [
    {
      id: "kind", label: "Kind", unset: "Any", value: filters.kind && KIND_WORD[filters.kind], clear: { ...filters, kind: null },
      panel: () => <KindPanel {...panel} />,
    },
    {
      id: "writer", label: "Writer", unset: "Anyone", clear: { ...filters, writer: null },
      value: filters.writer && (writer ? whoName(writer) : unseenWriter(filters.writer)),
      panel: () => <WriterPanel {...panel} seen={seen} />,
    },
    {
      id: "written", label: "Written", unset: "Any time", value: filters.written && writtenWords(filters.written), clear: { ...filters, written: null },
      panel: (done, touch) => (
        <LazyDatePanel
          label="Written" choices={WRITTEN_CHOICES} value={filters.written ?? undefined} range touch={touch}
          onChange={(written) => onChange({ ...filters, written: written ?? null })} onDone={done} onFailed={done}
        />
      ),
    },
    {
      id: "strength", label: "Strength", unset: "Any", clear: { ...filters, strength: null },
      value: filters.strength && STRENGTH.find((band) => band.band === filters.strength)!.word,
      panel: () => <StrengthPanel {...panel} />,
    },
    {
      id: "project", label: "Project", unset: "Any", value: projects, clear: { ...filters, projects: [] },
      panel: (_done, touch) => <ProjectPanel {...panel} stores={stores} touch={touch} />,
    },
    {
      id: "source", label: "Todo or session", unset: "Any", clear: { ...filters, todo: null, session: null },
      value: filters.todo ?? (filters.session ? "One session" : null),
      panel: (done) => <SourcePanel {...panel} onDone={done} />,
    },
  ]
}
