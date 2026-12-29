import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemberNewTodoDialog } from "../member-new-todo-dialog"

const createWorkItem = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, createWorkItem: (...args: unknown[]) => createWorkItem(...args) } }
})

beforeEach(() => {
  vi.clearAllMocks()
  createWorkItem.mockResolvedValue({ workItem: { id: "OPS-3", version: 1 } })
})

describe("a board member's new Todo", () => {
  it("hands back the id of the Todo it made, before it closes", async () => {
    const onTodoMade = vi.fn()
    const onCreated = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemberNewTodoDialog department="ops" onClose={vi.fn()} onCreated={onCreated} onTodoMade={onTodoMade} />
      </QueryClientProvider>,
    )
    await userEvent.type(await screen.findByLabelText("Title"), "Book the room")
    await userEvent.click(screen.getByTestId("member-new-todo-create"))
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(onTodoMade).toHaveBeenCalledWith("OPS-3")
    expect(onTodoMade.mock.invocationCallOrder[0]).toBeLessThan(onCreated.mock.invocationCallOrder[0]!)
  })

  // jsdom lays nothing out, so this pins the rule that does: without it an 80-character project name in the Project
  // field widens the form past a phone's screen and takes Cancel and Create with it.
  it("may be narrower than the longest thing in it", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemberNewTodoDialog department="ops" onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    )
    expect(screen.getByTestId("member-new-todo").classList).toContain("min-w-0")
  })
})
