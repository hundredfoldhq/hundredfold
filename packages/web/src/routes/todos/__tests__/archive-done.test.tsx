import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ARCHIVE_DONE_LABEL, archiveDoneQuestion, archiveDoneToast } from "../archive-done/archive-done-copy"
import { ArchiveDoneButton } from "../archive-done/archive-done-button"
import { TodoListGroupHeader } from "../list/list-group"
import type { TodoListGroup } from "../list/group-items"

const archiveDoneSessions = vi.fn()
const raiseNotice = vi.fn()
vi.mock("@/lib/archive-done-api", () => ({ archiveDoneSessions: (...args: unknown[]) => archiveDoneSessions(...args) }))
vi.mock("@/lib/notices", () => ({ raiseNotice: (...args: unknown[]) => raiseNotice(...args) }))

function renderButton(scope: { department?: string } = { department: "platform" }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const invalidate = vi.spyOn(client, "invalidateQueries")
  render(<QueryClientProvider client={client}><ArchiveDoneButton scope={scope} /></QueryClientProvider>)
  return { invalidate }
}

const message = () => screen.getByTestId("archive-done-message").textContent
const confirm = () => screen.getByTestId("archive-done-confirm") as HTMLButtonElement

beforeEach(() => {
  vi.clearAllMocks()
})

describe("the Archive all button", () => {
  it("is labelled for what it does", () => {
    renderButton()
    const button = screen.getByTestId("archive-done-button")
    expect(button.getAttribute("title")).toBe(ARCHIVE_DONE_LABEL)
    expect(button.getAttribute("aria-label")).toBe("Archive the sessions of all done Todos")
    expect(button.textContent).toContain("Archive all")
  })

  it("asks the gateway for a dry run of the board first, and states what the real call will do", async () => {
    archiveDoneSessions.mockResolvedValueOnce({ todos: 3, sessions: 12, deferred: 0 })
    renderButton({ department: "platform" })
    fireEvent.click(screen.getByTestId("archive-done-button"))
    expect(await screen.findByTestId("archive-done-dialog")).toBeTruthy()
    await waitFor(() => expect(message()).toBe("Archive 12 sessions from 3 done Todos? They stay searchable and can be unarchived."))
    expect(archiveDoneSessions).toHaveBeenCalledTimes(1)
    expect(archiveDoneSessions).toHaveBeenCalledWith({ department: "platform", dryRun: true })
    expect(screen.getByTestId("archive-done-scope").textContent).toBe("Covers every done Todo of this board, whatever filters are on. Open and cancelled Todos keep their sessions.")
    expect(confirm().disabled).toBe(false)
  })

  it("says how many running sessions wait for their turn to finish", async () => {
    archiveDoneSessions.mockResolvedValueOnce({ todos: 1, sessions: 1, deferred: 2 })
    renderButton()
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(message()).toBe(
      "Archive 1 session from 1 done Todo? They stay searchable and can be unarchived. 2 running sessions will be archived when they finish.",
    ))
  })

  it("archives on Confirm, tells the person what happened, and refreshes the chat list", async () => {
    archiveDoneSessions.mockResolvedValueOnce({ todos: 3, sessions: 12, deferred: 1 })
    archiveDoneSessions.mockResolvedValueOnce({ todos: 3, sessions: 11, deferred: 2 })
    const { invalidate } = renderButton({ department: "platform" })
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(confirm().disabled).toBe(false))
    fireEvent.click(confirm())
    await waitFor(() => expect(raiseNotice).toHaveBeenCalledTimes(1))
    expect(archiveDoneSessions).toHaveBeenLastCalledWith({ department: "platform" })
    // The toast reports what the real call did, which can differ from the question's dry run.
    expect(raiseNotice).toHaveBeenCalledWith({ title: "Archived 11 sessions from 3 done Todos. 2 running sessions will be archived when they finish." })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["sessions"] })
    await waitFor(() => expect(screen.queryByTestId("archive-done-dialog")).toBeNull())
  })

  it("covers every board when none is named, sending no department", async () => {
    archiveDoneSessions.mockResolvedValue({ todos: 2, sessions: 4, deferred: 0 })
    renderButton({})
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(confirm().disabled).toBe(false))
    expect(archiveDoneSessions).toHaveBeenCalledWith({ dryRun: true })
    fireEvent.click(confirm())
    await waitFor(() => expect(archiveDoneSessions).toHaveBeenLastCalledWith({}))
  })

  it("does nothing on Cancel beyond the dry run", async () => {
    archiveDoneSessions.mockResolvedValue({ todos: 1, sessions: 2, deferred: 0 })
    renderButton()
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(confirm().disabled).toBe(false))
    fireEvent.click(screen.getByTestId("archive-done-cancel"))
    await waitFor(() => expect(screen.queryByTestId("archive-done-dialog")).toBeNull())
    expect(archiveDoneSessions).toHaveBeenCalledTimes(1)
    expect(raiseNotice).not.toHaveBeenCalled()
  })

  it("has nothing to confirm when there is nothing to archive", async () => {
    archiveDoneSessions.mockResolvedValue({ todos: 4, sessions: 0, deferred: 0 })
    renderButton()
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(message()).toBe("Nothing to archive right now in 4 done Todos."))
    expect(confirm().disabled).toBe(true)
  })

  it("can confirm when the only work is a running session that will be archived later", async () => {
    archiveDoneSessions.mockResolvedValue({ todos: 1, sessions: 0, deferred: 1 })
    renderButton()
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(message()).toContain("1 running session will be archived when it finishes."))
    expect(confirm().disabled).toBe(false)
  })

  it("shows why the count failed and offers no confirm", async () => {
    archiveDoneSessions.mockRejectedValue(new Error("archiving the sessions of done Todos is operator-only"))
    renderButton()
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(message()).toBe("archiving the sessions of done Todos is operator-only"))
    expect(confirm().disabled).toBe(true)
  })

  it("stays open with the reason when the real call fails", async () => {
    archiveDoneSessions.mockResolvedValueOnce({ todos: 1, sessions: 2, deferred: 0 })
    archiveDoneSessions.mockRejectedValueOnce(new Error("gateway restarting"))
    renderButton()
    fireEvent.click(screen.getByTestId("archive-done-button"))
    await waitFor(() => expect(confirm().disabled).toBe(false))
    fireEvent.click(confirm())
    await waitFor(() => expect(message()).toBe("gateway restarting"))
    expect(raiseNotice).not.toHaveBeenCalled()
  })
})

describe("the wording", () => {
  it("counts in the singular and the plural", () => {
    expect(archiveDoneQuestion({ todos: 1, sessions: 1, deferred: 0 })).toBe("Archive 1 session from 1 done Todo? They stay searchable and can be unarchived.")
    expect(archiveDoneToast({ todos: 2, sessions: 0, deferred: 1 })).toBe("Archived 0 sessions from 2 done Todos. 1 running session will be archived when it finishes.")
  })
})

describe("where the button sits in the list view", () => {
  const group = (key: TodoListGroup["key"]): TodoListGroup => ({ key, label: key, statuses: key === "closed" ? ["done", "cancelled"] : ["backlog"], items: [], count: 0 })
  const render_ = (key: TodoListGroup["key"], archiveDone?: { department?: string }) => {
    const client = new QueryClient()
    render(<QueryClientProvider client={client}><TodoListGroupHeader group={group(key)} open onToggle={() => {}} archiveDone={archiveDone} /></QueryClientProvider>)
  }

  it("is on the Closed group, which holds the done Todos, when the person may use it", () => {
    render_("closed", { department: "platform" })
    expect(screen.getByTestId("archive-done-button")).toBeTruthy()
  })

  it("is not on an open group, and not at all where the person may not use it", () => {
    render_("backlog", { department: "platform" })
    expect(screen.queryByTestId("archive-done-button")).toBeNull()
  })

  it("is absent from Closed when no scope is given", () => {
    render_("closed")
    expect(screen.queryByTestId("archive-done-button")).toBeNull()
  })
})
