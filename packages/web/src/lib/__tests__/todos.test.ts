import { describe, it, expect } from "vitest"
import { ApiError, TodoApiError, type WorkItemCompactWire, type WorkItemStatusWire } from "../api"
import { stateKeyOf, deriveNeedsYou, provenanceSuffix, provenanceLabel, compareRank, compareBoardOrder, clampDropIndex, dropRankNeighbours, rankBetween, dateBucketOf, groupHistory, isTodoVersionConflictError, isTodoIdempotencyConflictError, operatorSafeTodoError } from "../todos"
import { activeFilterCount, withField, withDate, dateOf, filtersToSearchParams, filtersFromSearchParams, hasFilterParams, readPersistedFilters, writePersistedFilters, BOARD_FILTERS_STORAGE_KEY, type TodoFilters } from "../todo-filters"

const NOW = Date.parse("2026-07-05T12:00:00.000Z")

function compact(over: Partial<WorkItemCompactWire> & { id: string; status: WorkItemStatusWire }): WorkItemCompactWire {
  return {
    title: over.title ?? over.id,
    assignee: over.assignee ?? null,
    department: over.department ?? null,
    source: over.source ?? "human",
    updatedAt: over.updatedAt ?? "2026-07-05T11:00:00.000Z",
    ...over,
    sourceRef: over.sourceRef ?? null,
  }
}

describe("stateKeyOf", () => {
  it("keeps the true glyph key — blocked stays itself, in_review maps to review", () => {
    expect(stateKeyOf("in_review")).toBe("review")
    expect(stateKeyOf("blocked")).toBe("blocked")
    expect(stateKeyOf("executing")).toBe("executing")
  })
})

describe("conditional edit errors", () => {
  it("classifies only the typed idempotency conflict code", () => {
    expect(isTodoIdempotencyConflictError(new TodoApiError(409, "private", "todo_idempotency_conflict"))).toBe(true)
    expect(isTodoIdempotencyConflictError(new TodoApiError(409, "private", "todo_version_conflict"))).toBe(false)
    expect(isTodoIdempotencyConflictError(new Error("TODO_IDEMPOTENCY_CONFLICT"))).toBe(false)
  })

  it.each([
    "todo_version_conflict",
    "WORK_ITEM_VERSION_CONFLICT",
  ])("classifies the explicit %s code as a version conflict", (code) => {
    expect(isTodoVersionConflictError(new TodoApiError(400, "private diagnostic", code))).toBe(true)
  })

  it.each([
    new TodoApiError(409, "generic conflict"),
    new TodoApiError(412, "generic precondition"),
    new TodoApiError(409, "different conflict", "todo_idempotency_conflict"),
    new Error("WORK_ITEM_VERSION_CONFLICT"),
  ])("does not route a non-version error to reconciliation", (error) => {
    expect(isTodoVersionConflictError(error)).toBe(false)
  })

  it.each([
    ["todo_idempotency_conflict", "This edit request conflicts with an earlier request. Reload remote to discard all local edits before starting a new edit."],
    ["todo_precondition_required", "This Todo requires a current version before it can be saved. Reload it and try again."],
    ["todo_invalid_version", "This Todo version is invalid. Reload it and try again."],
    ["todo_invalid_patch", "This Todo edit is invalid. Review the changed fields and try again."],
    ["todo_already_executing", "Someone is already working this Todo. Message their session instead of dispatching it again."],
  ])("uses closed safe copy for %s without exposing backend diagnostics", (code, safeCopy) => {
    const error = new TodoApiError(400, "SQLITE_BUSY /srv/private.db token=secret", code)

    expect(operatorSafeTodoError(error, "Safe fallback")).toBe(safeCopy)
    expect(error).toMatchObject({
      name: "TodoApiError",
      code,
      message: "SQLITE_BUSY /srv/private.db token=secret",
    })
    expect(operatorSafeTodoError(error, "Safe fallback")).not.toMatch(/SQLITE_BUSY|private\.db|secret/)
    expect(error).toBeInstanceOf(ApiError)
  })
})



describe("deriveNeedsYou", () => {
  it("preserves the server's updated-first order and only keeps attention items", () => {
    const items = [
      compact({ id: "blk1", status: "blocked" }),
      compact({ id: "review1", status: "in_review" }),
      compact({ id: "blk2", status: "blocked" }),
      compact({ id: "done1", status: "done" }),
    ]
    const set = deriveNeedsYou(items)
    expect(set.map((item) => item.id)).toEqual(["blk1", "blk2"])
    expect(set).toHaveLength(2)
  })
  it("is empty when nothing is blocked", () => {
    expect(deriveNeedsYou([compact({ id: "x", status: "executing" })])).toHaveLength(0)
  })

  // The board's "N waiting" reads this set, so a Todo waiting out a
  // quota window must not be counted as a Todo waiting on a person.
  it("drops an unexpired park, and keeps one that has run out or will not parse", () => {
    const ahead = new Date(NOW + 3_600_000).toISOString()
    const behind = new Date(NOW - 3_600_000).toISOString()
    const items = [
      compact({ id: "parked", status: "blocked", parkedUntil: ahead }),
      compact({ id: "expired", status: "blocked", parkedUntil: behind }),
      compact({ id: "unreadable", status: "blocked", parkedUntil: "whenever" }),
      compact({ id: "plain", status: "blocked" }),
    ]
    expect(deriveNeedsYou(items, NOW).map((item) => item.id)).toEqual(["expired", "unreadable", "plain"])
  })

  it("keeps recovering and manager lanes so they reach the dashboard groups", () => {
    const parked = new Date(NOW + 3_600_000).toISOString()
    const set = deriveNeedsYou([
      compact({ id: "rec-backlog", status: "backlog", attentionLane: "recovering" }),
      compact({ id: "rec-parked", status: "blocked", attentionLane: "recovering", parkedUntil: parked }),
      compact({ id: "mgr-review", status: "in_review", attentionLane: "manager" }),
      compact({ id: "plain-backlog", status: "backlog" }),
    ], NOW)
    expect(set.map((item) => item.id)).toEqual(["rec-backlog", "rec-parked", "mgr-review"])
  })
})



describe("provenance whisper", () => {
  it("parses the machine-minted sourceRef suffix for cron and workflow", () => {
    expect(provenanceSuffix("cron", "cron:daily-digest:2026-07-05T09:00:00Z")).toBe("daily-digest")
    expect(provenanceSuffix("workflow", "workflow:release-train:run_9")).toBe("release-train")
    expect(provenanceSuffix("human", "anything")).toBeNull()
    expect(provenanceSuffix("cron", null)).toBeNull()
  })
  it("labels provenance with the suffix when present and never leaks transport ids", () => {
    expect(provenanceLabel("cron", "cron:daily-digest:2026-07-05T09:00:00Z")).toBe("Cron · daily-digest")
    expect(provenanceLabel("human", null)).toBe("You")
    expect(provenanceLabel("workflow", "workflow:wi_private_def:run")).toBe("Workflow")
  })
})

describe("manual rank (design-todos §4.5/§7.3)", () => {
  it("orders ranked items ascending, ranked before unranked, unranked by updatedAt desc", () => {
    const a = compact({ id: "a", status: "backlog", rank: 2 })
    const b = compact({ id: "b", status: "backlog", rank: 1 })
    const c = compact({ id: "c", status: "backlog", updatedAt: "2026-07-05T10:00:00.000Z" })
    const d = compact({ id: "d", status: "backlog", updatedAt: "2026-07-05T11:30:00.000Z" })
    const sorted = [a, b, c, d].sort(compareRank)
    expect(sorted.map((i) => i.id)).toEqual(["b", "a", "d", "c"])
  })
  it("computes midpoints and open-ended edge ranks", () => {
    expect(rankBetween(1, 3)).toBe(2)
    expect(rankBetween(5, null)).toBe(5 + 1024)
    expect(rankBetween(null, 5)).toBe(5 - 1024)
    expect(rankBetween(null, null)).toBe(0)
  })
})

describe("filters (design-todos §4.3)", () => {
  it("round-trips through URL search params", () => {
    const f: TodoFilters = {
      status: "done",
      fields: {
        person: { values: ["@operator", "user:u1"] },
        agent: { values: ["hundredfold-dev"], not: true },
        label: { values: ["infra", "bug"] },
        sprint: { values: ["active", "none"] },
        priority: { values: ["3"] },
        source: { values: ["cron"], not: true },
        department: { values: ["platform"] },
      },
      date: "week",
      start: "later",
      due: "2026-12-20..2026-12-31",
      q: "digest",
    }
    expect(filtersFromSearchParams(filtersToSearchParams(f))).toEqual(f)
    expect(filtersFromSearchParams(new URLSearchParams("due=nonsense"))).toEqual({ status: "open" })
    // Defaults serialize to an empty string (clean URLs).
    expect(filtersToSearchParams({ status: "open" }).toString()).toBe("")
    expect(filtersToSearchParams({ status: "open", q: "wi_private_42" }).toString()).toBe("")
    expect(filtersFromSearchParams(new URLSearchParams("q=wi_private_42"))).toEqual({ status: "open" })
    expect(filtersFromSearchParams(new URLSearchParams())).toEqual({ status: "open" })
    // Garbage params are ignored, not thrown.
    expect(filtersFromSearchParams(new URLSearchParams("status=nope&source=bad&date=huh&start=soon&priority=9"))).toEqual({ status: "open" })
  })

  it("writes each field under its name, is-not under not.<name>, one param per value", () => {
    const params = filtersToSearchParams({
      status: "open",
      fields: { label: { values: ["a b", "c"] }, person: { values: ["@operator"], not: true } },
      start: "week",
    })
    expect(params.getAll("label")).toEqual(["a b", "c"])
    expect(params.getAll("not.person")).toEqual(["@operator"])
    expect(params.has("person")).toBe(false)
    expect(params.get("start")).toBe("week")
  })

  it("trims the free-text values, so a padded URL reads as the filter it names", () => {
    expect(filtersFromSearchParams(new URLSearchParams("agent=%20scout%20&person=%20user:u1%20&department=%20platform%20&label=%20build%20")))
      .toEqual({ status: "open", fields: { person: { values: ["user:u1"] }, agent: { values: ["scout"] }, department: { values: ["platform"] }, label: { values: ["build"] } } })
    // Whitespace alone is not a filter set to nothing — it is no filter at all.
    expect(filtersFromSearchParams(new URLSearchParams("agent=%20%20&person=%20%20"))).toEqual({ status: "open" })
  })

  it("counts set chips for the Clear control", () => {
    expect(activeFilterCount({ status: "open" })).toBe(0)
    expect(activeFilterCount({ status: "open", q: "roadmap" })).toBe(0)
    expect(activeFilterCount({ status: "done", fields: { agent: { values: ["x"] } }, date: "today" })).toBe(3)
    // Person and Agent are two filters, and count as two, however many values each holds.
    expect(activeFilterCount({ status: "open", fields: { person: { values: ["@operator", "user:u1"] }, agent: { values: ["x"], not: true } } })).toBe(2)
    expect(activeFilterCount({ status: "open", fields: { label: { values: ["infra"] } }, due: "week", start: "ready" })).toBe(3)
    // An empty list is not a filter.
    expect(activeFilterCount({ status: "open", fields: { label: { values: [] } } })).toBe(0)
  })

  it("leaves a department filter held on a department board out of the count, since it is not applied there", () => {
    const held: TodoFilters = { status: "open", fields: { department: { values: ["platform"] } } }
    expect(activeFilterCount(held)).toBe(1)
    expect(activeFilterCount(held, { hideDepartment: true })).toBe(0)
  })

  it("sets and clears a field, and a date, without touching the rest", () => {
    const base: TodoFilters = { status: "open", q: "x", fields: { agent: { values: ["a"] } } }
    const withLabel = withField(base, "label", { values: ["bug"], not: true })
    expect(withLabel.fields).toEqual({ agent: { values: ["a"] }, label: { values: ["bug"], not: true } })
    expect(withField(withLabel, "label", undefined).fields).toEqual({ agent: { values: ["a"] } })
    expect(withField(base, "agent", { values: [] })).toEqual({ status: "open", q: "x" })
    expect(withDate(base, "start", "ready").start).toBe("ready")
    expect(withDate(withDate(base, "due", "overdue"), "due", undefined)).toEqual(base)
    expect(withDate(base, "updated", "week").date).toBe("week")
    expect(dateOf(withDate(base, "updated", "week"), "updated")).toBe("week")
  })
})

describe("filters written before the multi-value fields", () => {
  it("still open the same view: assignee=, a single label=, repeated sprint=, due=week", () => {
    expect(filtersFromSearchParams(new URLSearchParams("label=bug&due=week"))).toEqual({ status: "open", fields: { label: { values: ["bug"] } }, due: "week" })
    expect(filtersFromSearchParams(new URLSearchParams("sprint=active&sprint=none&sprint=spr_1")))
      .toEqual({ status: "open", fields: { sprint: { values: ["active", "none", "spr_1"] } } })
    expect(filtersFromSearchParams(new URLSearchParams("assignee=scout&person=@operator&department=ops&source=cron&date=month")))
      .toEqual({ status: "open", fields: { agent: { values: ["scout"] }, person: { values: ["@operator"] }, department: { values: ["ops"] }, source: { values: ["cron"] } }, date: "month" })
  })

  it("reads the on/off Start option as Can start now", () => {
    expect(filtersFromSearchParams(new URLSearchParams("startable=true"))).toEqual({ status: "open", start: "ready" })
    expect(filtersFromSearchParams(new URLSearchParams("startable=false"))).toEqual({ status: "open" })
  })

  it("reads each old due window as the gateway's word of the same name", () => {
    for (const word of ["overdue", "today", "week", "month"]) {
      expect(filtersFromSearchParams(new URLSearchParams(`due=${word}`)).due).toBe(word)
    }
  })

  it("reads a stored copy the same way, and writes the new vocabulary back", () => {
    const storage = {
      getItem: (key: string) => (key === BOARD_FILTERS_STORAGE_KEY ? "status=executing&label=bug&sprint=active&due=week&startable=true" : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    }
    const read = readPersistedFilters(storage)
    expect(read).toEqual({ status: "executing", fields: { label: { values: ["bug"] }, sprint: { values: ["active"] } }, start: "ready", due: "week" })
    expect(filtersToSearchParams(read!).toString()).toBe("status=executing&label=bug&sprint=active&start=ready&due=week")
  })
})

describe("the single Assignee filter this replaced", () => {
  it("opens on the Agent filter, which is the slot it always matched: the operator, none, or an agent", () => {
    expect(filtersFromSearchParams(new URLSearchParams("assignee=@operator"))).toEqual({ status: "open", fields: { agent: { values: ["@operator"] } } })
    expect(filtersFromSearchParams(new URLSearchParams("assignee=@unassigned"))).toEqual({ status: "open", fields: { agent: { values: ["@unassigned"] } } })
    expect(filtersFromSearchParams(new URLSearchParams("assignee=scout&status=blocked"))).toEqual({ status: "blocked", fields: { agent: { values: ["scout"] } } })
  })

  it("yields to the new params when a link carries both", () => {
    expect(filtersFromSearchParams(new URLSearchParams("assignee=@operator&person=user:u1&agent=scout")))
      .toEqual({ status: "open", fields: { person: { values: ["user:u1"] }, agent: { values: ["scout"] } } })
    expect(filtersFromSearchParams(new URLSearchParams("assignee=@operator&person=user:u1")))
      .toEqual({ status: "open", fields: { person: { values: ["user:u1"] }, agent: { values: ["@operator"] } } })
    // An old value fills only the slot the new params leave empty.
    expect(filtersFromSearchParams(new URLSearchParams("assignee=scout&person=@unassigned")))
      .toEqual({ status: "open", fields: { person: { values: ["@unassigned"] }, agent: { values: ["scout"] } } })
  })

  it("is rewritten to the new params the next time the view is written", () => {
    const migrated = filtersFromSearchParams(new URLSearchParams("assignee=@operator"))
    expect(filtersToSearchParams(migrated).toString()).toBe("agent=%40operator")
  })

  it("still reads as a filtered URL, so the stored view does not override it", () => {
    expect(hasFilterParams(new URLSearchParams("assignee=@operator"))).toBe(true)
    expect(hasFilterParams(new URLSearchParams("person=@unassigned"))).toBe(true)
    expect(hasFilterParams(new URLSearchParams("agent=scout"))).toBe(true)
  })

  it("migrates a view saved before the split when it is read back from storage", () => {
    const storage = {
      getItem: (key: string) => (key === BOARD_FILTERS_STORAGE_KEY ? "status=executing&assignee=%40operator" : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    }
    expect(readPersistedFilters(storage)).toEqual({ status: "executing", fields: { agent: { values: ["@operator"] } } })
    const named = { ...storage, getItem: () => "assignee=scout" }
    expect(readPersistedFilters(named)).toEqual({ status: "open", fields: { agent: { values: ["scout"] } } })
  })
})

describe("filter persistence (board survives a return, a board switch and a new tab)", () => {
  function memoryStorage(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial))
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
      dump: () => Object.fromEntries(map),
    }
  }

  it("reads a filtered URL as a filtered view, an empty one as unfiltered", () => {
    expect(hasFilterParams(new URLSearchParams("sprint=active"))).toBe(true)
    expect(hasFilterParams(new URLSearchParams("agent=scout&label=infra"))).toBe(true)
    expect(hasFilterParams(new URLSearchParams("q=roadmap"))).toBe(true)
    // An is-not field, a date and a priority are filters too.
    for (const key of ["not.label=bug", "not.person=@operator", "start=week", "due=none", "priority=1", "startable=true"]) {
      expect(hasFilterParams(new URLSearchParams(key))).toBe(true)
    }
    // `status=open` is an explicit ask for the default, not an empty URL.
    expect(hasFilterParams(new URLSearchParams("status=open"))).toBe(true)
    expect(hasFilterParams(new URLSearchParams(""))).toBe(false)
    expect(hasFilterParams(new URLSearchParams("view=needs"))).toBe(false)
    expect(hasFilterParams(new URLSearchParams("wi_private=1"))).toBe(false)
  })

  it("carries every field, is-not, both dates and Updated through storage unchanged", () => {
    const storage = memoryStorage()
    const f: TodoFilters = {
      status: "executing",
      fields: {
        person: { values: ["user:u1", "@unassigned"] },
        agent: { values: ["scout"], not: true },
        label: { values: ["infra", "@none"], not: true },
        sprint: { values: ["active"] },
        priority: { values: ["1", "2"] },
        source: { values: ["cron", "goal"] },
        department: { values: ["platform"], not: true },
      },
      date: "week",
      start: "..2026-12-31",
      due: "overdue",
    }
    writePersistedFilters(f, storage)
    expect(readPersistedFilters(storage)).toEqual(f)
    expect(storage.dump()[BOARD_FILTERS_STORAGE_KEY]).toBe(filtersToSearchParams(f).toString())
  })

  it("clears the key for a default set, so 'nothing set' is unambiguous", () => {
    const storage = memoryStorage({ [BOARD_FILTERS_STORAGE_KEY]: "sprint=active" })
    writePersistedFilters({ status: "open" }, storage)
    expect(storage.dump()[BOARD_FILTERS_STORAGE_KEY]).toBeUndefined()
    expect(readPersistedFilters(storage)).toBeNull()
  })

  it("never resurrects a private transport id and ignores unreadable values", () => {
    const storage = memoryStorage({ [BOARD_FILTERS_STORAGE_KEY]: "q=wi_private_42" })
    expect(readPersistedFilters(storage)).toBeNull()
    const garbage = memoryStorage({ [BOARD_FILTERS_STORAGE_KEY]: "not an object" })
    expect(readPersistedFilters(garbage)).toBeNull()
    expect(readPersistedFilters(memoryStorage())).toBeNull()
  })

  it("drops a stored value the gateway would refuse, so a stale copy cannot make every board request fail", () => {
    const stale = "priority=9&source=nope&start=2026-13-40..&due=2026-12-31..2026-12-01&label=" + "x".repeat(201) + "&sprint=active"
    const storage = memoryStorage({ [BOARD_FILTERS_STORAGE_KEY]: stale })
    expect(readPersistedFilters(storage)).toEqual({ status: "open", fields: { sprint: { values: ["active"] } } })
    expect(readPersistedFilters(memoryStorage({ [BOARD_FILTERS_STORAGE_KEY]: "priority=9&start=soon" }))).toBeNull()
  })

  it("survives a storage that throws (private mode, quota)", () => {
    const hostile = {
      getItem: () => { throw new Error("denied") },
      setItem: () => { throw new Error("denied") },
      removeItem: () => { throw new Error("denied") },
    }
    expect(() => writePersistedFilters({ status: "executing" }, hostile)).not.toThrow()
    expect(readPersistedFilters(hostile)).toBeNull()
  })
})

describe("history grouping (design-todos §3)", () => {
  it("buckets by day and drops empty buckets, newest-first inside each", () => {
    // NOW = 2026-07-05T12:00Z; local-midnight boundaries make same-day safe picks.
    expect(dateBucketOf("2026-07-05T11:00:00.000Z", NOW)).toBe("today")
    expect(dateBucketOf("invalid", NOW)).toBe("earlier")
    const groups = groupHistory(
      [
        compact({ id: "t1", status: "done", updatedAt: "2026-07-05T09:00:00.000Z" }),
        compact({ id: "t2", status: "done", updatedAt: "2026-07-05T11:00:00.000Z" }),
        compact({ id: "old", status: "done", updatedAt: "2026-05-01T10:00:00.000Z" }),
      ],
      NOW,
    )
    expect(groups.map((g) => g.bucket)).toEqual(["today", "earlier"])
    expect(groups[0].items.map((i) => i.id)).toEqual(["t2", "t1"])
    expect(groups[0].label).toBe("Today")
  })
})

describe("pinned-first board order", () => {
  const c = (id: string, rank: number | null, kept = false) => compact({ id, status: "backlog", rank, kept })
  const column = [c("P1", 50, true), c("P2", 60, true), c("A", 1), c("B", 2)]

  it("sorts pinned Todos ahead of unpinned ones whatever the ranks, each group by rank", () => {
    const sorted = [c("B", 2), c("P2", 60, true), c("A", 1), c("P1", 50, true)].sort(compareBoardOrder)
    expect(sorted.map((i) => i.id)).toEqual(["P1", "P2", "A", "B"])
  })

  it("pinning moves a Todo into the pinned group and unpinning moves it out, by rank", () => {
    const pinned = [c("A", 1, true), ...column.filter((i) => i.id !== "A")].sort(compareBoardOrder)
    expect(pinned.map((i) => i.id)).toEqual(["A", "P1", "P2", "B"])
    const unpinned = column.map((i) => (i.id === "P2" ? { ...i, kept: false } : i)).sort(compareBoardOrder)
    expect(unpinned.map((i) => i.id)).toEqual(["P1", "A", "B", "P2"])
  })

  it("clamps an unpinned drop in front of a pinned card to the boundary, and a pinned drop below it", () => {
    const siblings = column
    expect(clampDropIndex(siblings, false, 0)).toBe(2)
    expect(clampDropIndex(siblings, false, 1)).toBe(2)
    expect(clampDropIndex(siblings, false, 3)).toBe(3)
    expect(clampDropIndex(siblings, true, 4)).toBe(2)
    expect(clampDropIndex(siblings, true, 1)).toBe(1)
    expect(clampDropIndex([c("A", 1)], true, 5)).toBe(0)
    expect(clampDropIndex([], false, 3)).toBe(0)
  })

  it("reads rank neighbours inside the dropped card's own group, never across the boundary", () => {
    // At the boundary an unpinned card has no neighbour before it: P2's rank (60) must not enter the midpoint.
    expect(dropRankNeighbours(column, false, 0)).toEqual({ before: null, after: 1 })
    expect(dropRankNeighbours(column, false, 4)).toEqual({ before: 2, after: null })
    expect(dropRankNeighbours(column, true, 9)).toEqual({ before: 60, after: null })
    expect(dropRankNeighbours(column, true, 1)).toEqual({ before: 50, after: 60 })
  })
})
