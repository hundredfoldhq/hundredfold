import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, renderHook, screen, waitFor } from "@testing-library/react"
import "@/test/preload-dialogs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Employee } from "@/lib/api"
import { activeFilterCount, filtersFromSearchParams, filtersToSearchParams, type TodoFilters } from "@/lib/todo-filters"
import { mountFilterBar, mountFilterSheet } from "@/test/filter-harness"
import { personFilterLabel, usePersonValues, withAccount } from "../person-filter"
import { agentFilterLabel, OPERATOR_ASSIGNEE, UNASSIGNED_FILTER } from "../util"

/* The board filters by the person and by the agent as two independent filters, ANDed. Each has its own chip, its own rows
 * and its own active chip; neither one's choice clears the other's. */

const auth = vi.hoisted(() => ({ value: null as unknown }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
const listPeople = vi.hoisted(() => vi.fn())
const getMemberPeople = vi.hoisted(() => vi.fn())
vi.mock("@/lib/accounts-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/accounts-api")>()), accountsApi: { listPeople, getMemberPeople } }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listLabels: vi.fn().mockResolvedValue({ labels: [] }) } }
})

beforeEach(() => {
  auth.value = null
  listPeople.mockResolvedValue([])
})

afterEach(() => vi.clearAllMocks())

const employee = { name: "some-employee", displayName: "Some Employee", department: "platform" } as Employee
const byName = new Map([[employee.name, employee]])

function person(id: string, displayName: string, over: Record<string, unknown> = {}) {
  return { id, email: `${id}@example.test`, displayName, initials: displayName.split(" ").map((word) => word[0]).join(""), instanceRole: "member", status: "active", boards: [], ...over }
}

function bar(filters: TodoFilters = { status: "open" }, extra: Parameters<typeof mountFilterBar>[1] = {}) {
  return mountFilterBar(filters, { employees: [employee], byName, ...extra })
}

async function open(testId: string) {
  fireEvent.click(screen.getByTestId(testId))
  await screen.findByRole("dialog")
}

/** The rows of the open panel, by name (an avatar's initials are not part of a row's name). */
const rows = async () => (await screen.findAllByRole("checkbox")).map((box) => box.closest("label")!.textContent)

describe("labels", () => {
  const me = { me: OPERATOR_ASSIGNEE, people: [{ id: "u1", displayName: "Pat Doe", initials: "PD" }], offerOperator: false }
  it("reads the person slot: Me, No person, a name; a person who is gone reads generically", () => {
    expect(personFilterLabel(undefined, me)).toBeNull()
    expect(personFilterLabel(OPERATOR_ASSIGNEE, me)).toBe("Me")
    expect(personFilterLabel(UNASSIGNED_FILTER, me)).toBe("No person")
    expect(personFilterLabel("user:u1", me)).toBe("Pat Doe")
    expect(personFilterLabel("user:gone", me)).toBe("Someone else")
  })
  it("reads the agent slot: No agent, a roster name, the raw name when it left the roster", () => {
    expect(agentFilterLabel(undefined, byName)).toBeNull()
    expect(agentFilterLabel(UNASSIGNED_FILTER, byName)).toBe("No agent")
    expect(agentFilterLabel("some-employee", byName)).toBe("Some Employee")
    expect(agentFilterLabel("gone-employee", byName)).toBe("gone-employee")
    // An old Assigned to me link filters the agent slot on the operator.
    expect(agentFilterLabel(OPERATOR_ASSIGNEE, byName)).toBe("Operator")
  })
  it("a member reads themself as Me and the operator as Operator", () => {
    const member = { me: "user:u1", people: [], offerOperator: true }
    expect(personFilterLabel("user:u1", member)).toBe("Me")
    expect(personFilterLabel(OPERATOR_ASSIGNEE, member)).toBe("Operator")
  })
})

describe("the board row has a Person chip and an Agent chip, and no Assignee chip", () => {
  it("shows both, unset", () => {
    bar()
    expect(screen.getByTestId("filter-chip-person").textContent).toContain("Person")
    expect(screen.getByTestId("filter-chip-agent").textContent).toContain("Agent")
    expect(screen.queryByTestId("filter-chip-assignee")).toBeNull()
  })

  it("Person on an instance with no accounts offers Me and No person, and asks for no people", async () => {
    bar()
    await open("filter-chip-person")
    expect(await rows()).toEqual(["Me", "No person"])
    expect(listPeople).not.toHaveBeenCalled()
  })

  it("Agent offers No agent, then each employee", async () => {
    bar()
    await open("filter-chip-agent")
    const labels = await rows()
    expect(labels).toHaveLength(2)
    expect(labels[0]).toBe("No agent")
    expect(labels[1]).toContain("Some Employee")
  })
})

describe("on an instance with accounts", () => {
  beforeEach(() => {
    auth.value = { principal: null, authState: { hasAccounts: true } }
    listPeople.mockResolvedValue([
      person("u1", "Pat Doe", { boards: [{ department: "platform", role: "collaborator" }] }),
      person("u2", "Sam Roe", { boards: [{ department: "other", role: "collaborator" }] }),
      person("u3", "Owen Poe", { instanceRole: "owner" }),
      person("u4", "Gone Goe", { status: "disabled", boards: [{ department: "platform", role: "viewer" }] }),
    ])
  })

  // The one owner is the operator: "Me" already filters on it, so its account is not listed again.
  it("a department board offers its own people, not the others, the disabled or the operator's own owner account", async () => {
    bar({ status: "open" }, { personBoard: "platform" })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await open("filter-chip-person")
    await waitFor(async () => expect(await rows()).toEqual(["Me", "No person", "PDPat Doe"]))
  })

  it("Everything offers every active person but the operator's own owner account", async () => {
    bar({ status: "open" }, { personBoard: null })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await open("filter-chip-person")
    await waitFor(async () => expect(await rows()).toEqual(["Me", "No person", "PDPat Doe", "SRSam Roe"]))
  })

  it("an old link filtering on the owner's own account still reads its name", async () => {
    bar({ status: "open", fields: { person: { values: ["user:u3"] } } }, { personBoard: null })
    await waitFor(() => expect(screen.getByTestId("filter-chip-person").textContent).toContain("Owen Poe"))
  })

  // Several owners share the desk: it is not "Me" to any one of them, and each owner, this browser's included, is a person by name.
  it("with several owners, the desk reads Operator (shared) and every owner is listed, the signed-in one too", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "u3", displayName: "Owen Poe" } }, authState: { hasAccounts: true } }
    listPeople.mockResolvedValue([person("u1", "Pat Doe"), person("u3", "Owen Poe", { instanceRole: "owner" }), person("u5", "Ola Toe", { instanceRole: "owner" })])
    const harness = bar({ status: "open" }, { personBoard: null })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await open("filter-chip-person")
    await waitFor(async () => expect(await rows()).toEqual(["Operator (shared)", "No person", "PDPat Doe", "OPOwen Poe", "OTOla Toe"]))
    fireEvent.click(screen.getByRole("checkbox", { name: "Operator (shared)" }))
    expect(harness.latest().fields?.person).toEqual({ values: [OPERATOR_ASSIGNEE] })
    await waitFor(() => expect(screen.getByTestId("filter-chip-person").textContent).toContain("Operator (shared)"))
  })

  it("with several owners and none of them this browser, the desk reads Operator (shared) and every owner is listed", async () => {
    listPeople.mockResolvedValue([person("u3", "Owen Poe", { instanceRole: "owner" }), person("u5", "Ola Toe", { instanceRole: "owner" })])
    bar({ status: "open" }, { personBoard: null })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await open("filter-chip-person")
    await waitFor(async () => expect(await rows()).toEqual(["Operator (shared)", "No person", "OPOwen Poe", "OTOla Toe"]))
  })

  it("the phone sheet reads the shared desk the same way", async () => {
    listPeople.mockResolvedValue([person("u3", "Owen Poe", { instanceRole: "owner" }), person("u5", "Ola Toe", { instanceRole: "owner" })])
    const sheet = mountFilterSheet({ status: "open" }, { employees: [employee], byName, personBoard: null })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    fireEvent.click(await screen.findByRole("button", { name: "Person" }))
    expect(screen.queryByRole("checkbox", { name: /^Me$/ })).toBeNull()
    fireEvent.click(await screen.findByRole("checkbox", { name: "Operator (shared)" }))
    expect(sheet.latest().fields?.person).toEqual({ values: [OPERATOR_ASSIGNEE] })
  })

  it("lists nobody by name while the People read is pending, so the owner never shows beside Me", async () => {
    listPeople.mockReturnValue(new Promise(() => {}))
    bar({ status: "open" }, { personBoard: null })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await open("filter-chip-person")
    expect(await rows()).toEqual(["Me", "No person"])
  })

  it("ticking people picks several, and the chip reads the first and a count", async () => {
    const harness = bar({ status: "open" }, { personBoard: "platform" })
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await open("filter-chip-person")
    fireEvent.click(await screen.findByRole("checkbox", { name: /Pat Doe/ }))
    fireEvent.click(screen.getByRole("checkbox", { name: "Me" }))
    expect(harness.latest().fields?.person).toEqual({ values: ["user:u1", OPERATOR_ASSIGNEE] })
    await waitFor(() => expect(screen.getByTestId("filter-chip-person").textContent).toBe("Person: Pat Doe +1"))
  })
})

describe("a member's Person filter", () => {
  beforeEach(() => {
    auth.value = { principal: { kind: "member", user: { id: "u1" }, boards: [] }, authState: { hasAccounts: true } }
  })
  it("Me is the signed-in member, and the operator is offered as a person to read", async () => {
    getMemberPeople.mockResolvedValue({ people: [{ id: "u2", displayName: "Sam Roe", initials: "SR" }] })
    const harness = bar()
    await open("filter-chip-person")
    await waitFor(async () => expect(await rows()).toEqual(["Me", "No person", "Operator", "SRSam Roe"]))
    fireEvent.click(screen.getByRole("checkbox", { name: "Me" }))
    expect(harness.latest().fields?.person).toEqual({ values: ["user:u1"] })
  })
})

describe("the two filters are independent and combine", () => {
  it("choosing Me keeps the agent, and choosing an agent keeps the person", async () => {
    const harness = bar({ status: "open", fields: { agent: { values: ["some-employee"] } } })
    await open("filter-chip-person")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Me" }))
    expect(harness.latest().fields).toEqual({ agent: { values: ["some-employee"] }, person: { values: [OPERATOR_ASSIGNEE] } })
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await open("filter-chip-agent")
    fireEvent.click(await screen.findByRole("checkbox", { name: "No agent" }))
    expect(harness.latest().fields).toEqual({ agent: { values: ["some-employee", UNASSIGNED_FILTER] }, person: { values: [OPERATOR_ASSIGNEE] } })
  })

  it("both chips read their own value at once", () => {
    bar({ status: "open", fields: { person: { values: [OPERATOR_ASSIGNEE] }, agent: { values: ["some-employee"], not: true } } })
    expect(screen.getByTestId("filter-chip-person").textContent).toBe("Person: Me")
    expect(screen.getByTestId("filter-chip-agent").textContent).toBe("Agent is not Some Employee")
  })

  it("each counts as its own active filter and survives the URL round trip", () => {
    for (const filters of [
      { status: "open" as const, fields: { person: { values: [OPERATOR_ASSIGNEE] } } },
      { status: "open" as const, fields: { agent: { values: [UNASSIGNED_FILTER], not: true } } },
      { status: "open" as const, fields: { person: { values: ["user:u1"] }, agent: { values: ["some-employee"] } } },
    ]) {
      expect(activeFilterCount(filters)).toBe(Object.keys(filters.fields).length)
      expect(filtersFromSearchParams(filtersToSearchParams(filters))).toEqual(filters)
    }
  })
})

describe("what the board asks the list for", () => {
  const values = (list: string[] | undefined) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return renderHook(() => usePersonValues(list), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
  }

  it("with one owner, Me also takes the Todos that name that owner's account, whichever others are named", async () => {
    auth.value = { principal: { kind: "operator" }, authState: { hasAccounts: true } }
    listPeople.mockResolvedValue([person("u1", "Pat Doe"), person("u3", "Owen Poe", { instanceRole: "owner" })])
    const { result } = values([OPERATOR_ASSIGNEE, "user:u1"])
    await waitFor(() => expect(result.current).toEqual([OPERATOR_ASSIGNEE, "user:u1", "user:u3"]))
  })

  it("asks for Me as it is until the People read lands, then widens", async () => {
    auth.value = { principal: { kind: "operator" }, authState: { hasAccounts: true } }
    let land!: (people: unknown) => void
    listPeople.mockReturnValue(new Promise((resolve) => { land = resolve }))
    const { result } = values([OPERATOR_ASSIGNEE])
    expect(result.current).toEqual([OPERATOR_ASSIGNEE])
    land([person("u3", "Owen Poe", { instanceRole: "owner" })])
    await waitFor(() => expect(result.current).toEqual([OPERATOR_ASSIGNEE, "user:u3"]))
  })

  it("does not name the account twice when it is already chosen", async () => {
    auth.value = { principal: { kind: "operator" }, authState: { hasAccounts: true } }
    listPeople.mockResolvedValue([person("u3", "Owen Poe", { instanceRole: "owner" })])
    const { result } = values([OPERATOR_ASSIGNEE, "user:u3"])
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toEqual([OPERATOR_ASSIGNEE, "user:u3"])
  })

  it("with several owners the shared desk is only the desk, and a named person is only that person", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "u3", displayName: "Owen Poe" } }, authState: { hasAccounts: true } }
    listPeople.mockResolvedValue([person("u3", "Owen Poe", { instanceRole: "owner" }), person("u5", "Ola Toe", { instanceRole: "owner" })])
    const desk = values([OPERATOR_ASSIGNEE])
    await waitFor(() => expect(listPeople).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(desk.result.current).toEqual([OPERATOR_ASSIGNEE])
    expect(values(["user:u3"]).result.current).toEqual(["user:u3"])
  })

  it("leaves every value alone with no accounts, and for a member, and asks for no people", () => {
    expect(values([OPERATOR_ASSIGNEE]).result.current).toEqual([OPERATOR_ASSIGNEE])
    auth.value = { principal: { kind: "member", user: { id: "u1" }, boards: [] }, authState: { hasAccounts: true } }
    expect(values([OPERATOR_ASSIGNEE]).result.current).toEqual([OPERATOR_ASSIGNEE])
    expect(values(undefined).result.current).toBeUndefined()
    expect(listPeople).not.toHaveBeenCalled()
  })
})

describe("the operator's account beside Me", () => {
  it("is added once, and never beyond the most values the list takes", () => {
    expect(withAccount(["@operator"], "user:u1")).toEqual(["@operator", "user:u1"])
    expect(withAccount(["@operator", "user:u1"], "user:u1")).toEqual(["@operator", "user:u1"])
    expect(withAccount(["@operator"], null)).toEqual(["@operator"])
    const fifty = ["@operator", ...Array.from({ length: 49 }, (_, i) => `user:p${i}`)]
    const sent = withAccount(fifty, "user:u1")
    expect(sent).toHaveLength(50)
    expect(sent[0]).toBe("@operator")
    expect(sent.at(-1)).toBe("user:u1")
    expect(sent).not.toContain("user:p48")
  })
})
