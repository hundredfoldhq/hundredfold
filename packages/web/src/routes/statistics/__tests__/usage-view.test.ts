import { describe, expect, it } from "vitest"
import {
  addDays,
  applyUsageView,
  bucketCount,
  clearFilters,
  defaultView,
  effectiveBucket,
  hasActiveFilters,
  localToday,
  parseUsageView,
  usageRequest,
  weekStart,
  type UsageView,
} from "../usage-view"

const parse = (search: string) => parseUsageView(new URLSearchParams(search))
const write = (view: UsageView, existing = "") => applyUsageView(new URLSearchParams(existing), view).toString()

describe("the address to the view", () => {
  it("reads an empty address as the defaults: 30 days, by day, nothing filtered or hidden", () => {
    expect(parse("")).toEqual(defaultView())
  })

  it("reads a preset, a bucket, repeated filter values and hidden kinds", () => {
    const view = parse("range=7d&bucket=week&engine=claude&engine=codex&model=m1&employee=__none__&department=platform&source=cron&source=web&hide=cacheRead&hide=input")
    expect(view.range).toEqual({ kind: "preset", preset: "7d" })
    expect(view.bucket).toBe("week")
    expect(view.filters).toEqual({ engine: ["claude", "codex"], account: [], model: ["m1"], employee: ["__none__"], department: ["platform"], source: ["cron", "web"] })
    expect(view.hide).toEqual(["input", "cacheRead"])
  })

  it("reads from= and to= as a custom range, which wins over range=", () => {
    expect(parse("range=7d&from=2026-10-01&to=2026-10-31").range).toEqual({ kind: "custom", from: "2026-10-01", to: "2026-10-31" })
  })

  it("ignores what it does not know: a bad range, bucket, source or kind, a lone from, an impossible or reversed day", () => {
    expect(parse("range=1y&bucket=hour&source=carrier-pigeon&source=cron&hide=everything&hide=output").range).toEqual({ kind: "preset", preset: "30d" })
    const view = parse("range=1y&bucket=hour&source=carrier-pigeon&source=cron&hide=everything&hide=output")
    expect(view.bucket).toBe("day")
    expect(view.filters.source).toEqual(["cron"])
    expect(view.hide).toEqual(["output"])
    expect(parse("from=2026-10-01").range).toEqual({ kind: "preset", preset: "30d" })
    expect(parse("from=2026-02-31&to=2026-03-10").range).toEqual({ kind: "preset", preset: "30d" })
    expect(parse("from=2026-10-31&to=2026-10-01&range=90d").range).toEqual({ kind: "preset", preset: "90d" })
    expect(parse("from=1900-01-01&to=2026-12-15").range).toEqual({ kind: "preset", preset: "30d" })
  })

  it("ignores what the gateway would refuse: a day before 1970, a value over 200 characters or with a control character", () => {
    expect(parse("from=1969-01-01&to=1970-03-01").range).toEqual({ kind: "preset", preset: "30d" })
    expect(parse("from=1994-01-01&to=2026-12-15").range).toEqual({ kind: "custom", from: "1994-01-01", to: "2026-12-15" })
    expect(parse(`model=${"m".repeat(200)}&model=${"n".repeat(201)}&model=a%01b`).filters.model).toEqual(["m".repeat(200)])
  })

  it("reads split= as kind, engine, account or model, and ignores a value it does not know", () => {
    expect(parse("").split).toBe("kind")
    for (const split of ["kind", "engine", "account", "model"] as const) expect(parse(`split=${split}`).split).toBe(split)
    for (const bad of ["split=employee", "split=", "split=ACCOUNT", "split=account,model"]) expect(parse(bad).split, bad).toBe("kind")
  })

  it("leaves the default split out of the address, and writes any other", () => {
    expect(write({ ...defaultView(), split: "kind" })).toBe("")
    expect(write({ ...defaultView(), split: "engine" })).toBe("split=engine")
  })

  it("drops repeated and empty filter values, and takes hide= as repeated or comma-separated", () => {
    const view = parse("engine=claude&engine=claude&engine=&engine=%20codex%20&hide=cacheRead,input&hide=input")
    expect(view.filters.engine).toEqual(["claude", "codex"])
    expect(view.hide).toEqual(["input", "cacheRead"])
  })
})

describe("the view to the address", () => {
  it("leaves the defaults out: nothing is written for the defaults", () => {
    expect(write(defaultView())).toBe("")
    expect(write({ ...defaultView(), range: { kind: "preset", preset: "30d" }, bucket: "day" })).toBe("")
  })

  it("writes every setting, filters repeated, in one order", () => {
    const view: UsageView = {
      range: { kind: "preset", preset: "90d" },
      bucket: "month",
      filters: { engine: ["claude", "codex"], account: ["claude:work", "__none__"], model: [], employee: ["__none__"], department: [], source: ["web"] },
      hide: ["cacheRead"],
      split: "account",
    }
    expect(write(view)).toBe("range=90d&bucket=month&engine=claude&engine=codex&account=claude%3Awork&account=__none__&employee=__none__&source=web&split=account&hide=cacheRead")
  })

  it("writes a custom range as from and to, and no range", () => {
    expect(write({ ...defaultView(), range: { kind: "custom", from: "2026-10-01", to: "2026-10-31" } })).toBe("from=2026-10-01&to=2026-10-31")
  })

  it("round-trips the account filter and the split", () => {
    const search = "account=claude%3Awork&account=claude%40ci%40build-host.example&account=__none__&split=model"
    const view = parse(search)
    expect(view.filters.account).toEqual(["claude:work", "claude@ci@build-host.example", "__none__"])
    expect(view.split).toBe("model")
    expect(write(view)).toBe(search)
    expect(parse(write(view))).toEqual(view)
  })

  it("round-trips, and keeps a parameter that is not its own", () => {
    const search = "foo=bar&range=7d&engine=a&engine=b&hide=output"
    const view = parse(search)
    expect(parse(write(view, search))).toEqual(view)
    expect(new URLSearchParams(write(view, search)).get("foo")).toBe("bar")
    expect(write(defaultView(), "foo=bar&range=7d&engine=a")).toBe("foo=bar")
  })
})

describe("clear all", () => {
  it("resets the range, bucket and every filter, and leaves the legend's hidden kinds alone", () => {
    const view = parse("range=7d&bucket=week&engine=claude&source=cron&hide=cacheRead")
    expect(hasActiveFilters(view)).toBe(true)
    const cleared = clearFilters(view)
    expect(cleared).toEqual({ ...defaultView(), hide: ["cacheRead"] })
    expect(hasActiveFilters(cleared)).toBe(false)
    expect(write(cleared)).toBe("hide=cacheRead")
  })

  it("clears an account filter with the rest, and leaves the split alone, as it leaves the legend", () => {
    const view = parse("account=claude%3Awork&split=account")
    expect(hasActiveFilters(view)).toBe(true)
    expect(write(clearFilters(view))).toBe("split=account")
  })

  it("is offered for a custom range and for nothing else being set", () => {
    expect(hasActiveFilters(parse("from=2026-10-01&to=2026-10-31"))).toBe(true)
    expect(hasActiveFilters(parse("hide=cacheRead"))).toBe(false)
    expect(hasActiveFilters(parse("range=30d"))).toBe(false)
  })
})

describe("bucket widening", () => {
  it("counts buckets the way the gateway does: a week from Monday, a month by calendar", () => {
    expect(weekStart("2026-12-15")).toBe("2026-12-14")
    expect(bucketCount("2026-11-16", "2026-12-15", "day")).toBe(30)
    expect(bucketCount("2026-12-14", "2026-12-20", "week")).toBe(1)
    expect(bucketCount("2026-12-13", "2026-12-14", "week")).toBe(2)
    expect(bucketCount("2026-11-30", "2026-12-01", "month")).toBe(2)
  })

  it("keeps the chosen bucket while it fits, and goes to the next wider when it would pass 400", () => {
    expect(effectiveBucket("2025-11-11", "2026-12-15", "day")).toBe("day") // 400 days
    expect(effectiveBucket("2025-11-10", "2026-12-15", "day")).toBe("week") // 401 days
    expect(effectiveBucket("2025-11-10", "2026-12-15", "week")).toBe("week")
    expect(effectiveBucket("2020-01-01", "2026-12-15", "day")).toBe("week") // 363 weeks
    expect(effectiveBucket("2010-01-01", "2026-12-15", "day")).toBe("month") // 878 weeks pass 400 too
    expect(effectiveBucket("1900-01-01", "2026-12-15", "month")).toBeNull()
  })

  it("asks for the wider bucket and says what it widened from, leaving the address's choice alone", () => {
    const view = parse("from=2025-01-01&to=2026-12-15")
    const request = usageRequest(view, "2026-12-15", "Europe/London")!
    expect(request.bucket).toBe("week")
    expect(request.widenedFrom).toBe("day")
    expect(new URLSearchParams(request.query).get("bucket")).toBe("week")
    expect(view.bucket).toBe("day")
    expect(usageRequest(parse("range=7d"), "2026-12-15", "UTC")!.widenedFrom).toBeNull()
  })
})

describe("the request", () => {
  it("is the range in local days, the browser's zone, the bucket and each filter value repeated", () => {
    const request = usageRequest(parse("range=7d&engine=claude&engine=codex&source=web"), "2026-12-15", "Europe/London")!
    expect(request.query).toBe("from=2026-12-09&to=2026-12-15&tz=Europe%2FLondon&bucket=day&engine=claude&engine=codex&source=web")
    expect(request.range).toEqual({ from: "2026-12-09", to: "2026-12-15" })
  })

  it("does not carry the legend: hidden kinds change what is drawn, not what is asked", () => {
    const a = usageRequest(parse("range=7d"), "2026-12-15", "UTC")!
    const b = usageRequest(parse("range=7d&hide=cacheRead"), "2026-12-15", "UTC")!
    expect(a.query).toBe(b.query)
  })

  it("counts today in the browser's calendar, and a preset back from it, inclusive", () => {
    expect(localToday(new Date(2026, 11, 5, 23, 59))).toBe("2026-12-05")
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
    expect(usageRequest(parse("range=90d"), "2026-12-15", "UTC")!.range.from).toBe("2026-09-17")
  })
})
