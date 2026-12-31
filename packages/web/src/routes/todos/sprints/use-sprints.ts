import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { sprintApi as api, type SprintWire } from "@/lib/sprint-api"
import { ApiError } from "@/lib/api"
import { TODO_QUERY_FRESHNESS, TODO_WRITE_KEY } from "@/lib/query-keys"
import { operatorSafeTodoError } from "@/lib/todos"

/* Sprints on the web: the registry query and every write against it.
 *
 * The registry lives under the "work-items" key on purpose. Moving a Todo
 * changes a sprint's open/total counts, and every Todo change already
 * invalidates ["work-items"], so the counts follow without a sprint event of
 * their own. Each write invalidates the same root, because a sprint write
 * moves Todos (complete, delete) or changes what a sprint filter matches. */

export const SPRINTS_QUERY_KEY = ["work-items", "sprints"] as const

export function useSprints(enabled = true) {
  return useQuery({
    queryKey: SPRINTS_QUERY_KEY,
    queryFn: async (): Promise<SprintWire[]> => (await api.listSprints()).sprints,
    enabled,
    ...TODO_QUERY_FRESHNESS,
  })
}

/** The sprint a `sprint` filter value names: an id, or `active` for the running one. */
export function resolveSprintFilter(sprints: SprintWire[] | undefined, value: string | undefined): SprintWire | undefined {
  if (!value || value === "none") return undefined
  if (value === "active") return sprints?.find((s) => s.status === "active")
  return sprints?.find((s) => s.id === value || s.name.toLowerCase() === value.toLowerCase())
}

/** Human date range for a sprint, or null when it has no dates. */
export function sprintDates(sprint: Pick<SprintWire, "startsAt" | "endsAt">): string | null {
  const fmt = (day: string) =>
    new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" })
  if (sprint.startsAt && sprint.endsAt) return `${fmt(sprint.startsAt)} – ${fmt(sprint.endsAt)}`
  if (sprint.endsAt) return `ends ${fmt(sprint.endsAt)}`
  if (sprint.startsAt) return `from ${fmt(sprint.startsAt)}`
  return null
}

function useSprintWrite<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: fn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["work-items"] })
      void qc.invalidateQueries({ queryKey: ["work-item"] })
    },
  })
}

export function useCreateSprint() {
  return useSprintWrite((input: { name: string; goal?: string | null; startsAt?: string | null; endsAt?: string | null }) =>
    api.createSprint(input))
}

export function useUpdateSprint() {
  return useSprintWrite(({ id, ...input }: { id: string; name?: string; goal?: string | null; startsAt?: string | null; endsAt?: string | null }) =>
    api.updateSprint(id, input))
}

export function useStartSprint() {
  return useSprintWrite((id: string) => api.startSprint(id))
}

export function useCompleteSprint() {
  return useSprintWrite(({ id, carryTo, startNext }: { id: string; carryTo: string | null; startNext?: boolean }) =>
    api.completeSprint(id, { carryTo, startNext }))
}

export function useDeleteSprint() {
  return useSprintWrite((id: string) => api.deleteSprint(id))
}

/** Move one top-level Todo into a sprint (id), or out with null. */
export function useSetWorkItemSprint() {
  return useSprintWrite(({ id, sprint }: { id: string; sprint: string | null }) => api.setWorkItemSprint(id, sprint))
}

/** What the Sprint chip reads for one chosen entry. A sprint the registry no longer lists
 *  still reads as set, so the operator can see why the board is empty. */
export function sprintEntryLabel(value: string, sprints: SprintWire[] | undefined): string {
  if (value === "none") return "No sprint"
  const sprint = resolveSprintFilter(sprints, value)
  if (value === "active") return sprint ? `${sprint.name} (active)` : "Active sprint"
  return sprint?.name ?? "Sprint"
}

/** What the Sprint chip reads when set: the one entry, two joined, or the first and a count. */
export function sprintFilterLabel(values: readonly string[] | undefined, sprints: SprintWire[] | undefined): string | undefined {
  if (!values || values.length === 0) return undefined
  const labels = values.map((value) => sprintEntryLabel(value, sprints))
  return labels.length <= 2 ? labels.join(", ") : `${labels[0]} +${labels.length - 1}`
}

/** Chosen entries the menu has no row for (a closed sprint past the newest five, a deleted sprint, a stale link), so each
 *  can still be unticked. */
export function unlistedSprintEntries(selected: readonly string[] | undefined, sprints: SprintWire[] | undefined): string[] {
  const offered = sprintChoices(sprints)
  return (selected ?? []).filter((entry) =>
    entry !== "active" && entry !== "none" && !offered.some((s) => s.id === entry || s.name.toLowerCase() === entry.toLowerCase()))
}

/** Whether a chosen entry names the sprint `value` (an id, `active` or `none`): the same word, or the sprint's id or name. */
function entryMatches(entry: string, value: string, sprints: SprintWire[] | undefined): boolean {
  if (entry === value) return true
  const sprint = sprints?.find((s) => s.id === value)
  return !!sprint && (entry === sprint.id || entry.toLowerCase() === sprint.name.toLowerCase())
}

/** Whether the selection holds `value`, however a link spelled it (an id or a sprint's name). */
export function sprintSelected(selected: readonly string[] | undefined, value: string, sprints: SprintWire[] | undefined): boolean {
  return (selected ?? []).some((entry) => entryMatches(entry, value, sprints))
}

/** The selection with `value` added, or taken out when it is already in. Empty reads as no filter. */
export function toggleSprintFilter(selected: readonly string[] | undefined, value: string, sprints?: SprintWire[]): string[] | undefined {
  const current = selected ?? []
  const next = sprintSelected(current, value, sprints) ? current.filter((entry) => !entryMatches(entry, value, sprints)) : [...current, value]
  return next.length > 0 ? next : undefined
}

/** The sprints a filter offers: every open one, then the five most recently
 *  closed (the registry lists closed sprints newest first). The desktop chip
 *  labels the two groups; the phone sheet lists them in one run. */
export function splitSprintChoices(sprints: SprintWire[] | undefined): { open: SprintWire[]; closed: SprintWire[] } {
  const all = sprints ?? []
  return { open: all.filter((s) => s.status !== "closed"), closed: all.filter((s) => s.status === "closed").slice(0, 5) }
}

export function sprintChoices(sprints: SprintWire[] | undefined): SprintWire[] {
  const { open, closed } = splitSprintChoices(sprints)
  return [...open, ...closed]
}

/** A finished Todo in a closed sprint is that sprint's record: the gateway
 *  refuses to move it, so no menu offers to. */
export function keptByClosedSprint(status: string, sprint: { status: string } | null | undefined): boolean {
  return sprint?.status === "closed" && (status === "done" || status === "cancelled")
}

/** A sprint refusal in the gateway's own words. Every 4xx the sprint routes
 *  send is written for the operator — "a sprint named X already exists", "X is
 *  done in closed sprint Y, which keeps it" — so it says more than a generic
 *  fallback could. Anything else goes through the Todo-safe mapping. */
export function sprintErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.message.trim()) return error.message
  return operatorSafeTodoError(error, fallback)
}
