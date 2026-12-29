import { describe, expect, it } from "vitest"
import type { UsageAccount, UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { accountChoices } from "../filters"
import { ACCOUNT_NOT_RECORDED, accountLabel, accountName } from "../names"

const login = (key: string, name: string | null, host: string | null): UsageAccount => ({ key, engine: "claude", name, host })

describe("what a login is called", () => {
  it("calls an unnamed login of the gateway's own its own login, and only that", () => {
    expect(accountName(login("claude", null, null), "claude")).toEqual({ name: "Gateway's own login", host: null })
  })

  it("calls an unnamed login on another machine a login on its ssh destination, not the gateway's own", () => {
    expect(accountName(login("claude@ann@box", null, "ann@box"), "claude@ann@box")).toEqual({ name: "Login on ann@box", host: null })
    expect(accountLabel(login("claude@box", null, "box"), "claude@box")).toBe("Login on box")
  })

  it("follows a name with the machine, and reads a blank name as none", () => {
    expect(accountLabel(login("claude@ann@box:work", "CI runner", "ann@box"), "claude@ann@box:work")).toBe("CI runner on ann@box")
    expect(accountLabel(login("claude@box", "  ", "box"), "claude@box")).toBe("Login on box")
  })

  it("names the logins history cannot name", () => {
    expect(accountLabel(undefined, "__none__")).toBe(ACCOUNT_NOT_RECORDED)
  })

  it("tells two unnamed logins on one machine apart by their user", () => {
    const accounts = [login("claude@ann@box", null, "ann@box"), login("claude@bob@box", null, "bob@box")]
    const options = { account: ["claude@ann@box", "claude@bob@box"] } as UsageAnalytics["options"]
    const labels = accountChoices(options, accounts, []).groups.flatMap((group) => group.options.map((option) => option.label))
    expect(labels).toEqual(["Login on ann@box", "Login on bob@box"])
    expect(new Set(labels).size).toBe(2)
  })
})
