import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DecisionCard } from "../decision-card"
import { answered, decision, jsonResponse, renderWithClient } from "./fixtures"

const authFetch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), authFetch }))
vi.mock("@/components/ui/employee-avatar", () => ({ EmployeeAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`} /> }))

beforeEach(() => authFetch.mockReset())

function posted(): { path: string; body: unknown } {
  const [path, init] = authFetch.mock.calls.at(-1) as [string, RequestInit]
  return { path, body: JSON.parse(init.body as string) }
}

describe("the Other answer field", () => {
  it("has a hairline edge, so it reads as a field on the thread frame's surface in dark mode too", () => {
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    expect(screen.getByLabelText("Other answer").className).toContain("border-[var(--separator)]")
  })
})

describe("DecisionCard states", () => {
  it("open and answerable: numbered rows are buttons, the recommended one is named, Other and the reminder show", () => {
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    expect(screen.getByText("Waiting for you")).toBeTruthy()
    expect(screen.getByText("Scout")).toBeTruthy()
    expect(screen.getByRole("heading", { name: "How should the export roll out?" })).toBeTruthy()
    expect(screen.getByText("The fix passes on staging.")).toBeTruthy()
    const rows = screen.getAllByRole("button", { name: /^Choose option/ })
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Choose option 1: Every tenant tonight",
      "Choose option 2: Affected tenants first, recommended",
      "Choose option 3: Wait for the regression test",
    ])
    expect(within(rows[1]).getByText("Recommended")).toBeTruthy()
    expect(within(rows[1]).getByText("Widen after one clean night.")).toBeTruthy()
    expect(screen.getByLabelText("Other answer")).toBeTruthy()
    expect(screen.getByText("The first answer counts.")).toBeTruthy()
  })

  it("omits Other when the asker did not allow it", () => {
    renderWithClient(<DecisionCard decision={decision({ allowOther: false })} surface="chat" />)
    expect(screen.queryByLabelText("Other answer")).toBeNull()
    expect(screen.queryByTestId("decision-send")).toBeNull()
  })

  it("open, reader may not answer: no controls at all, the server's reason as text, and the chip says whose move it is", () => {
    renderWithClient(
      <DecisionCard decision={decision({ viewer: { canAnswer: false, reason: "Only the operator and owners of this board can answer" } })} surface="todo" />,
    )
    expect(screen.queryAllByRole("button")).toHaveLength(0)
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(screen.queryByTestId("decision-send")).toBeNull()
    expect(screen.getByTestId("decision-reason").textContent).toBe("Only the operator and owners of this board can answer")
    expect(screen.getByText("Waiting on the operator")).toBeTruthy()
    // The offer is still readable: numbered, with the recommendation and the detail.
    expect(screen.getByTestId("decision-option-2").textContent).toContain("Affected tenants first")
    expect(screen.getByTestId("decision-option-2").textContent).toContain("Recommended")
  })

  it("answered with an option: the line says what, who and when, the chosen row is marked, controls are gone", () => {
    renderWithClient(<DecisionCard decision={answered()} surface="chat" />)
    expect(screen.getByTestId("decision-result").textContent).toMatch(/^Answered: 2 · Affected tenants first, by you, at \d{1,2}:\d{2}/)
    expect(screen.getByTestId("decision-option-2").getAttribute("data-chosen")).toBe("true")
    expect(within(screen.getByTestId("decision-option-2")).getByText("Chosen")).toBeTruthy()
    expect(screen.getByTestId("decision-option-1").getAttribute("data-chosen")).toBeNull()
    expect(screen.queryAllByRole("button")).toHaveLength(0)
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(screen.getByText("Answered")).toBeTruthy()
  })

  it("answered with free text, from voice, by a named member", () => {
    const text = answered({ answer: { option: null, label: null, text: "Do it Friday", by: { name: "Priya" }, surface: "voice", at: "2026-12-14T12:08:00.000Z" } })
    renderWithClient(<DecisionCard decision={text} surface="todo" />)
    const line = screen.getByTestId("decision-result").textContent ?? ""
    expect(line).toContain("Answered: “Do it Friday”")
    expect(line).toContain("by Priya")
    expect(line).toContain("from voice")
    expect(document.querySelector("[data-chosen]")).toBeNull()
  })

  it.each([
    ["asker", "Withdrawn by the agent"],
    ["todo-closed", "Closed with the Todo"],
    ["todo-moved", "The Todo moved on"],
  ] as const)("withdrawn (%s) says so in words and has no controls", (reason, copy) => {
    renderWithClient(<DecisionCard decision={decision({ state: "withdrawn", withdrawn: { reason, at: "2026-12-14T12:09:00.000Z" } })} surface="chat" />)
    expect(screen.getByTestId("decision-result").textContent).toContain(copy)
    expect(screen.getByText("Withdrawn")).toBeTruthy()
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })
})

describe("answering", () => {
  it("a row sends its number and the surface, then shows the server's answered decision", async () => {
    authFetch.mockResolvedValue(jsonResponse({ decision: answered() }))
    renderWithClient(<DecisionCard decision={decision()} surface="needs-you" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 2/ }))
    await waitFor(() => expect(screen.getByTestId("decision-result")).toBeTruthy())
    expect(posted()).toEqual({ path: "/api/decisions/dec_0123456789ab/answer", body: { option: 2, surface: "needs-you" } })
    expect(screen.queryAllByRole("button")).toHaveLength(0)
    expect(screen.queryByTestId("decision-notice")).toBeNull()
  })

  it("a 409 re-renders from the server's decision and says the choice was not sent", async () => {
    authFetch.mockResolvedValue(
      jsonResponse({ error: "Already answered: 2 · Affected tenants first", code: "decision_resolved", decision: answered() }, 409),
    )
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 1/ }))
    await waitFor(() => expect(screen.getByTestId("decision-notice")).toBeTruthy())
    expect(screen.getByTestId("decision-notice").textContent).toContain("Your choice, 1 · Every tenant tonight, was not sent.")
    expect(screen.getByTestId("decision-notice").textContent).toContain("Already answered")
    // What the card now shows is the other answer, with its controls gone.
    expect(screen.getByTestId("decision-result").textContent).toContain("Answered: 2 · Affected tenants first")
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })

  it("a 409 against a withdrawal says the decision was withdrawn", async () => {
    const withdrawn = decision({ state: "withdrawn", withdrawn: { reason: "asker", at: "2026-12-14T12:09:00.000Z" } })
    authFetch.mockResolvedValue(jsonResponse({ error: "This decision was withdrawn by the agent", code: "decision_resolved", decision: withdrawn }, 409))
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 3/ }))
    await waitFor(() => expect(screen.getByTestId("decision-notice")).toBeTruthy())
    expect(screen.getByTestId("decision-notice").textContent).toContain("Already withdrawn")
    expect(screen.getByTestId("decision-result").textContent).toContain("Withdrawn by the agent")
  })

  it("a refused free-text answer says the answer, not the choice, was not sent", async () => {
    authFetch.mockResolvedValue(jsonResponse({ error: "x", code: "decision_resolved", decision: answered() }, 409))
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    fireEvent.change(screen.getByLabelText("Other answer"), { target: { value: "Neither" } })
    fireEvent.click(screen.getByTestId("decision-send"))
    await waitFor(() => expect(screen.getByTestId("decision-notice")).toBeTruthy())
    expect(screen.getByTestId("decision-notice").textContent).toContain("Your answer, “Neither”, was not sent.")
  })

  it("a 410 says the asker is gone and leaves the card open", async () => {
    authFetch.mockResolvedValue(jsonResponse({ error: "gone", code: "decision_asker_gone" }, 410))
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 1/ }))
    await waitFor(() => expect(screen.getByTestId("decision-notice")).toBeTruthy())
    expect(screen.getByTestId("decision-notice").textContent).toContain("The session that asked this is gone")
    expect(screen.getAllByRole("button", { name: /^Choose option/ })).toHaveLength(3)
    expect(screen.getByText("Waiting for you")).toBeTruthy()
  })

  it("another refusal shows the server's words and keeps the card answerable", async () => {
    authFetch.mockResolvedValue(jsonResponse({ error: "Only the operator and owners of this board can answer", code: "role" }, 403))
    renderWithClient(<DecisionCard decision={decision()} surface="todo" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 1/ }))
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())
    expect(screen.getByRole("alert").textContent).toContain("Only the operator and owners of this board can answer")
    expect(screen.getAllByRole("button", { name: /^Choose option/ })).toHaveLength(3)
  })

  it("a second click while the first is in flight sends nothing more", async () => {
    let finish: (value: Response) => void = () => {}
    authFetch.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve }))
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    const row = screen.getByRole("button", { name: /Choose option 1/ })
    fireEvent.click(row)
    fireEvent.click(row)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 3/ }))
    expect(authFetch).toHaveBeenCalledTimes(1)
    finish(jsonResponse({ decision: answered() }))
    await waitFor(() => expect(screen.getByTestId("decision-result")).toBeTruthy())
  })
})

describe("Other", () => {
  it("keeps Send disabled until there is text, and text of only spaces is not text", () => {
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    const send = screen.getByTestId("decision-send") as HTMLButtonElement
    const box = screen.getByLabelText("Other answer")
    expect(send.disabled).toBe(true)
    fireEvent.change(box, { target: { value: "   " } })
    expect(send.disabled).toBe(true)
    fireEvent.change(box, { target: { value: "Friday" } })
    expect(send.disabled).toBe(false)
    fireEvent.change(box, { target: { value: "" } })
    expect(send.disabled).toBe(true)
  })

  it("sends the trimmed text, and Enter in the box sends it too", async () => {
    authFetch.mockResolvedValue(jsonResponse({ decision: answered({ answer: { option: null, label: null, text: "Friday", by: "operator", surface: "chat", at: "2026-12-14T12:08:00.000Z" } }) }))
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    const box = screen.getByLabelText("Other answer")
    fireEvent.change(box, { target: { value: "  Friday  " } })
    fireEvent.submit(box.closest("form")!)
    await waitFor(() => expect(screen.getByTestId("decision-result").textContent).toContain("Answered: “Friday”"))
    expect(posted().body).toEqual({ text: "Friday", surface: "chat" })
  })

  it("never sends an empty answer, even by submitting the form", () => {
    renderWithClient(<DecisionCard decision={decision()} surface="chat" />)
    fireEvent.submit(screen.getByLabelText("Other answer").closest("form")!)
    expect(authFetch).not.toHaveBeenCalled()
  })
})

describe("the Todo header", () => {
  const todo = { kind: "todo" as const, workItemId: "TSK-12", commentId: "wic_1" }
  const hintFor = (d: ReturnType<typeof decision>) => {
    const view = renderWithClient(<DecisionCard decision={d} surface="todo" />)
    const text = view.container.querySelector("header")!.textContent ?? ""
    view.unmount()
    return text
  }

  it("says what the decision does to the Todo, and nothing that contradicts the result line", () => {
    const withdrawn = (reason: "asker" | "todo-moved" | "todo-closed") => decision({ target: todo, state: "withdrawn", withdrawn: { reason, at: "2026-12-14T12:09:00.000Z" } })
    expect(hintFor(decision({ target: todo }))).toContain("Blocks TSK-12 until answered")
    expect(hintFor(answered({ target: todo }))).toContain("TSK-12 is back in progress")
    expect(hintFor(withdrawn("asker"))).toContain("TSK-12 is back in progress")
    expect(hintFor(withdrawn("todo-moved"))).not.toContain("back in progress")
    expect(hintFor(withdrawn("todo-closed"))).not.toContain("back in progress")
  })
})

describe("a newer decision from the surface", () => {
  it("keeps the refusal notice when the refetch it triggered hands back an equal copy of the server's decision", async () => {
    authFetch.mockResolvedValue(jsonResponse({ error: "x", code: "decision_resolved", decision: answered() }, 409))
    const view = renderWithClient(<DecisionCard decision={decision()} surface="todo" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 1/ }))
    await waitFor(() => expect(screen.getByTestId("decision-notice")).toBeTruthy())
    view.rerenderWith(<DecisionCard decision={JSON.parse(JSON.stringify(answered()))} surface="todo" />)
    expect(screen.getByTestId("decision-notice").textContent).toContain("Your choice, 1 · Every tenant tonight, was not sent.")
    expect(screen.getByTestId("decision-result").textContent).toContain("Answered: 2 · Affected tenants first")
  })

  it("replaces what the card holds from an earlier request", async () => {
    authFetch.mockResolvedValue(jsonResponse({ error: "x", code: "decision_resolved", decision: answered() }, 409))
    const open = decision()
    const view = renderWithClient(<DecisionCard decision={open} surface="chat" />)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 1/ }))
    await waitFor(() => expect(screen.getByTestId("decision-notice")).toBeTruthy())
    // A live patch arrives: the card draws it, and the old refusal is not left standing on it.
    view.rerenderWith(<DecisionCard decision={answered({ answer: { option: 3, label: "Wait for the regression test", text: null, by: "operator", surface: "voice", at: "2026-12-14T12:10:00.000Z" } })} surface="chat" />)
    expect(screen.queryByTestId("decision-notice")).toBeNull()
    expect(screen.getByTestId("decision-result").textContent).toContain("Answered: 3 · Wait for the regression test")
  })
})
