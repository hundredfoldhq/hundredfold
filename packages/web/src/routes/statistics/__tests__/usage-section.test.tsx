import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { UsageAnalytics, UsageSpend } from "@hundredfold/usage-analytics-wire"
import { ApiError } from "@/lib/api"
import { queryKeys } from "@/lib/query-keys"
import { formatCount } from "../format"
import { emptyUsage, usageFixture } from "./fixtures"

const getMock = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api")>()
  return { ...actual, get: getMock }
})

import { UsageSection } from "../usage-section"

/** Today is 15 Dec 2026 in the browser, whatever the host clock says. */
const NOW = new Date(2026, 11, 15, 12, 0, 0)

function Where() {
  const location = useLocation()
  return <output data-testid="address">{location.pathname + location.search}</output>
}

/** The app's own defaults where they matter here: a mount does not refetch unless the query asks for it. */
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })

function renderAt(search: string, client = newClient()) {
  client.setQueryData(queryKeys.org.all, { employees: [{ name: "dev-one", displayName: "Dana Dev" }, { name: "dev-two", displayName: "Sam Developer" }] })
  client.setQueryData(queryKeys.engines.all, {
    default: "claude",
    engines: { claude: { name: "claude", models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" }, { id: "claude-opus-5-5-preview", label: "Claude Opus 5.5" }] } },
  })
  client.setQueryData(["departments"], [{ slug: "platform", displayName: "Platform Team" }])
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/statistics${search}`]}>
        <Where />
        <UsageSection />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const address = () => screen.getByTestId("address").textContent!
const searchOf = () => new URLSearchParams(address().split("?")[1] ?? "")
const requests = () => getMock.mock.calls.map(([path]) => new URL(path as string, "http://gateway"))
const tile = (id: string) => screen.getByTestId(id).textContent!
const ready = () => screen.findByTestId("stat-tiles")

/** A request that answers when it is told to, to look at the screen while it is waiting. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** What the gateway answers for a request: the range, bucket and zone it was asked for. */
function answerFor(path: string, extra: Parameters<typeof usageFixture>[0] = {}): UsageAnalytics {
  const params = new URL(path, "http://gateway").searchParams
  return usageFixture({ from: params.get("from")!, to: params.get("to")!, bucket: params.get("bucket") as "day", ...extra })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  getMock.mockReset()
  getMock.mockImplementation(async (path: string) => answerFor(path))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe("the address to the screen", () => {
  it("asks for the default range, in the browser's time zone, with one request", async () => {
    renderAt("")
    await ready()
    expect(requests()).toHaveLength(1)
    const url = requests()[0]!
    expect(url.pathname).toBe("/api/usage/analytics")
    expect(url.searchParams.get("from")).toBe("2026-11-16")
    expect(url.searchParams.get("to")).toBe("2026-12-15")
    expect(url.searchParams.get("bucket")).toBe("day")
    expect(url.searchParams.get("tz")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(address()).toBe("/statistics")
  })

  it("reads the range, bucket, filters and hidden kinds out of the address, and ignores what it does not know", async () => {
    renderAt("?range=7d&bucket=week&engine=claude&engine=codex&source=cron&source=bogus&hide=cacheRead&hide=nonsense")
    await ready()
    const url = requests()[0]!
    expect(url.searchParams.get("from")).toBe("2026-12-09")
    expect(url.searchParams.get("bucket")).toBe("week")
    expect(url.searchParams.getAll("engine")).toEqual(["claude", "codex"])
    expect(url.searchParams.getAll("source")).toEqual(["cron"])
    expect(screen.getByRole("button", { name: /Cache read/ }).getAttribute("aria-pressed")).toBe("false")
    expect(screen.getByRole("button", { name: /^Input/ }).getAttribute("aria-pressed")).toBe("true")
  })
})

describe("changing a filter", () => {
  it("a date preset changes the address and sends one request, and the default is left out of the address", async () => {
    renderAt("")
    await ready()
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Date range" })).getByRole("radio", { name: "7 days" }))
    await waitFor(() => expect(requests()).toHaveLength(2))
    expect(address()).toBe("/statistics?range=7d")
    expect(requests()[1]!.searchParams.get("from")).toBe("2026-12-09")

    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Date range" })).getByRole("radio", { name: "30 days" }))
    expect(address()).toBe("/statistics")
    await waitFor(() => expect(requests()).toHaveLength(2)) // the 30-day answer is already cached
  })

  it("the bucket and a multi-select filter each send one request and every tile reads that answer", async () => {
    renderAt("")
    await ready()
    const before = tile("tile-tokens")
    getMock.mockImplementation(async (path: string) => answerFor(path, { scale: 3 }))

    fireEvent.click(screen.getByRole("button", { name: /^Engine: all/ }))
    fireEvent.click(await screen.findByRole("checkbox", { name: "Codex" }))
    await waitFor(() => expect(requests()).toHaveLength(2))
    expect(requests()[1]!.searchParams.getAll("engine")).toEqual(["codex"])
    expect(searchOf().getAll("engine")).toEqual(["codex"])
    await waitFor(() => expect(tile("tile-tokens")).not.toBe(before))

    fireEvent.click(screen.getByRole("checkbox", { name: "Claude" }))
    await waitFor(() => expect(requests()).toHaveLength(3))
    expect(requests()[2]!.searchParams.getAll("engine")).toEqual(["codex", "claude"])
    expect(searchOf().getAll("engine")).toEqual(["codex", "claude"])
  })

  it("lists employees, models and departments by their display names, and the sentinel in words", async () => {
    renderAt("")
    await ready()
    fireEvent.click(screen.getByRole("button", { name: /^Employee: all/ }))
    expect(await screen.findByRole("checkbox", { name: "Dana Dev" })).toBeTruthy()
    expect(screen.getByRole("checkbox", { name: "Sam Developer" })).toBeTruthy()
    // By name, with "none" after every name, as the gateway lists it.
    expect(screen.getAllByRole("checkbox").map((box) => box.closest("label")!.textContent)).toEqual(["Dana Dev", "Sam Developer", "No employee"])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    fireEvent.click(screen.getByRole("button", { name: /^Model: all/ }))
    expect(await screen.findByRole("checkbox", { name: "Claude Opus 5.5" })).toBeTruthy()
    // Turns whose model was never named are an option of their own.
    fireEvent.click(screen.getByRole("checkbox", { name: "Model not named" }))
    await waitFor(() => expect(requests()).toHaveLength(2))
    expect(requests()[1]!.searchParams.getAll("model")).toEqual(["__none__"])
    expect(screen.getByRole("button", { name: "Model: Model not named" })).toBeTruthy()
  })

  it("keeps a value the address names even when the range has none of it, so it can be unticked", async () => {
    renderAt("?model=retired-model")
    await ready()
    fireEvent.click(screen.getByRole("button", { name: /^Model: retired-model/ }))
    expect((await screen.findByRole("checkbox", { name: "retired-model" }) as HTMLInputElement).checked).toBe(true)
  })

  it("Clear all puts the range, bucket and filters back to the defaults with one request", async () => {
    renderAt("?range=7d&bucket=week&engine=claude&hide=cacheRead")
    await ready()
    const clear = screen.getByTestId("clear-filters")
    fireEvent.click(clear)
    await waitFor(() => expect(requests()).toHaveLength(2))
    expect(address()).toBe("/statistics?hide=cacheRead")
    expect(requests()[1]!.searchParams.get("bucket")).toBe("day")
    expect(requests()[1]!.searchParams.getAll("engine")).toEqual([])
    expect(screen.queryByTestId("clear-filters")).toBeNull()
  })

  it("a custom range is written as from and to; a start after the end waits and is not written", async () => {
    renderAt("")
    await ready()
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Date range" })).getByRole("radio", { name: "Custom" }))
    await waitFor(() => expect(searchOf().get("from")).toBe("2026-11-16"))
    expect(searchOf().get("to")).toBe("2026-12-15")
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-20" } })
    expect(screen.getByRole("alert").textContent).toMatch(/on or before the end/)
    expect(searchOf().get("from")).toBe("2026-11-16")
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } })
    await waitFor(() => expect(searchOf().get("from")).toBe("2026-12-01"))
  })

  it("makes the date fields as tall as a touch target, which the field's own floor is not", async () => {
    renderAt("?from=2026-11-01&to=2026-12-10")
    await ready()
    for (const name of ["From", "To"]) expect(screen.getByLabelText(name).className).toContain("h-11")
  })
})

describe("the bucket", () => {
  it("widens to the next bucket when the chosen would pass 400, shows it, and keeps the choice in the address", async () => {
    getMock.mockImplementation(async (path: string) => answerFor(path))
    renderAt("?from=2025-01-01&to=2026-12-15")
    await ready()
    expect(requests()[0]!.searchParams.get("bucket")).toBe("week")
    expect(screen.getByTestId("bucket-widened").textContent).toMatch(/Grouped by week, not day/)
    expect(address()).toBe("/statistics?from=2025-01-01&to=2026-12-15")
    expect(within(screen.getByRole("radiogroup", { name: "Group by" })).getByRole("radio", { name: "Day" }).getAttribute("aria-checked")).toBe("true")
  })

  it("says nothing when the chosen bucket fits", async () => {
    renderAt("?range=90d")
    await ready()
    expect(screen.queryByTestId("bucket-widened")).toBeNull()
  })
})

describe("message kinds, comments and problems", () => {
  it("explains each kind and problem under its chart, and says when recording began", async () => {
    renderAt("")
    await ready()
    const messages = await screen.findByTestId("chart-messages")
    for (const label of ["You to agents", "Agents to you", "Agent to agent", "System to agents"]) expect(within(within(messages).getByTestId("messages-meanings")).getByText(label)).toBeTruthy()
    expect(within(messages).getByTestId("messages-meanings").textContent).toMatch(/from 16 Dec 2026/)
    const problems = await screen.findByTestId("chart-problems")
    expect(within(problems).getByTestId("problems-meanings").textContent).toContain("never the message or the error text")
    expect(within(problems).getByTestId("problems-meanings").textContent).toContain("Limit stops")
  })

  it("says nothing is counted yet when no kind has been recorded", async () => {
    getMock.mockImplementation(async () => ({ ...usageFixture(), messageKindsSince: null }))
    renderAt("")
    await ready()
    expect((await screen.findByTestId("messages-meanings")).textContent).toContain("nothing is counted yet")
    expect(screen.getByTestId("problems-meanings").textContent).toContain("nothing is counted yet")
  })
})

describe("engines that report no cache writes", () => {
  it("names an engine that reported cache reads and no writes, and says why", async () => {
    getMock.mockImplementation(async (path: string) => {
      const data = answerFor(path, {})
      return { ...data, byEngine: data.byEngine.map((group, index) => (index === 0 ? { ...group, tokens: { ...group.tokens, cacheRead: 500, cacheWrite: 0 } } : { ...group, tokens: { ...group.tokens, cacheRead: 500, cacheWrite: 7 } })) }
    })
    renderAt("")
    await ready()
    const notes = screen.getByTestId("usage-notices").textContent!
    expect(notes).toContain(`${usageFixture().byEngine[0]!.key} reported cache reads but no cache writes`)
    expect(notes).toContain("counts as input")
  })

  /** Cache reads in every bucket, a cache write in the second only, and no cache use at all in the third. */
  const withoutWrites = (path: string) => {
    const data = answerFor(path, {})
    const bucket = (at: number, cacheRead: number, cacheWrite: number) => ({ ...data.buckets[at]!, tokens: { ...data.buckets[at]!.tokens, cacheRead, cacheWrite } })
    const group = (spend: UsageSpend, cacheWrite: number) => ({ ...spend, tokens: { ...spend.tokens, cacheRead: 500, cacheWrite } })
    return {
      ...data,
      totals: { ...data.totals, tokens: { ...data.totals.tokens, cacheRead: 500, cacheWrite: 0 } },
      buckets: [bucket(0, 500, 0), bucket(1, 500, 5), bucket(2, 0, 0), ...data.buckets.slice(3)],
      byEngine: data.byEngine.map((spend, at) => group(spend, at === 0 ? 0 : 7)),
      byAccount: data.byAccount.map((spend, at) => group(spend, at === 0 ? 0 : 7)),
    }
  }
  const cacheWriteCells = (card: string) => {
    fireEvent.click(within(screen.getByTestId(card)).getByRole("button", { name: "Show as table" }))
    const table = within(screen.getByTestId(card)).getByRole("table")
    const at = within(table).getAllByRole("columnheader").findIndex((cell) => cell.textContent === "Cache write")
    return within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[at - 1]!.textContent)
  }

  it("shows them as n/a in the tile, not 0", async () => {
    getMock.mockImplementation(async (path: string) => withoutWrites(path))
    renderAt("")
    await ready()
    const row = within(screen.getByTestId("tile-tokens")).getByText("Cache write").parentElement!
    expect(row.lastElementChild!.textContent).toBe("n/a")
  })

  it("shows them as n/a in the engine, account and over-time tables, and a written or unused cache as a number", async () => {
    getMock.mockImplementation(async (path: string) => withoutWrites(path))
    renderAt("?range=7d")
    await ready()
    const engines = cacheWriteCells("chart-engines")
    expect(engines[0]).toBe("n/a")
    expect(engines[1]).toBe("7")
    const accounts = cacheWriteCells("chart-accounts")
    expect(accounts).toContain("n/a")
    expect(accounts).toContain("7")
    const buckets = cacheWriteCells("chart-tokens")
    expect(buckets.slice(0, 3)).toEqual(["n/a", "5", "0"])
  })

  it("says n/a in what a pointer or a screen reader gets, where the figures are not in a table", async () => {
    getMock.mockImplementation(async (path: string) => withoutWrites(path))
    renderAt("?range=7d")
    await ready()
    const marks = within(screen.getByTestId("chart-tokens")).getAllByRole("img")
    expect(marks[0]!.getAttribute("aria-label")).toContain("Cache write n/a")
    expect(marks[1]!.getAttribute("aria-label")).toContain("Cache write 5")
    expect(marks[2]!.getAttribute("aria-label")).toContain("Cache write 0")
    const engines = within(screen.getByTestId("chart-engines")).getAllByRole("img")
    expect(engines[0]!.getAttribute("aria-label")).toContain("Cache write n/a")
    expect(engines[1]!.getAttribute("aria-label")).toContain("Cache write 7")
    expect(within(screen.getByTestId("chart-accounts")).getAllByText(/Cache write n\/a/).length).toBeGreaterThan(0)
    // The tooltips, which are what a pointer reads.
    act(() => marks[0]!.focus())
    expect(screen.getByTestId("chart-tooltip").textContent).toContain("n/aCache write")
    act(() => engines[0]!.focus())
    expect(screen.getByTestId("chart-tooltip").textContent).toContain("n/aCache write")
    act(() => engines[1]!.focus())
    expect(screen.getByTestId("chart-tooltip").textContent).toContain("7Cache write")
  })
})

describe("what it shows", () => {
  it("draws the tiles from the totals", async () => {
    renderAt("")
    await ready()
    const data = usageFixture()
    expect(tile("tile-tokens")).toContain("Total tokens")
    expect(tile("tile-sessions")).toContain(String(data.totals.sessions))
    const kinds = data.totals.messageKinds
    expect(tile("tile-messages")).toContain("Messages")
    for (const label of ["You to agents", "Agents to you", "Agent to agent", "System to agents", "Kind not recorded"]) expect(tile("tile-messages")).toContain(label)
    expect(tile("tile-messages")).toContain(String(kinds.operatorToAgent + kinds.agentToOperator + kinds.agentToAgent + kinds.systemToAgent + kinds.unrecorded))
    expect(tile("tile-comments")).toContain(String(data.totals.comments.byOperator + data.totals.comments.byAgents))
    expect(tile("tile-problems")).toContain(String(data.totals.problems.notDelivered + data.totals.problems.turnError + data.totals.problems.limitStop))
    expect(tile("tile-cost")).toContain("$")
    expect(tile("tile-active")).toMatch(/\d+h/)
  })

  it("gives every chart a name and a table with the same figures its marks say", async () => {
    renderAt("?range=7d")
    await ready()
    for (const id of ["chart-tokens", "chart-engines", "chart-models", "chart-sessions", "chart-active", "chart-messages", "chart-comments", "chart-problems"]) {
      const card = await screen.findByTestId(id)
      expect(card.getAttribute("aria-labelledby")).toBeTruthy()
      fireEvent.click(within(card).getByRole("button", { name: "Show as table" }))
      expect(within(card).getByRole("region", { name: /table$/ })).toBeTruthy()
    }
    const data = usageFixture({ from: "2026-12-09", to: "2026-12-15" })
    const marks = within(screen.getByTestId("chart-tokens")).getAllByRole("img")
    expect(marks).toHaveLength(7)
    const first = data.buckets[0]!
    expect(marks[0]!.getAttribute("aria-label")).toContain(`Input ${first.tokens.input.toLocaleString("en")}`)
    const row = within(within(screen.getByTestId("chart-tokens")).getByRole("table")).getAllByRole("row")[1]!
    expect(row.textContent).toContain(first.tokens.cacheRead.toLocaleString("en"))
  })

  it("names the ranked bars with display names", async () => {
    renderAt("")
    await ready()
    const rows = within(screen.getByTestId("chart-models")).getAllByRole("img")
    expect(rows[0]!.getAttribute("aria-label")).toMatch(/^Claude Opus 5\.5: Input /)
    expect(rows.some((row) => row.getAttribute("aria-label")?.startsWith("Model not named"))).toBe(true)
    expect(within(screen.getByTestId("chart-engines")).getAllByRole("img")[0]!.getAttribute("aria-label")).toMatch(/^Claude: /)
  })

  it("says how many turns reported no token count, and when tokens were first recorded", async () => {
    getMock.mockImplementation(async (path: string) => answerFor(path, { turnsWithoutTokens: 4, tokensSince: "2026-12-01T08:00:00.000Z" }))
    renderAt("")
    await ready()
    const notes = screen.getByTestId("usage-notices").textContent!
    expect(notes).toMatch(/4 turns reported no token count/)
    expect(notes).toMatch(/Tokens recorded since Dec 1, 2026/)
    expect(notes).toMatch(/their cost may be incomplete/)
  })

  it("claims nothing is complete while no token count has been recorded", async () => {
    getMock.mockImplementation(async (path: string) => answerFor(path, { tokensSince: null }))
    renderAt("")
    await ready()
    const notes = screen.getByTestId("usage-notices").textContent!
    expect(notes).toMatch(/No token counts have been recorded yet/)
    expect(notes).toMatch(/cost .* may be incomplete/)
    expect(notes).not.toMatch(/(is|are) complete/)
  })

  it("says nothing of either when the range is whole", async () => {
    renderAt("?range=7d")
    await ready()
    expect(screen.queryByTestId("usage-notices")).toBeNull()
  })

})

describe("the legend, on a day that is mostly cache reads", () => {
  it("switches a kind off in all three token charts at once, writes it to the address and sends no request", async () => {
    renderAt("")
    await ready()
    expect(screen.getByTestId("cache-dominates").textContent).toMatch(/Cache read is 96% of the tokens/)
    const seriesIn = (id: string, key: string) => screen.getByTestId(id).querySelectorAll(`[data-series="${key}"]`).length
    for (const id of ["chart-tokens", "chart-engines", "chart-models"]) expect(seriesIn(id, "cacheRead")).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole("button", { name: /Cache read/ }))
    expect(searchOf().getAll("hide")).toEqual(["cacheRead"])
    expect(requests()).toHaveLength(1)
    for (const id of ["chart-tokens", "chart-engines", "chart-models"]) {
      expect(seriesIn(id, "cacheRead")).toBe(0)
      expect(seriesIn(id, "input")).toBeGreaterThan(0)
    }
    expect(screen.queryByTestId("cache-dominates")).toBeNull()
    // The headline totals still count every kind.
    expect(tile("tile-tokens")).toContain(formatCount(usageFixture().totals.tokens.total))
    expect(tile("tile-tokens")).toContain("Cache read")

    fireEvent.click(screen.getByRole("button", { name: /Cache read/ }))
    expect(searchOf().getAll("hide")).toEqual([])
    expect(screen.getByTestId("chart-tokens").querySelectorAll('[data-series="cacheRead"]').length).toBeGreaterThan(0)
  })

  it("keeps a sliver of every nonzero kind, and says a hidden kind is hidden in more than colour", async () => {
    renderAt("?hide=input")
    await ready()
    const legend = screen.getByRole("button", { name: /^Input/ })
    expect(legend.getAttribute("aria-pressed")).toBe("false")
    expect(legend.querySelector(".line-through")).toBeTruthy()
    const output = screen.getByTestId("chart-tokens").querySelector<HTMLElement>('[data-series="output"]')!
    expect(parseFloat(output.style.height)).toBeGreaterThanOrEqual(1)
  })

  it("shows an empty chart, with the way back, when every kind is off", async () => {
    renderAt("?hide=input&hide=output&hide=cacheRead&hide=cacheWrite")
    await ready()
    expect(screen.getByTestId("chart-tokens-empty").textContent).toMatch(/Turn one back on in the legend/)
  })
})

describe("keyboard and touch", () => {
  it("is one tab stop per chart, moves along the buckets with the arrow keys, and shows what the mark says", async () => {
    renderAt("?range=7d")
    await ready()
    const marks = within(screen.getByTestId("chart-tokens")).getAllByRole("img")
    expect(marks.filter((mark) => mark.tabIndex === 0)).toHaveLength(1)
    act(() => marks[0]!.focus())
    expect(screen.getByTestId("chart-tooltip").textContent).toContain("Input")
    // The tooltip says what the mark's name says: every kind's figure, to the digit.
    const said = [...marks[0]!.getAttribute("aria-label")!.matchAll(/(Input|Output|Cache read|Cache write) ([\d,]*\d)/g)]
    expect(said).toHaveLength(4)
    for (const [, kind, figure] of said) expect(screen.getByTestId("chart-tooltip").textContent).toContain(`${figure}${kind}`)
    fireEvent.keyDown(marks[0]!, { key: "ArrowRight" })
    expect(document.activeElement).toBe(marks[1])
    expect(marks[1]!.getAttribute("aria-label")!.startsWith(screen.getByTestId("chart-tooltip").querySelector("p")!.textContent!)).toBe(true)
    fireEvent.keyDown(marks[1]!, { key: "End" })
    expect(document.activeElement).toBe(marks[6])
    fireEvent.keyDown(marks[6]!, { key: "Home" })
    expect(document.activeElement).toBe(marks[0])
    act(() => marks[0]!.blur())
    expect(screen.queryByTestId("chart-tooltip")).toBeNull()
  })

  it("a tap shows a bucket's figures without hover, and a tap elsewhere or Escape puts them away", async () => {
    renderAt("?range=7d")
    await ready()
    const plot = within(screen.getByTestId("chart-sessions")).getByRole("group")
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 700, bottom: 176, width: 700, height: 176, x: 0, y: 0, toJSON: () => ({}) })
    fireEvent.pointerDown(plot, { clientX: 150, pointerType: "touch" })
    expect(screen.getByTestId("chart-tooltip").textContent).toContain("Sessions")
    fireEvent.pointerDown(document.body, { pointerType: "touch" })
    expect(screen.queryByTestId("chart-tooltip")).toBeNull()
    fireEvent.pointerDown(plot, { clientX: 650, pointerType: "touch" })
    expect(screen.getByTestId("chart-tooltip")).toBeTruthy()
    fireEvent.keyDown(within(screen.getByTestId("chart-sessions")).getAllByRole("img")[0]!, { key: "Escape" })
    expect(screen.queryByTestId("chart-tooltip")).toBeNull()
  })
})

describe("the pointer and the keyboard together", () => {
  const PLOT = { left: 0, top: 0, right: 700, bottom: 176, width: 700, height: 176, x: 0, y: 0, toJSON: () => ({}) }
  async function chart() {
    renderAt("?range=7d")
    await ready()
    const card = within(screen.getByTestId("chart-sessions"))
    const plot = card.getByRole("group")
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(PLOT)
    return { plot, marks: card.getAllByRole("img") }
  }
  const dayOf = (mark: HTMLElement) => mark.getAttribute("aria-label")!.split(":")[0]!
  const shownDay = () => screen.queryByTestId("chart-tooltip")?.querySelector("p")?.textContent ?? null

  it("shows the mark that moved last: an arrow key over a resting mouse, the mouse once it moves again", async () => {
    const { plot, marks } = await chart()
    fireEvent.pointerDown(plot, { clientX: 150, pointerType: "mouse" })
    act(() => marks[1]!.focus())
    expect(shownDay()).toBe(dayOf(marks[1]!))
    fireEvent.keyDown(marks[1]!, { key: "ArrowRight" })
    fireEvent.keyDown(marks[2]!, { key: "ArrowRight" })
    expect(shownDay()).toBe(dayOf(marks[3]!))
    fireEvent.pointerMove(plot, { clientX: 550, pointerType: "mouse" })
    expect(shownDay()).toBe(dayOf(marks[5]!))
    // The mouse gives it back to the mark that has focus.
    fireEvent.pointerLeave(plot, { pointerType: "mouse" })
    expect(shownDay()).toBe(dayOf(marks[3]!))
  })

  it("Escape puts away a focused mark's tooltip too, and the next arrow key brings one back", async () => {
    const { plot, marks } = await chart()
    fireEvent.pointerDown(plot, { clientX: 650, pointerType: "mouse" })
    act(() => marks[6]!.focus())
    fireEvent.pointerLeave(plot, { pointerType: "mouse" })
    fireEvent.keyDown(marks[6]!, { key: "Escape" })
    expect(shownDay()).toBeNull()
    expect(document.activeElement).toBe(marks[6])
    // At the last bucket there is nowhere further to go, but the key still asks for the figures.
    fireEvent.keyDown(marks[6]!, { key: "ArrowRight" })
    expect(shownDay()).toBe(dayOf(marks[6]!))
  })

  it("a tap elsewhere puts away the tooltip of a tapped mark that kept focus", async () => {
    const { plot, marks } = await chart()
    fireEvent.pointerDown(plot, { clientX: 150, pointerType: "touch" })
    act(() => marks[1]!.focus())
    fireEvent.pointerDown(document.body, { pointerType: "touch" })
    expect(shownDay()).toBeNull()
  })
})

describe("an answer that is held", () => {
  afterEach(() => onlineManager.setOnline(true))
  const CARDS = ["chart-tokens", "chart-engines", "chart-models", "chart-sessions", "chart-active", "chart-messages", "chart-comments", "chart-problems"]
  const statuses = () => CARDS.map((id) => screen.getByTestId(id).getAttribute("data-status"))

  it("keeps every chart when a refresh fails, under the error and its retry", async () => {
    const client = newClient()
    renderAt("", client)
    await ready()
    getMock.mockRejectedValueOnce(new Error("The gateway did not answer"))
    await act(async () => { await client.refetchQueries({ queryKey: ["usage-analytics"] }) })
    const alert = await screen.findByTestId("usage-error")
    expect(alert.textContent).toContain("The figures below are from before.")
    expect(statuses()).toEqual(CARDS.map(() => "ready"))
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }))
    await waitFor(() => expect(screen.queryByTestId("usage-error")).toBeNull())
  })

  it("does not pass off the last range's figures as a range that failed", async () => {
    renderAt("")
    await ready()
    getMock.mockRejectedValueOnce(new Error("The gateway did not answer"))
    fireEvent.click(screen.getByRole("radio", { name: "7 days" }))
    const alert = await screen.findByTestId("usage-error")
    expect(alert.textContent).not.toContain("from before")
    expect(statuses()).toEqual(CARDS.map(() => "error"))
  })

  it("asks again on coming back to the screen once the answer is old, and not before", async () => {
    const client = newClient()
    const first = renderAt("", client)
    await ready()
    first.unmount()
    const second = renderAt("", client)
    await ready()
    expect(requests()).toHaveLength(1)
    second.unmount()
    vi.setSystemTime(new Date(NOW.getTime() + 31_000))
    renderAt("", client)
    await waitFor(() => expect(requests()).toHaveLength(2))
  })

  it("says the figures are the last range's while a filter change waits for a connection", async () => {
    renderAt("")
    await ready()
    act(() => onlineManager.setOnline(false))
    fireEvent.click(screen.getByRole("radio", { name: "7 days" }))
    expect((await screen.findByTestId("usage-updating")).textContent).toContain("Waiting for a connection")
    expect(screen.getByTestId("chart-tokens").getAttribute("data-stale")).toBe("true")
    expect(screen.getByTestId("stat-tiles").getAttribute("aria-busy")).toBe("true")
    expect(requests()).toHaveLength(1)
  })
})

describe("loading, empty and failing", () => {
  it("shows each chart loading, then the figures", async () => {
    const pending = deferred<UsageAnalytics>()
    getMock.mockImplementation(() => pending.promise)
    renderAt("")
    expect(screen.getByTestId("chart-tokens-loading")).toBeTruthy()
    expect(screen.getByTestId("stat-tiles-loading")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /^Engine: all/ }))
    expect(await screen.findByText("Not loaded yet.")).toBeTruthy()
    pending.resolve(usageFixture())
    await ready()
    expect(screen.queryByTestId("chart-tokens-loading")).toBeNull()
  })

  it("shows an empty range as empty charts with zero tiles", async () => {
    getMock.mockImplementation(async (path: string) => {
      const params = new URL(path, "http://gateway").searchParams
      return emptyUsage({ from: params.get("from")!, to: params.get("to")! })
    })
    renderAt("")
    await ready()
    for (const id of ["chart-tokens", "chart-engines", "chart-models", "chart-sessions", "chart-active", "chart-messages", "chart-comments", "chart-problems"]) expect(screen.getByTestId(`${id}-empty`)).toBeTruthy()
    expect(tile("tile-sessions")).toContain("0")
    expect(tile("tile-cost")).toContain("Not recorded")
  })

  it("one failed request shows the error with a retry, and the retry shows the answer", async () => {
    getMock.mockRejectedValueOnce(new Error("The gateway did not answer"))
    renderAt("")
    const alert = await screen.findByTestId("usage-error")
    expect(alert.textContent).toContain("The gateway did not answer")
    expect(screen.getByTestId("chart-tokens-error")).toBeTruthy()
    expect(requests()).toHaveLength(1)
    expect(within(alert).getByRole("button", { name: "Try again" }).className).toContain("min-h-11")
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }))
    await ready()
    expect(requests()).toHaveLength(2)
    expect(screen.queryByTestId("usage-error")).toBeNull()
  })

  it("keeps the old figures, visibly stale, while a filter change loads", async () => {
    renderAt("")
    await ready()
    const before = tile("tile-tokens")
    const next = deferred<UsageAnalytics>()
    getMock.mockImplementation(() => next.promise)
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Date range" })).getByRole("radio", { name: "7 days" }))
    await screen.findByTestId("usage-updating")
    expect(tile("tile-tokens")).toBe(before)
    expect(screen.getByTestId("stat-tiles").className).toMatch(/opacity-55/)
    expect(screen.getByTestId("chart-tokens").getAttribute("data-stale")).toBe("true")
    expect(screen.queryByTestId("chart-tokens-loading")).toBeNull()

    next.resolve(usageFixture({ from: "2026-12-09", to: "2026-12-15", scale: 5 }))
    await waitFor(() => expect(tile("tile-tokens")).not.toBe(before))
    expect(screen.queryByTestId("usage-updating")).toBeNull()
    expect(screen.getByTestId("chart-tokens").getAttribute("data-stale")).toBeNull()
  })
})

describe("what the legend leaves to draw", () => {
  it("a range whose only tokens are cache reads is empty, in all three cards, once cache reads are off", async () => {
    getMock.mockImplementation(async (path: string) => {
      const data = answerFor(path)
      const strip = (tokens: UsageAnalytics["totals"]["tokens"]) => ({ ...tokens, input: 0, output: 0, cacheWrite: 0, total: tokens.cacheRead })
      return {
        ...data,
        totals: { ...data.totals, tokens: strip(data.totals.tokens) },
        buckets: data.buckets.map((entry) => ({ ...entry, tokens: strip(entry.tokens) })),
        byEngine: data.byEngine.map((group) => ({ ...group, tokens: strip(group.tokens) })),
        byModel: data.byModel.map((group) => ({ ...group, tokens: strip(group.tokens) })),
      }
    })
    renderAt("?hide=cacheRead")
    await ready()
    for (const id of ["chart-tokens", "chart-engines", "chart-models"]) expect(screen.getByTestId(`${id}-empty`).textContent).toMatch(/None of the kinds shown/)
    fireEvent.click(screen.getByRole("button", { name: /Cache read/ }))
    expect(screen.getByTestId("chart-tokens").getAttribute("data-status")).toBe("ready")
  })

  it("keeps two models that share a label as two table rows", async () => {
    const client = renderAt("")
    await ready()
    client.unmount()
    getMock.mockImplementation(async (path: string) => {
      const data = answerFor(path)
      return { ...data, byModel: [{ ...data.byModel[0]!, key: "claude-opus-5-5" }, { ...data.byModel[0]!, key: "claude-opus-5-5-preview" }] }
    })
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    renderAt("")
    await ready()
    fireEvent.click(within(screen.getByTestId("chart-models")).getByRole("button", { name: "Show as table" }))
    const table = within(within(screen.getByTestId("chart-models")).getByRole("table"))
    expect(table.getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(["Claude Opus 5.5", "Claude Opus 5.5"])
    expect(errors.mock.calls.some((call) => String(call[0]).includes("same key"))).toBe(false)
    errors.mockRestore()
  })
})

describe("the axis and the refusals", () => {
  it("counts sessions in whole steps, so no gridline is labelled with a rounded figure", async () => {
    getMock.mockImplementation(async (path: string) => {
      const data = answerFor(path)
      return { ...data, buckets: data.buckets.map((entry, index) => ({ ...entry, sessions: index === 0 ? 9 : 2 })) }
    })
    renderAt("?range=7d")
    await ready()
    const axis = within(screen.getByTestId("chart-sessions")).getByTestId("time-chart").firstElementChild!
    expect([...axis.children].map((tick) => tick.textContent)).toEqual(["0", "5", "10"])
  })

  it("counts a quiet range's active time in seconds, so a tick agrees with the tooltip", async () => {
    getMock.mockImplementation(async (path: string) => {
      const data = answerFor(path)
      return { ...data, totals: { ...data.totals, activeMs: 90_000 }, buckets: data.buckets.map((entry) => ({ ...entry, activeMs: 30_000 })) }
    })
    renderAt("?range=7d")
    await ready()
    const axis = within(screen.getByTestId("chart-active")).getByTestId("time-chart").firstElementChild!
    expect(axis.textContent).toMatch(/\d+s/)
    expect(axis.textContent).not.toMatch(/\.\dm/)
  })

  it("a refused request says so plainly and offers no retry that cannot work", async () => {
    getMock.mockRejectedValue(new ApiError(403, "Forbidden"))
    renderAt("")
    const alert = await screen.findByTestId("usage-error")
    expect(alert.textContent).toMatch(/is for the operator/)
    expect(within(alert).queryByRole("button")).toBeNull()
  })

  it("shows no loading placeholder for the tiles once the request has failed", async () => {
    getMock.mockRejectedValue(new Error("down"))
    renderAt("")
    await screen.findByTestId("usage-error")
    expect(screen.queryByTestId("stat-tiles-loading")).toBeNull()
    expect(screen.queryByRole("status", { name: "Loading totals" })).toBeNull()
  })
})
