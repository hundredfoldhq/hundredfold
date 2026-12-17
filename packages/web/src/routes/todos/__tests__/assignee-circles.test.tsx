import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render as plainRender, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire } from "@/lib/api"
import { fireEvent } from "@testing-library/react"
import { AssigneeCircles } from "../assignee-circles"
import { BoardCard } from "../board/card"
import { AssignTriggersContext } from "../board/assign-triggers"
import { TodoListRow } from "../list/list-row"

/* The two circles on a card and a list row: the person left, the agent right, a dashed
 * outline for an empty slot, on every Todo, with no accounts on the instance too. */

/** Every surface is drawn inside a query client, as the app does: a member circle reads the people directory. */
const render = (ui: React.ReactElement) => plainRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)

const auth = vi.hoisted(() => ({ value: null as unknown }))
const directory = vi.hoisted(() => ({ listPeople: vi.fn(), getMemberPeople: vi.fn() }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/accounts-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/accounts-api")>()), accountsApi: directory }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {}, operatorEmoji: "" } }) }))

function compact(over: Partial<WorkItemCompactWire> = {}): WorkItemCompactWire {
  return {
    id: "TSK-1", version: 1, title: "A Todo", status: "backlog", assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", updatedAt: "2026-07-20T08:00:00.000Z", ...over,
  } as WorkItemCompactWire
}
const byName = new Map([["mason", { name: "mason", displayName: "Mason" }]]) as never

const surfaces: Array<[string, (item: WorkItemCompactWire) => void]> = [
  ["board card", (item) => void render(<BoardCard item={item} byName={byName} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} />)],
  ["list row", (item) => void render(<TodoListRow item={item} priority={2} byName={byName} now={Date.now()} onOpen={() => {}} />)],
]

const WITH_ACCOUNTS = { principal: null, authState: { accountsEnabled: true, hasAccounts: true } }

beforeEach(() => {
  vi.clearAllMocks()
  auth.value = WITH_ACCOUNTS
  directory.listPeople.mockResolvedValue([{ id: "ada1", displayName: "Ada Lovelace", initials: "AL" }])
})

describe.each(surfaces)("on the %s", (_name, draw) => {
  it("draws two dashed circles for a Todo with neither a person nor an agent, and asks the people directory nothing", () => {
    draw(compact())
    const pair = screen.getByTestId("assignee-circles")
    expect([...pair.children].map((child) => child.getAttribute("data-testid"))).toEqual(["person-circle-empty", "agent-circle-empty"])
    expect(screen.getByTitle("No person")).toBeTruthy()
    expect(screen.getByTitle("No agent")).toBeTruthy()
    expect(directory.listPeople).not.toHaveBeenCalled()
  })

  it("puts the person on the left and the agent on the right", async () => {
    draw(compact({ assignee: "mason", humanAssignee: "@operator" }))
    const pair = screen.getByTestId("assignee-circles")
    expect([...pair.children].map((child) => child.getAttribute("data-testid"))).toEqual(["person-circle", "agent-circle"])
    expect(within(pair).getByTitle("Mason")).toBeTruthy()
    // With accounts, the operator reads as "Operator" until the People list says whether an owner account is who they are.
    expect(await within(pair).findByTitle("You (operator)")).toBeTruthy()
  })

  it("reads a Todo assigned to the operator as the operator in the person circle and an empty agent circle", () => {
    draw(compact({ assignee: "@operator", humanAssignee: "@operator" }))
    expect(screen.getByTestId("person-circle")).toBeTruthy()
    expect(screen.getByTestId("agent-circle-empty")).toBeTruthy()
    expect(screen.queryByTestId("agent-circle")).toBeNull()
  })

  it("draws a board member as a human avatar, named once the directory answers", async () => {
    draw(compact({ humanAssignee: "user:ada1" }))
    await waitFor(() => expect(screen.getByTestId("human-avatar").getAttribute("aria-label")).toBe("Ada Lovelace"))
    expect(screen.getByTestId("agent-circle-empty")).toBeTruthy()
  })

  it("draws a person no longer on the member's boards as a former member", () => {
    auth.value = { principal: { kind: "member", user: { id: "me", email: "m@example.test", displayName: "Mia" }, boards: [] }, authState: { accountsEnabled: true, hasAccounts: true } }
    draw(compact({ humanAssignee: "member" }))
    expect(screen.getByTestId("human-avatar").getAttribute("aria-label")).toBe("Former member")
    expect(directory.getMemberPeople).not.toHaveBeenCalled()
  })
})

describe.each(surfaces)("on the %s when the Todo waits on the operator behind someone else's name", (_name, draw) => {
  it("shows the operator in the agent circle, since the person circle names someone else", () => {
    draw(compact({ assignee: "@operator", humanAssignee: "user:ada1" }))
    const pair = screen.getByTestId("assignee-circles")
    expect([...pair.children].map((child) => child.getAttribute("data-testid"))).toEqual(["person-circle", "agent-circle-operator"])
    expect(within(pair).getByTitle("Needs the operator")).toBeTruthy()
  })

  it("leaves the agent circle empty when the operator is the person: the person circle already says so", () => {
    draw(compact({ assignee: "@operator", humanAssignee: "@operator" }))
    expect(screen.getByTestId("agent-circle-empty")).toBeTruthy()
    expect(screen.queryByTestId("agent-circle-operator")).toBeNull()
  })
})

describe.each(surfaces)("on the %s of an instance with no accounts", (_name, draw) => {
  beforeEach(() => { auth.value = { principal: null, authState: { accountsEnabled: true, hasAccounts: false } } })

  it("draws the pair all the same: the person on the left, the agent on the right", () => {
    draw(compact({ assignee: "mason", humanAssignee: "@operator" }))
    const pair = screen.getByTestId("assignee-circles")
    expect([...pair.children].map((child) => child.getAttribute("data-testid"))).toEqual(["person-circle", "agent-circle"])
    expect(within(pair).getByTitle("Mason")).toBeTruthy()
    expect(within(pair).getByTitle("You (operator)")).toBeTruthy()
  })

  it("draws two dashed circles for an unassigned Todo, and asks the people directory nothing", () => {
    draw(compact())
    const pair = screen.getByTestId("assignee-circles")
    expect([...pair.children].map((child) => child.getAttribute("data-testid"))).toEqual(["person-circle-empty", "agent-circle-empty"])
    expect(directory.listPeople).not.toHaveBeenCalled()
    expect(directory.getMemberPeople).not.toHaveBeenCalled()
  })

  it("draws a Todo assigned to the operator as the operator in the person circle and an empty agent circle", () => {
    draw(compact({ assignee: "@operator", humanAssignee: "@operator" }))
    expect(screen.getByTestId("person-circle")).toBeTruthy()
    expect(screen.getByTestId("agent-circle-empty")).toBeTruthy()
  })

  it("draws the same pair with no auth state at all", () => {
    auth.value = null
    draw(compact({ assignee: "mason" }))
    expect(screen.getByTestId("assignee-circles")).toBeTruthy()
    expect(screen.getByTestId("person-circle-empty")).toBeTruthy()
  })
})

/** A circle: the full-radius round the employee avatar and the dashed empty slot are drawn with. */
const isCircle = (el: Element | null) => !!el && ((el as HTMLElement).style.borderRadius === "50%" || /(^|\s)rounded-full(\s|$)/.test(el.getAttribute("class") ?? ""))
/** The visible badge of a slot: the avatar or dashed outline itself, not the wrapper around it. */
const slotBadge = (slot: Element) => slot.matches('[data-testid$="-circle-empty"]')
  ? slot
  // The slot is a button where the circle opens a picker: look through it to the dashed outline or the avatar itself, never stop at the button.
  : (slot.querySelector<HTMLElement>('[data-testid$="-circle-empty"], [data-testid="human-avatar"], [data-testid="human-avatar-pending"]') ?? slot.firstElementChild?.firstElementChild ?? slot.firstElementChild)

describe.each(surfaces)("on the %s, both slots are circles", (_name, draw) => {
  const states: Array<[string, Partial<WorkItemCompactWire>]> = [
    ["empty", {}],
    ["an employee only", { assignee: "mason" }],
    ["a person only (initials)", { humanAssignee: "user:ada1" }],
    ["a former member (initials)", { humanAssignee: "member" }],
    ["the operator (emoji) only", { humanAssignee: "@operator" }],
    ["a person and an employee", { assignee: "mason", humanAssignee: "user:ada1" }],
    ["an employee and the operator", { assignee: "mason", humanAssignee: "@operator" }],
    ["the operator waiting behind someone else", { assignee: "@operator", humanAssignee: "user:ada1" }],
  ]
  it.each(states)("%s", async (_state, over) => {
    draw(compact(over))
    const pair = screen.getByTestId("assignee-circles")
    expect(pair.children).toHaveLength(2)
    if (over.humanAssignee === "user:ada1") await waitFor(() => expect(within(pair).getByTestId("human-avatar").getAttribute("aria-label")).toBe("Ada Lovelace"))
    for (const slot of pair.children) {
      const badge = slotBadge(slot)
      expect(isCircle(badge), badge?.outerHTML).toBe(true)
    }
  })

  // jsdom has no layout, so this pins the cause of the pair sitting a few pixels off one line: a badge inside a plain inline wrapper
  // gets a line box (the font's strut) under it. A filled badge needs a flex wrapper; the dashed circle must itself be a block.
  it.each(states)("%s: no badge sits in an inline line box, so both circles share one line", async (_state, over) => {
    draw(compact(over))
    const pair = screen.getByTestId("assignee-circles")
    if (over.humanAssignee === "user:ada1") await waitFor(() => expect(within(pair).getByTestId("human-avatar").getAttribute("aria-label")).toBe("Ada Lovelace"))
    for (const slot of pair.children) {
      const badge = slotBadge(slot) as HTMLElement
      const hasClass = (el: Element | null, name: string) => !!el && (el.getAttribute("class") ?? "").split(/\s+/).includes(name)
      // The dashed circle is its own box and must be `block` (an inline-block one grows a line box under it, whatever holds it); a filled avatar is held by a `flex` wrapper.
      const empty = badge.matches('[data-testid$="-circle-empty"]')
      expect(empty ? hasClass(badge, "block") : hasClass(badge.parentElement, "flex"), badge.parentElement?.outerHTML).toBe(true)
    }
  })

  it("draws a person's initials in a circle, never a rounded square, while the directory is still answering too", () => {
    draw(compact({ humanAssignee: "user:ada1" }))
    const badge = within(screen.getByTestId("assignee-circles")).getByTestId("person-circle").firstElementChild as HTMLElement
    expect(badge.style.borderRadius).toBe("50%")
  })
})

describe("a press on an assignee circle that opens a picker", () => {
  it.each(["person", "employee"] as const)("is the %s circle's own: it does not reach the card's press, which would lift the card", (slot) => {
    const lift = vi.fn()
    render(<div onPointerDown={lift} data-testid="card"><AssigneeCircles assignee="mason" humanAssignee="@operator" byName={byName} assignId="TSK-1" /></div>)
    fireEvent.pointerDown(screen.getByTestId(`assign-trigger-TSK-1-${slot}`))
    expect(lift).not.toHaveBeenCalled()
    // Beside it, the card's own press is heard.
    fireEvent.pointerDown(screen.getByTestId("card"))
    expect(lift).toHaveBeenCalledTimes(1)
  })
})

describe("on a list row that gives its circles triggers", () => {
  const row = (item: WorkItemCompactWire) =>
    render(<AssignTriggersContext.Provider value><TodoListRow item={item} priority={2} byName={byName} now={Date.now()} onOpen={() => {}} /></AssignTriggersContext.Provider>)

  it("shows a personal board's person as its owner, no trigger, where the employee circle is still one", () => {
    row(compact({ personalBoard: true, humanAssignee: "@operator" }))
    expect(screen.queryByTestId("assign-trigger-TSK-1-person")).toBeNull()
    expect(screen.getByTestId("assign-trigger-TSK-1-employee")).toBeTruthy()
    const owner = screen.getByRole("img", { name: /, board owner$/ })
    expect(owner.closest("button")).toBeNull()
    expect(within(owner).getByTestId("person-circle")).toBeTruthy()
  })

  it("names the owner as the viewer reads them: \"Operator\" to a board member", () => {
    auth.value = { principal: { kind: "member", user: { id: "me", email: "m@example.test", displayName: "Mia" }, boards: [] }, authState: { accountsEnabled: true, hasAccounts: true } }
    row(compact({ personalBoard: true, humanAssignee: "@operator" }))
    expect(screen.getByRole("img", { name: "Operator, board owner" })).toBeTruthy()
  })

  it("draws the empty person circle, with no owner name, where a personal-board Todo has no person", () => {
    row(compact({ personalBoard: true, humanAssignee: null }))
    expect(screen.queryByRole("img", { name: /board owner/ })).toBeNull()
    expect(screen.getByTestId("person-circle-empty")).toBeTruthy()
    expect(screen.queryByTestId("assign-trigger-TSK-1-person")).toBeNull()
    expect(screen.getByTestId("assign-trigger-TSK-1-employee")).toBeTruthy()
  })

  it("keeps both circles as triggers on an ordinary board", () => {
    row(compact({ humanAssignee: "@operator" }))
    expect(screen.getByTestId("assign-trigger-TSK-1-person")).toBeTruthy()
    expect(screen.getByTestId("assign-trigger-TSK-1-employee")).toBeTruthy()
    expect(screen.queryByRole("img", { name: /, board owner$/ })).toBeNull()
  })
})
