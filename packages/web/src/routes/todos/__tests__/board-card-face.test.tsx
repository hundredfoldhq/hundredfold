import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemStatusWire, WorkItemTreeWire } from "@/lib/api"
import { BoardCard, cardLayoutKey } from "../board/card"

/* The four-row face. Every card is the same four rows in the same
 * order, so what these pin is as much what is absent as what is present: a card
 * that grows a fifth row when enrichment lands is the bug this face fixes. */

vi.mock("@/components/ui/employee-avatar", () => ({
  EmployeeAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`} />,
}))

function compact(over: Partial<WorkItemCompactWire> & { id: string; status: WorkItemStatusWire }): WorkItemCompactWire {
  return {
    version: 3,
    title: `Item ${over.id}`,
    assignee: null,
    department: "platform",
    source: "human",
    sourceRef: null,
    createdBy: "operator",
    parentId: null,
    rootId: over.id,
    depth: 0,
    dueAt: null,
    labels: [],
    blocked: false,
    updatedAt: "2026-08-21T08:00:00.000Z",
    rank: null,
    ...over,
  }
}

function tree(id: string, over: Partial<WorkItemTreeWire> = {}): WorkItemTreeWire {
  return {
    root: {
      id,
      version: 3,
      title: `Item ${id}`,
      body: "A body the Variant A face does not show.",
      status: "backlog",
      department: "platform",
      assignee: null,
      priority: 2,
      rank: null,
      source: "human",
      sourceRef: null,

      rounds: 0,
      budgetUsd: null,
      createdAt: "2026-08-21T08:00:00.000Z",
      updatedAt: "2026-08-21T08:00:00.000Z",
      closedAt: null,
      children: [],
    },
    totals: { backlog: 1 },
    spendUsd: 0,
    ...over,
  }
}

type CardOverrides = Partial<React.ComponentProps<typeof BoardCard>>

function renderCard(item: WorkItemCompactWire, over: CardOverrides = {}) {
  const view = render(
    <BoardCard
      item={item}
      byName={new Map()}
      expanded={false}
      onToggleTree={() => {}}
      onOpen={() => {}}
      onOpenChild={() => {}}
      onAddSubTask={() => {}}
      {...over}
    />,
  )
  return { ...view, card: screen.getByTestId(`board-card-${item.id}`) }
}

function rowsOf(card: HTMLElement): HTMLElement[] {
  return [...card.children] as HTMLElement[]
}

describe("the four rows, in order", () => {
  // The fixtures' dates are read in their own year, so the card names them without one.
  beforeEach(() => { vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z")) })
  afterEach(() => { vi.useRealTimers() })

  const item = compact({
    id: "TSK-1",
    status: "executing",
    title: "Ship the parser",
    assignee: "scout",
    dueAt: "2026-08-29T00:00:00.000Z",
    dueDateOnly: true,
    startDateOnly: true,
    labels: [{ id: "lbl_1", name: "infra", color: "#5B9BD5", department: null, createdAt: "2026-08-01" }],
  })
  const enrichment = { tree: tree("TSK-1", { totals: { executing: 2, done: 1 }, spendUsd: 4.2 }) }

  it("renders exactly four rows: id + assignee, glyph + title, labels + roll-up, priority + due + cost", () => {
    const { card } = renderCard(item, { enrichment })
    const rows = rowsOf(card)
    expect(rows).toHaveLength(4)
    expect(rows[0].textContent).toBe("TSK-1")
    expect(rows[0].querySelector('[data-testid="avatar-scout"]')).toBeTruthy()
    expect(rows[1].textContent).toBe("Ship the parser")
    expect(rows[2].textContent).toBe("infra1/2")
    expect(rows[2].querySelector('[data-testid="prio-bars"]')).toBeNull()
    expect(rows[3].querySelector('[data-testid="prio-bars"]')).toBeTruthy()
    expect(rows[3].textContent).toBe("Aug 29$4.20")
  })

  it("puts a start date that holds a backlog Todo beside the due date, and drops it once nothing is held", () => {
    const ahead = renderCard(compact({ ...item, id: "TSK-11", status: "backlog", startAt: "2026-08-20T00:00:00.000Z" }), { enrichment })
    expect(rowsOf(ahead.card)[3].textContent).toBe("Starts Aug 20· due Aug 29$4.20")
    // The separator goes with the start date: where the two stack, the due date's line does not begin with it.
    expect(screen.getByTestId("card-starts").textContent).toBe("Starts Aug 20· ")
    expect(screen.getByTestId("card-starts").nextElementSibling?.textContent).toBe("due Aug 29")
    ahead.unmount()
    // Work under way is not held by its start date, so its card does not claim it is.
    const underWay = renderCard(compact({ ...item, id: "TSK-13", startAt: "2026-08-20T00:00:00.000Z" }), { enrichment })
    expect(rowsOf(underWay.card)[3].textContent).toBe("Aug 29$4.20")
    underWay.unmount()
    const passed = renderCard(compact({ ...item, id: "TSK-12", startAt: "2000-08-20T00:00:00.000Z" }), { enrichment })
    expect(rowsOf(passed.card)[3].textContent).toBe("Aug 29$4.20")
  })

  it("shows a clock chip with the time for a Todo armed to dispatch, in the slot the start date used", () => {
    const at = new Date(Date.now() + 2 * 86_400_000)
    at.setHours(9, 0, 0, 0)
    const armed = renderCard(compact({ ...item, id: "TSK-14", status: "backlog", startAt: at.toISOString(), startDateOnly: false, scheduledDispatch: { at: at.toISOString(), by: "operator" } }), { enrichment })
    const chip = armed.card.querySelector('[data-testid="card-dispatches"]')
    // The Hero chip: "Starts <day> 09:00" with a clock glyph; the full date and time are in the tooltip and the accessible name.
    expect(chip?.textContent).toMatch(/^Starts .*09:00$/)
    expect(chip?.querySelector("svg")).toBeTruthy()
    expect(chip?.getAttribute("title")).toMatch(/^Dispatches \w{3}, \w{3} \d{1,2}, \d{4}, 09:00$/)
    expect(chip?.getAttribute("aria-label")).toContain(chip?.getAttribute("title")!.replace(/^Dispatches /, "Dispatches "))
    expect(armed.card.querySelector('[data-testid="card-starts"]')).toBeNull()
    expect(rowsOf(armed.card)).toHaveLength(4)
    expect(rowsOf(armed.card)[3].textContent).toMatch(/due Aug 29\$4\.20$/)
    armed.unmount()
    // Only a backlog Todo is held by it; one already under way shows no clock.
    const underWay = renderCard(compact({ ...item, id: "TSK-15", startAt: at.toISOString(), scheduledDispatch: { at: at.toISOString(), by: "operator" } }), { enrichment })
    expect(underWay.card.querySelector('[data-testid="card-dispatches"]')).toBeNull()
  })

  it("names the day alone on the chip of one armed for a whole day", () => {
    const day = new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10)
    const armed = renderCard(compact({
      ...item, id: "TSK-16", status: "backlog", startAt: `${day}T00:00:00.000Z`, startDateOnly: true, scheduledDispatch: { at: day, by: "operator" },
    }), { enrichment })
    const chip = armed.card.querySelector('[data-testid="card-dispatches"]')
    expect(chip?.textContent).toMatch(/^Starts \w{3} \d{1,2}, \d{4}$/)
    expect(chip?.getAttribute("title")).toMatch(/^Dispatches \w{3}, \w{3} \d{1,2}, \d{4}$/)
  })

  it("carries exactly one assignee avatar, in row 1", () => {
    const { card } = renderCard(item, { enrichment })
    expect(card.querySelectorAll('[data-testid^="avatar-"]')).toHaveLength(1)
    expect(rowsOf(card)[0].querySelectorAll('[data-testid^="avatar-"]')).toHaveLength(1)
  })

  it("shows no body excerpt, no kept caption, no cause line, no working line", () => {
    const card0 = compact({
      ...item,
      id: "TSK-2",
      kept: true,
      sessionRef: { ref: "session:abc", sessionId: "abc" },
    })
    const { card } = renderCard(card0, { enrichment: { tree: tree("TSK-2") } })
    expect(rowsOf(card)).toHaveLength(4)
    expect(card.textContent).not.toContain("A body the Variant A face does not show")
    expect(card.textContent).not.toContain("Working")
    expect(card.textContent).not.toContain("Kept")
    expect(screen.queryByTestId("kept-caption-TSK-2")).toBeNull()
  })
})

describe("one height for one title, whatever enrichment brings", () => {
  it("keeps four rows before enrichment arrives at all", () => {
    const { card } = renderCard(compact({ id: "TSK-3", status: "backlog" }))
    expect(rowsOf(card)).toHaveLength(4)
  })

  it("renders the cost row at $0.00 rather than dropping it", () => {
    const { card } = renderCard(compact({ id: "TSK-4", status: "backlog" }), { enrichment: { tree: tree("TSK-4") } })
    expect(rowsOf(card)[3].textContent).toBe("$0.00")
  })

  it("renders priority bars at Medium, which desktop cards used to hide", () => {
    const { card } = renderCard(compact({ id: "TSK-5", status: "backlog" }), { enrichment: { tree: tree("TSK-5") } })
    const bars = rowsOf(card)[3].querySelector('[data-testid="prio-bars"]')
    expect(bars?.getAttribute("data-priority")).toBe("2")
  })

  it("still occupies row 3 with no labels and no roll-up", () => {
    const { card } = renderCard(compact({ id: "TSK-6", status: "backlog" }))
    const row = rowsOf(card)[2]
    expect(row.textContent).toBe("")
    expect(row.className).toContain("h-5")
    expect(row.querySelector('[data-testid="prio-bars"]')).toBeNull()
  })

  it("cannot let enrichment move the column: the layout key ignores it", () => {
    const item = compact({ id: "TSK-7", status: "blocked", unblockHint: { what: "decide", who: "the operator" } })
    const rich = { tree: tree("TSK-7", { totals: { blocked: 3, done: 2 }, spendUsd: 91.5 }) }
    expect(cardLayoutKey(item, rich)).toBe(cardLayoutKey(item, undefined))
    expect(cardLayoutKey(item, undefined)).toBe(cardLayoutKey(item, { tree: tree("TSK-7") }))
  })

  it("moves the column when a card gains or loses its project line", () => {
    const item = compact({ id: "TSK-8", status: "backlog" })
    const filed = { ...item, project: { id: "prj_1", ref: "platform:website", name: "Website", archived: false } }
    expect(cardLayoutKey(filed, undefined)).not.toBe(cardLayoutKey(item, undefined))
  })
})

describe("the card's insets", () => {
  it("pads equally on all four sides", () => {
    const { card } = renderCard(compact({ id: "TSK-8", status: "backlog" }))
    const padding = card.className.split(/\s+/).filter((cls) => /(^|:)p[trblxy]?-/.test(cls))
    expect(padding).toEqual(["p-3"])
  })
})

describe("keep, on hover alone", () => {
  const item = compact({ id: "TSK-9", status: "backlog", kept: false })

  it("is hover-gated at rest, from the card's own group", () => {
    const { card } = renderCard(item, { onKeep: () => {} })
    const toggle = screen.getByTestId("keep-toggle-TSK-9")
    expect(card.className).toContain("group ")
    expect(toggle.className).toContain("opacity-0")
    expect(toggle.className).toContain("group-hover:opacity-100")
    expect(toggle.className).toContain("group-focus-within:opacity-100")
  })

  it("still toggles the keep when the pointer has revealed it", () => {
    const onKeep = vi.fn()
    renderCard(item, { onKeep })
    fireEvent.click(screen.getByTestId("keep-toggle-TSK-9"))
    expect(onKeep).toHaveBeenCalledWith({ id: "TSK-9", kept: true })
  })

  it("takes the keep off a card that is already kept", () => {
    const onKeep = vi.fn()
    renderCard(compact({ id: "TSK-10", status: "backlog", kept: true }), { onKeep })
    fireEvent.click(screen.getByTestId("keep-toggle-TSK-10"))
    expect(onKeep).toHaveBeenCalledWith({ id: "TSK-10", kept: false })
  })

  it("renders no toggle at all where the board passes no keep", () => {
    renderCard(compact({ id: "TSK-11", status: "backlog" }))
    expect(screen.queryByTestId("keep-toggle-TSK-11")).toBeNull()
  })
})

describe("the roll-up chip, from row 3", () => {
  const item = compact({ id: "TSK-12", status: "executing" })
  const enrichment = { tree: tree("TSK-12", { totals: { executing: 2, done: 1 }, spendUsd: 0 }) }

  it("toggles the tray without opening the card underneath it", () => {
    const onToggleTree = vi.fn()
    const onOpen = vi.fn()
    const { card } = renderCard(item, { enrichment, onToggleTree, onOpen })
    const chip = screen.getByTestId("board-rollup-TSK-12")
    expect(rowsOf(card)[2].contains(chip)).toBe(true)
    expect(chip.getAttribute("aria-expanded")).toBe("false")

    fireEvent.click(chip)
    expect(onToggleTree).toHaveBeenCalledWith("TSK-12")
    expect(onOpen).not.toHaveBeenCalled()
  })

  it("keeps its own width when a crowded row of labels has to give it back", () => {
    // Three labels in a 240px column used to push the chip past the row's
    // clipped edge: present in the DOM, zero pixels wide, impossible to click.
    const crowded = compact({
      ...item,
      labels: ["alpha", "beta", "gamma"].map((name, i) => (
        { id: `lbl_${i}`, name, color: null, department: null, createdAt: "2026-08-01" }
      )),
    })
    const { card } = renderCard(crowded, { enrichment })
    const chips = [...rowsOf(card)[2].querySelectorAll("span")]
      .filter((el) => el.className.includes("rounded-[10px]"))
    expect(chips).toHaveLength(3)
    for (const chip of chips) {
      expect(chip.className).toContain("min-w-0")
      expect(chip.className).not.toContain("flex-none")
    }
    expect(screen.getByTestId("board-rollup-TSK-12").className).toContain("flex-none")
  })

  it("expands the tray under the four rows, and collapses back to them", () => {
    const { card, rerender } = renderCard(item, { enrichment, expanded: true })
    expect(screen.getByTestId("board-card-tree")).toBeTruthy()
    expect(rowsOf(card)).toHaveLength(5)
    expect(screen.getByTestId("board-rollup-TSK-12").getAttribute("aria-expanded")).toBe("true")

    rerender(
      <BoardCard
        item={item}
        enrichment={enrichment}
        byName={new Map()}
        expanded={false}
        onToggleTree={() => {}}
        onOpen={() => {}}
        onOpenChild={() => {}}
        onAddSubTask={() => {}}
      />,
    )
    expect(screen.queryByTestId("board-card-tree")).toBeNull()
    expect(rowsOf(screen.getByTestId("board-card-TSK-12"))).toHaveLength(4)
  })
})

describe("a stopped card still leads with its cause", () => {
  it("puts the lead above all four rows", () => {
    const { card } = renderCard(compact({
      id: "TSK-13",
      status: "blocked",
      title: "Renew the provider contract",
      unblockHint: { what: "sign the renewal", who: "the operator" },
    }))
    const rows = rowsOf(card)
    expect(rows).toHaveLength(5)
    expect(rows[0]).toBe(screen.getByTestId("stop-lead-TSK-13"))
    expect(rows[2].textContent).toBe("Renew the provider contract")
  })
})

describe("the cost on the bottom row", () => {
  it("is the row's last item, after the priority, the auto-dispatch mark and the dates, and never wraps", () => {
    const dated = compact({ id: "TSK-30", status: "backlog", dueAt: "2026-08-29T00:00:00.000Z" })
    const withDate = renderCard(dated, { enrichment: { tree: tree("TSK-30", { spendUsd: 5.22 }) } })
    const row = rowsOf(withDate.card)[3]
    const cost = row.querySelector('[data-testid="card-cost"]')!
    expect(cost.textContent).toBe("$5.22")
    expect(row.lastElementChild).toBe(cost)
    expect(cost.className).toContain("flex-none")
    expect(cost.className).toContain("whitespace-nowrap")
    // The priority and the mark stay on the left, ahead of it.
    expect(row.firstElementChild).toBe(row.querySelector('[data-testid="prio-bars"]'))
    expect(row.querySelector('[data-testid="auto-dispatch-on-TSK-30"]')!.compareDocumentPosition(cost) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    withDate.unmount()
    // The dispatch chip yields width to the cost on a narrow card (its text truncates; the full time is in its tooltip), so
    // chip + dates + cost can never push the cost past the card's edge.
    const at = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const armed = renderCard(compact({ id: "TSK-32", status: "backlog", dueAt: "2026-08-29T00:00:00.000Z", startAt: at, scheduledDispatch: { at, by: "operator" } }), { enrichment: { tree: tree("TSK-32", { spendUsd: 5.22 }) } })
    const chip = armed.card.querySelector('[data-testid="card-dispatches"]')!
    expect(chip.className).toContain("min-w-0")
    expect(chip.className).not.toContain("flex-none")
    expect(rowsOf(armed.card)[3].lastElementChild!.getAttribute("data-testid")).toBe("card-cost")
    armed.unmount()
    // With no date in the row, the cost still takes the right edge.
    const bare = renderCard(compact({ id: "TSK-31", status: "backlog" }), { enrichment: { tree: tree("TSK-31", { spendUsd: 5.22 }) } })
    const bareCost = rowsOf(bare.card)[3].querySelector('[data-testid="card-cost"]')!
    expect(rowsOf(bare.card)[3].lastElementChild).toBe(bareCost)
    expect((bareCost.previousElementSibling as HTMLElement).className).toContain("flex-1")
  })
})

describe("the auto-dispatch mark on the bottom row", () => {
  it("draws play for a default Todo and pause for one that opted out, in row 4 before the cost", () => {
    const on = renderCard(compact({ id: "TSK-20", status: "backlog" }), { enrichment: { tree: tree("TSK-20") } })
    const row = rowsOf(on.card)[3]
    expect(row.querySelector('[data-testid="auto-dispatch-on-TSK-20"]')).toBeTruthy()
    expect(rowsOf(on.card)[0].querySelector('[data-testid^="auto-dispatch-"]')).toBeNull()
    on.unmount()
    const off = renderCard(compact({ id: "TSK-21", status: "backlog", autoStart: false }), { enrichment: { tree: tree("TSK-21") } })
    expect(rowsOf(off.card)[3].querySelector('[data-testid="auto-dispatch-off-TSK-21"]')).toBeTruthy()
    expect(off.card.querySelector('[data-testid="auto-dispatch-on-TSK-21"]')).toBeNull()
  })

  it("draws nothing for a Todo the walk never starts, nor on the drag preview", () => {
    const done = renderCard(compact({ id: "TSK-22", status: "done" }))
    expect(done.card.querySelector('[data-testid^="auto-dispatch-"]')).toBeNull()
    done.unmount()
    const ghost = renderCard(compact({ id: "TSK-23", status: "backlog" }), { ghost: true })
    expect(ghost.card.querySelector('[data-testid^="auto-dispatch-"]')).toBeNull()
  })
})
