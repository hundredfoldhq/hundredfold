/* Activity: what was done in the stores the viewer may read, refused requests among it, newest first. */
import { useMemo, useState } from "react"
import { memoryApi, type MemoryLineWire } from "@/lib/memory-api"
import { refused } from "@/lib/memory-refresh"
import type { ActivityFilters } from "./use-memory-address"
import { PAGE_SIZE } from "./filters"
import { isMasked, whoName } from "./labels"
import { useCursorPages } from "./use-memory"

export function activityQuery({ store, action, actor }: ActivityFilters & { store: string | null }, cursor?: string): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of [["store", store], ["action", action], ["actor", actor], ["cursor", cursor]] as const) if (value) params.set(key, value)
  params.set("limit", String(PAGE_SIZE))
  return params
}

export function useActivity(filters: ActivityFilters & { store: string | null }, enabled: boolean) {
  const { pages, ...list } = useCursorPages({
    name: "activity", key: JSON.stringify(filters), enabled,
    read: (cursor) => memoryApi.activity(activityQuery(filters, cursor)),
  })
  const read = useMemo(() => pages?.flatMap((page) => page.activity) ?? [], [pages])
  // Lines outlive a gateway that does not answer, but not the right to read them.
  const gone = refused(list.error)
  return { ...list, lines: gone ? [] : read, hasMore: !gone && list.hasMore }
}

export type Activity = ReturnType<typeof useActivity>

/**
 * Who has done something, on the lines loaded so far, by what the filter takes: an id, or the kind of an actor with
 * none. Someone the viewer is not told of is nobody in particular.
 */
export function useSeenActors(lines: readonly MemoryLineWire[]): ReadonlyMap<string, string> {
  const [seen] = useState(() => new Map<string, string>())
  for (const { actor } of lines) {
    if (actor && !isMasked(actor.id)) seen.set(actor.id ?? actor.kind, whoName(actor))
  }
  return seen
}
