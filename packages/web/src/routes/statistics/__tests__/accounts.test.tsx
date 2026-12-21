import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { queryKeys } from "@/lib/query-keys"
import { tokens, usageFixture } from "./fixtures"

const getMock = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api")>()
  return { ...actual, get: getMock }
})

import { UsageSection } from "../usage-section"

const NOW = new Date(2026, 11, 15, 12, 0, 0)

function Where() {
  const location = useLocation()
  return <output data-testid="address">{location.pathname + location.search}</output>
}

function renderAt(search: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })
  client.setQueryData(queryKeys.org.all, { employees: [] })
  client.setQueryData(queryKeys.engines.all, { default: "claude", engines: { claude: { name: "claude", models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" }] } } })
  client.setQueryData(["departments"], [])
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
const ready = () => screen.findByTestId("stat-tiles")

/** Today's answer for a request, with `change` applied. */
function answers(change: (data: UsageAnalytics) => UsageAnalytics = (data) => data) {
  getMock.mockImplementation(async (path: string) => {
    const params = new URL(path, "http://gateway").searchParams
    return change(usageFixture({ from: params.get("from")!, to: params.get("to")!, bucket: params.get("bucket") as "day" }))
  })
}

/** An answer where only some logins exist, so an engine can have one. */
const onlyLogins = (...keep: string[]) => (data: UsageAnalytics): UsageAnalytics => ({
  ...data,
  byAccount: data.byAccount.filter((login) => keep.includes(`${login.engine}|${login.key}`)),
  accounts: data.accounts.filter((account) => keep.includes(`${account.engine}|${account.key}`)),
  options: { ...data.options, account: data.options.account.filter((key) => key === "__none__" || keep.some((entry) => entry.endsWith(`|${key}`))) },
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  getMock.mockReset()
  answers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const openAccountFilter = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /^Account: / }))
  return screen.findByRole("dialog", { name: "Account filter" })
}
const group = (name: string) => within(screen.getByRole("group", { name }))

describe("the account filter", () => {
  it("lists the logins under their engine, named as Engines names them", async () => {
    renderAt("")
    await ready()
    const popover = await openAccountFilter()
    expect(within(popover).getByRole("searchbox").className).toContain("h-11") // the list is long enough to search
    for (const engine of ["Claude", "Codex", "opencode", "Not recorded"]) expect(within(popover).getByRole("group", { name: engine })).toBeTruthy()
    expect(group("Claude").getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual(["All Claude accounts", "CI runner on build-host.example", "Gateway's own login", "Work"])
    expect(group("Codex").getByRole("checkbox", { name: "Gateway's own login" })).toBeTruthy()
    expect(group("Codex").getByRole("checkbox", { name: "Login on ann@build-host.example" })).toBeTruthy()
    expect(group("Not recorded").getByRole("checkbox", { name: "Login not recorded" })).toBeTruthy()
  })

  it("has one choice per engine that picks all its logins, and the address holds each of them", async () => {
    renderAt("")
    await ready()
    await openAccountFilter()
    fireEvent.click(group("Claude").getByRole("checkbox", { name: "All Claude accounts" }))
    await waitFor(() => expect(requests()).toHaveLength(2))
    const logins = ["claude@ci@build-host.example", "claude", "claude:work"] // as the list shows them: by name
    expect(searchOf().getAll("account")).toEqual(logins)
    expect(requests()[1]!.searchParams.getAll("account")).toEqual(logins)
    for (const name of ["Gateway's own login", "Work", "CI runner on build-host.example"]) expect((group("Claude").getByRole("checkbox", { name }) as HTMLInputElement).checked).toBe(true)
    expect((group("Codex").getByRole("checkbox", { name: "All Codex accounts" }) as HTMLInputElement).checked).toBe(false)
    expect(screen.getByRole("button", { name: "Account: Claude: CI runner on build-host.example, Claude: Gateway's own login, Claude: Work" })).toBeTruthy()
  })

  it("ticks the engine's choice only when every login is ticked, and shows it mixed while some are", async () => {
    renderAt("?account=claude%3Awork")
    await ready()
    await openAccountFilter()
    const all = group("Claude").getByRole("checkbox", { name: "All Claude accounts" }) as HTMLInputElement
    expect(all.checked).toBe(false)
    expect(all.indeterminate).toBe(true)
    // Picking it from a mixed state completes the engine; picking it again clears the engine and nothing else.
    fireEvent.click(group("Codex").getByRole("checkbox", { name: "Gateway's own login" }))
    fireEvent.click(all)
    expect(searchOf().getAll("account").sort()).toEqual(["claude", "claude:work", "claude@ci@build-host.example", "codex"])
    expect(all.checked).toBe(true)
    expect(all.indeterminate).toBe(false)
    fireEvent.click(all)
    expect(searchOf().getAll("account")).toEqual(["codex"])
  })

  it("lists an engine with one login as that login, with no choice for the whole engine", async () => {
    answers(onlyLogins("claude|claude", "claude|claude:work", "codex|codex", "opencode|opencode/alpha", "opencode|opencode/beta"))
    renderAt("")
    await ready()
    await openAccountFilter()
    expect(group("Codex").queryByRole("checkbox", { name: /^All / })).toBeNull()
    expect(group("Codex").getAllByRole("checkbox")).toHaveLength(1)
    expect(group("Claude").getByRole("checkbox", { name: "All Claude accounts" })).toBeTruthy()
  })

  it("reads the address, names the one chosen with its engine, and sends it to the gateway", async () => {
    renderAt("?account=claude%3Awork&account=__none__")
    await ready()
    expect(requests()[0]!.searchParams.getAll("account")).toEqual(["claude:work", "__none__"])
    expect(screen.getByRole("button", { name: "Account: Claude: Work, Login not recorded" })).toBeTruthy()
    const popover = await openAccountFilter()
    expect((within(popover).getByRole("checkbox", { name: "Work" }) as HTMLInputElement).checked).toBe(true)
    expect((within(popover).getByRole("checkbox", { name: "Login not recorded" }) as HTMLInputElement).checked).toBe(true)
  })

  it("names a single choice with its engine, since the heading is not beside the button", async () => {
    renderAt("?account=claude%3Awork")
    await ready()
    expect(screen.getByRole("button", { name: "Account: Claude: Work" })).toBeTruthy()
  })

  it("keeps a login the date range does not have in the list, so it can be unticked", async () => {
    renderAt("?account=claude%3Aretired")
    await ready()
    await openAccountFilter()
    const gone = group("Not in this date range").getByRole("checkbox", { name: "claude:retired" })
    fireEvent.click(gone)
    expect(searchOf().getAll("account")).toEqual([])
  })

  it("clears with the other filters", async () => {
    renderAt("?account=claude&split=account")
    await ready()
    fireEvent.click(screen.getByTestId("clear-filters"))
    expect(address()).toBe("/statistics?split=account")
  })
})

/** The figure a column of the time chart says is in it: `… 1,234 in all tokens`. */
const barTotals = () =>
  [...screen.getByTestId("chart-tokens").querySelectorAll("[data-bucket]")].map((bar) => Number(/([\d,]+) in all tokens$/.exec(bar.getAttribute("aria-label")!)![1]!.replaceAll(",", "")))

describe("the split of Tokens over time", () => {
  const split = (name: string) => fireEvent.click(within(screen.getByRole("radiogroup", { name: "Split tokens over time by" })).getByRole("radio", { name }))

  it("is by kind unless the address says otherwise, and writes only what is not the default", async () => {
    renderAt("")
    await ready()
    expect(within(screen.getByRole("radiogroup", { name: "Split tokens over time by" })).getByRole("radio", { name: "Kind" }).getAttribute("aria-checked")).toBe("true")
    split("Account")
    expect(address()).toBe("/statistics?split=account")
    split("Kind")
    expect(address()).toBe("/statistics")
  })

  it("is read from the address, and a value it does not know is ignored", async () => {
    renderAt("?split=model")
    await ready()
    expect(within(screen.getByRole("radiogroup", { name: "Split tokens over time by" })).getByRole("radio", { name: "Model" }).getAttribute("aria-checked")).toBe("true")
    cleanup()
    renderAt("?split=employee")
    await ready()
    expect(within(screen.getByRole("radiogroup", { name: "Split tokens over time by" })).getByRole("radio", { name: "Kind" }).getAttribute("aria-checked")).toBe("true")
  })

  it("sends no request for a split: the one answer carries every ranking", async () => {
    renderAt("")
    await ready()
    split("Engine")
    split("Account")
    split("Model")
    expect(requests()).toHaveLength(1)
  })

  it("splits by account into the seven largest logins and Other, each named with its engine", async () => {
    renderAt("?split=account")
    await ready()
    const items = within(screen.getByTestId("series-legend")).getAllByRole("listitem")
    expect(items.map((item) => item.textContent)).toEqual([
      "Claude: Gateway's own login",
      "Claude: Work",
      "Codex: Gateway's own login",
      "opencode: alpha",
      "Claude: CI runner on build-host.example",
      "opencode: beta",
      "opencode: gamma",
      "Other",
    ])
    // slots 1 to 7 in rank order, then the neutral
    const swatches = items.map((item) => (item.firstElementChild as HTMLElement).style.background)
    expect(swatches).toEqual([1, 2, 3, 4, 5, 6, 7].map((slot) => `var(--viz-series-${slot})`).concat("var(--viz-other)"))
  })

  it("splits by engine and by model, with no Other where the ranking covers everything", async () => {
    renderAt("?split=engine")
    await ready()
    expect(within(screen.getByTestId("series-legend")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Claude", "opencode", "Codex"])
    split("Model")
    expect(within(screen.getByTestId("series-legend")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Claude Opus 5.5", "Claude Sonnet 5.5", "Model not named"])
  })

  it("keeps every bar's total the same whatever the split", async () => {
    renderAt("")
    await ready()
    const byKind = barTotals()
    expect(byKind.length).toBeGreaterThan(20)
    for (const name of ["Engine", "Account", "Model"]) {
      split(name)
      expect(barTotals(), name).toEqual(byKind)
    }
  })

  it("leaves a kind switched off out of every split, and the totals still agree", async () => {
    renderAt("?hide=cacheRead")
    await ready()
    const byKind = barTotals()
    for (const name of ["Engine", "Account", "Model"]) {
      split(name)
      expect(barTotals(), name).toEqual(byKind)
    }
    const all = usageFixture({ from: "2026-11-16", to: "2026-12-15" }).buckets.map((bucket) => bucket.tokens.total)
    expect(byKind[0]!).toBeLessThan(all[0]!)
  })

  it("puts what the ranking has no series for in Other, so the bar still adds up", async () => {
    renderAt("?split=account")
    await ready()
    const bar = screen.getByTestId("chart-tokens").querySelector("[data-bucket]")!
    const name = bar.getAttribute("aria-label")!
    const labels = within(screen.getByTestId("series-legend")).getAllByRole("listitem").map((item) => item.textContent!)
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const parts = labels.map((label) => Number(new RegExp(`${escape(label)} ([\\d,]+)(?:,| in all)`).exec(name)![1]!.replaceAll(",", "")))
    expect(parts.at(-1)).toBeGreaterThan(0) // Other
    const total = Number(/([\d,]+) in all tokens$/.exec(name)![1]!.replaceAll(",", ""))
    expect(parts.reduce((sum, value) => sum + value, 0)).toBe(total)
  })

  it("keeps each engine's login not recorded as a series of its own, and the bar still adds up", async () => {
    // Right after an upgrade every engine has history no login was recorded for: one `__none__` each.
    answers((data) => {
      const unnamed = (engine: string, share: number) => ({
        ...data.byAccount.find((login) => login.engine === engine && login.key !== "__none__")!,
        key: "__none__",
        byModel: [],
        perBucket: data.buckets.map((bucket) => tokens(...(["input", "output", "cacheRead", "cacheWrite"] as const).map((kind) => Math.round(bucket.tokens[kind] * share)) as [number, number, number, number])),
      })
      return { ...data, byAccount: [unnamed("claude", 0.1), unnamed("codex", 0.1), ...data.byAccount.filter((login) => login.key !== "__none__")] }
    })
    const problems = vi.spyOn(console, "error").mockImplementation(() => {})
    renderAt("?split=account")
    await ready()
    const labels = within(screen.getByTestId("series-legend")).getAllByRole("listitem").map((item) => item.textContent!)
    expect(labels.slice(0, 2)).toEqual(["Claude: Login not recorded", "Codex: Login not recorded"])
    expect(new Set(labels).size).toBe(labels.length)
    expect(problems.mock.calls.filter(([message]) => /same key/.test(String(message)))).toEqual([])
    problems.mockRestore()
    const name = screen.getByTestId("chart-tokens").querySelector("[data-bucket]")!.getAttribute("aria-label")!
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const parts = labels.map((label) => Number(new RegExp(`${escape(label)} ([\\d,]+)(?:,| in all)`).exec(name)![1]!.replaceAll(",", "")))
    expect(parts.slice(0, 2).every((part) => part > 0)).toBe(true)
    expect(parts.reduce((sum, value) => sum + value, 0)).toBe(Number(/([\d,]+) in all tokens$/.exec(name)![1]!.replaceAll(",", "")))
  })

  it("tabulates the split: a column per series and the total", async () => {
    renderAt("?split=account")
    await ready()
    fireEvent.click(within(screen.getByTestId("chart-tokens")).getByRole("button", { name: "Show as table" }))
    const table = await screen.findByRole("table", { name: "Tokens over time" })
    const head = within(table).getAllByRole("columnheader").map((cell) => cell.textContent)
    expect(head[0]).toBe("Day")
    expect(head).toContain("Claude: Work")
    expect(head.slice(-2)).toEqual(["Other", "Total"])
  })
})

describe("the Accounts chart", () => {
  const card = () => within(screen.getByTestId("chart-accounts"))

  it("has a row for all of an engine's accounts, its logins under it", async () => {
    renderAt("")
    await ready()
    const claude = screen.getByTestId("chart-accounts").querySelector('[data-engine="claude"]')!
    expect(within(claude as HTMLElement).getByText("All Claude accounts")).toBeTruthy()
    const logins = [...claude.querySelectorAll("[data-row^='login:']")].map((row) => row.getAttribute("data-row"))
    expect(logins).toEqual(["login:claude|claude", "login:claude|claude:work", "login:claude|claude@ci@build-host.example", "login:claude|__none__"])
    expect(claude.querySelector("[data-row='engine:claude']")).toBeTruthy()
  })

  it("names a login by its name, the gateway's own login, and where another machine's runs", async () => {
    renderAt("")
    await ready()
    const claude = within(screen.getByTestId("chart-accounts").querySelector('[data-engine="claude"]') as HTMLElement)
    expect(claude.getByRole("button", { name: /^Gateway's own login/ })).toBeTruthy()
    expect(claude.getByRole("button", { name: /^Work/ })).toBeTruthy()
    const remote = claude.getByRole("button", { name: /^CI runner on build-host\.example/ })
    expect(remote.textContent).toContain("CI runner")
    expect(remote.textContent).toContain("on build-host.example")
    expect(claude.getByRole("button", { name: /^Login not recorded/ })).toBeTruthy()
  })

  it("says in one line what a login not recorded is", async () => {
    renderAt("")
    await ready()
    expect(screen.getByTestId("login-not-recorded-note").textContent).toBe("“Login not recorded”: used before this version, or on a model id that does not name its provider.")
    cleanup()
    answers(onlyLogins("claude|claude", "codex|codex"))
    renderAt("")
    await ready()
    expect(screen.queryByTestId("login-not-recorded-note")).toBeNull()
  })

  it("is one row for an engine with one login, named with its engine", async () => {
    answers(onlyLogins("claude|claude", "claude|claude:work", "codex|codex"))
    renderAt("")
    await ready()
    const codex = screen.getByTestId("chart-accounts").querySelector('[data-engine="codex"]')!
    expect(codex.querySelector("[data-row^='engine:']")).toBeNull()
    expect(codex.querySelectorAll("[data-row^='login:']")).toHaveLength(1)
    expect(within(codex as HTMLElement).getByRole("button", { name: /^Codex: Gateway's own login/ })).toBeTruthy()
  })

  it("opens a login to its models, and closes it", async () => {
    renderAt("")
    await ready()
    const work = card().getByRole("button", { name: /^Work/ })
    expect(work.getAttribute("aria-expanded")).toBe("false")
    expect(screen.getByTestId("chart-accounts").querySelector("[data-row^='model:claude|claude:work']")).toBeNull()
    fireEvent.click(work)
    expect(work.getAttribute("aria-expanded")).toBe("true")
    const models = [...screen.getByTestId("chart-accounts").querySelectorAll("[data-row^='model:claude|claude:work']")].map((row) => row.textContent)
    expect(models).toHaveLength(2)
    expect(models.join(" ")).toContain("Claude Opus 5.5")
    expect(models.join(" ")).toContain("Claude Sonnet 5.5")
    fireEvent.click(work)
    expect(screen.getByTestId("chart-accounts").querySelector("[data-row^='model:claude|claude:work']")).toBeNull()
  })

  it("draws every level's bars to one scale, so a login that is half of its engine is half as long", async () => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private notify: (entries: Array<{ contentRect: { width: number } }>) => void) {}
      observe() { this.notify([{ contentRect: { width: 330 } }]) }
      disconnect() {}
    })
    try {
      renderAt("")
      await ready()
      fireEvent.click(card().getByRole("button", { name: /^Work/ }))
      const barOf = (row: string) => {
        const parts = [...screen.getByTestId("chart-accounts").querySelector(`[data-row='${row}']`)!.querySelectorAll<HTMLElement>("[data-series]")]
        return parts.slice(0, 4).reduce((sum, part) => sum + Number.parseFloat(part.style.width), 0)
      }
      const data = (await getMock.mock.results[0]!.value) as UsageAnalytics
      const perToken = barOf("engine:claude") / data.byEngine.find(({ key }) => key === "claude")!.tokens.total
      const work = data.byAccount.find(({ key }) => key === "claude:work")!
      const opus = work.byModel[0]!
      expect(Math.abs(barOf("login:claude|claude:work") - work.tokens.total * perToken)).toBeLessThan(4)
      expect(Math.abs(barOf(`model:claude|claude:work|${opus.key}`) - opus.tokens.total * perToken)).toBeLessThan(4)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("ranks engines and logins by the kinds still shown, as the other charts do", async () => {
    // By every kind the gateway's own login leads, and Claude does; without cache reads, Work does, and Codex.
    const heavy = tokens(1, 1, 9_000_000, 1)
    answers((data) => {
      const only = onlyLogins("claude|claude", "claude|claude:work", "codex|codex")(data)
      const figures: Record<string, ReturnType<typeof tokens>> = { claude: heavy, "claude:work": tokens(500, 0, 10, 0), codex: tokens(9_000, 0, 0, 0) }
      const byAccount = only.byAccount.map((login) => ({ ...login, tokens: figures[login.key]! }))
      const total = (engine: string) => tokens(...(["input", "output", "cacheRead", "cacheWrite"] as const).map((kind) => byAccount.filter((login) => login.engine === engine).reduce((sum, login) => sum + login.tokens[kind], 0)) as [number, number, number, number])
      return { ...only, byAccount, byEngine: data.byEngine.filter(({ key }) => key !== "opencode").map((engine) => ({ ...engine, tokens: total(engine.key) })) }
    })
    const order = () => [...screen.getByTestId("chart-accounts").querySelectorAll("[data-row]")].map((row) => row.getAttribute("data-row"))
    renderAt("")
    await ready()
    expect(order()).toEqual(["engine:claude", "login:claude|claude", "login:claude|claude:work", "login:codex|codex"])
    cleanup()
    renderAt("?hide=cacheRead")
    await ready()
    expect(order()).toEqual(["login:codex|codex", "engine:claude", "login:claude|claude:work", "login:claude|claude"])
  })

  it("says why it is empty as the other token charts do, when only a hidden kind has tokens", async () => {
    answers((data) => {
      const cached = <T extends { tokens: ReturnType<typeof tokens> }>(entry: T): T => ({ ...entry, tokens: tokens(0, 0, entry.tokens.cacheRead, 0) })
      return { ...data, totals: cached(data.totals), buckets: data.buckets.map(cached), byEngine: data.byEngine.map(cached), byModel: data.byModel.map(cached), byAccount: data.byAccount.map(cached) }
    })
    renderAt("?hide=cacheRead")
    await ready()
    const why = "None of the kinds shown were recorded in this range. Turn another on in the legend."
    for (const id of ["chart-tokens", "chart-engines", "chart-models", "chart-accounts"]) expect(screen.getByTestId(id).textContent).toContain(why)
  })

  it("has every figure per login in its table", async () => {
    renderAt("")
    await ready()
    fireEvent.click(card().getByRole("button", { name: "Show as table" }))
    const table = await screen.findByRole("table", { name: "Tokens by account" })
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Account", "Input", "Output", "Cache read", "Cache write", "Total", "Cost", "Turns"])
    const rows = within(table).getAllByRole("row").slice(1)
    const data = usageFixture({ from: "2026-11-16", to: "2026-12-15" })
    const work = data.byAccount.find((login) => login.key === "claude:work")!
    const row = rows.find((entry) => within(entry).queryByRole("rowheader")?.textContent === "Claude: Work")!
    const cells = within(row).getAllByRole("cell").map((cell) => cell.textContent)
    expect(cells.slice(0, 5)).toEqual([work.tokens.input, work.tokens.output, work.tokens.cacheRead, work.tokens.cacheWrite, work.tokens.total].map((value) => value.toLocaleString("en")))
    expect(cells[6]).toBe(work.turns.toLocaleString("en"))
    expect(cells[5]).toMatch(/^\$/)
    // the engine's own row heads its logins, and an engine with one login has no such row
    expect(rows.map((entry) => within(entry).getByRole("rowheader").textContent)).toContain("Claude, all accounts")
  })

  it("leaves a kind switched off out of the bars, as it does of the other charts", async () => {
    renderAt("?hide=cacheRead")
    await ready()
    const claude = screen.getByTestId("chart-accounts").querySelector('[data-row="engine:claude"]')!
    expect(claude.querySelector("[data-series='cacheRead']")).toBeNull()
    expect(claude.querySelector("[data-series='output']")).toBeTruthy()
  })
})
