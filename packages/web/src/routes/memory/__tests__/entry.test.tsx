import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { MemoryCan, MemoryDetailWire, MemoryEntryWire, MemoryLineWire, MemoryListWire, MemoryStoreWire } from "@/lib/memory-api"

const api = vi.hoisted(() => ({
  list: vi.fn(), stores: vi.fn(), add: vi.fn(), status: vi.fn(), entry: vi.fn(), activity: vi.fn(), edit: vi.fn(), archive: vi.fn(),
  restore: vi.fn(), pin: vi.fn(), move: vi.fn(), remove: vi.fn(),
}))
vi.mock("@/lib/memory-api", async (original) => ({ ...(await original<object>()), memoryApi: api }))
const who = vi.hoisted(() => ({ member: null as null | { user: { id: string } } }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => who.member, usePrincipal: () => who.member }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))
const device = vi.hoisted(() => ({ phone: false }))
vi.mock("@/routes/todos/board/phone-board", async (original) => ({ ...(await original<object>()), useIsBoardMobile: () => device.phone }))

import { appViewPushed } from "@/components/shell/tabs/app-tabs"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { MemoryApiError } from "@/lib/memory-api"
import { refreshMemory } from "@/lib/memory-refresh"
import { forget } from "../outcomes"
import MemoryPage from "../page"

const entry = (id: string, extra: Partial<MemoryEntryWire> = {}): MemoryEntryWire => ({
  id, store: "board:support", storeName: "Support", private: false, text: `fact ${id}`, kind: "fact",
  writer: { kind: "employee", id: "ada", name: "Ada" }, sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false,
  createdAt: "2026-01-05T10:00:00.000Z", updatedAt: "2026-01-05T10:00:00.000Z", version: 1, strength: 0.9, recallCount: 0, lastUsedAt: null,
  pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: true, ...extra,
})
const ALL: MemoryCan = { edit: true, move: true, archive: true, restore: false, pin: true, delete: false }
const ARCHIVED: MemoryCan = { edit: true, move: true, archive: false, restore: true, pin: false, delete: true }
const line = (action: MemoryLineWire["action"], extra: Partial<MemoryLineWire> = {}): MemoryLineWire => ({
  id: `mac_${action}`, at: "2026-01-06T11:48:00.000Z", action, entryId: "one", store: "board:support", target: null,
  actor: { kind: "person", id: "sam", name: "Sam" }, sessionId: null, todoId: null, rule: null, detail: null, ...extra,
})
const detail = (of: MemoryEntryWire, extra: Partial<MemoryDetailWire> = {}): MemoryDetailWire =>
  ({ entry: of, history: [], can: of.archivedAt ? ARCHIVED : ALL, ...extra })
const store = (id: string, name: string, extra: Partial<MemoryStoreWire> = {}): MemoryStoreWire =>
  ({ id, name, kind: id === "company" ? "company" : "board", private: false, entries: 3, archived: 0, role: "operator", closed: false, ...extra })
const listed = (entries: MemoryEntryWire[]): MemoryListWire => ({ entries, nextCursor: null, total: entries.length, degraded: false })
const refusal = (status: number, code: string, current?: MemoryEntryWire) => {
  const error = new MemoryApiError(status, code === "not_found" ? "No such memory entry." : "Refused.", code)
  error.current = current
  return error
}

/** What the gateway holds, which the reads answer from. */
let held: Map<string, MemoryDetailWire>
let client: QueryClient
let address = ""
let go: NavigateFunction
function Address() {
  address = useLocation().search
  go = useNavigate()
  return null
}
function open(at = "/memory?entry=one") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><MemoryPage /><Address /></MemoryRouter>
    </QueryClientProvider>,
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const panel = () => screen.findByRole("complementary", { name: "Entry details" })
const inPanel = async () => within(await panel())
/** As a browser presses it: the button takes the focus first. */
const press = async (name: string | RegExp) => {
  const button = await (await inPanel()).findByRole("button", { name })
  button.focus()
  fireEvent.click(button)
}
const textBox = () => screen.getByRole("textbox", { name: /^(Your text|Text)$/ }) as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(textBox(), { target: { value } })
/** Another person's change, as a live update brings it. */
const theyChange = async (next: MemoryDetailWire) => {
  held.set(next.entry.id, next)
  await act(async () => refreshMemory(client))
}
const change = (id: string, extra: Partial<MemoryEntryWire>, can?: MemoryCan) => {
  const now = held.get(id)!
  const next = { ...now.entry, ...extra, version: now.entry.version + 1 }
  held.set(id, { ...now, entry: next, can: can ?? detail(next).can })
  return next
}
const settled = () => waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0))

// A dialog's own code comes when it is first wanted, which a test should not be timing.
beforeAll(async () => { await preloadDialogPopup() })

beforeEach(() => {
  who.member = null
  device.phone = false
  sessionStorage.clear()
  // What became of the last test's entries is remembered for as long as the page's code is loaded.
  for (const viewer of ["operator", "u1"]) for (const id of ["one", "two"]) forget(viewer, id)
  vi.resetAllMocks()
  held = new Map([["one", detail(entry("one"))], ["two", detail(entry("two"))]])
  api.entry.mockImplementation(async (id: string) => {
    const found = held.get(id)
    if (!found) throw refusal(404, "not_found")
    return found
  })
  api.list.mockImplementation(async () => listed([...held.values()].map((each) => each.entry)))
  api.stores.mockResolvedValue([store("company", "Company"), store("board:support", "Support"), store("board:events", "Events", { closed: true })])
  api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null })
  api.activity.mockResolvedValue({ activity: [], nextCursor: null })
})

describe("an entry's details", () => {
  it("open from its row, and close back to it", async () => {
    open("/memory")
    const row = (await screen.findByText("fact one")).closest("button")!
    row.focus()
    fireEvent.click(row)
    expect(address).toBe("?entry=one")
    expect(document.activeElement).toBe(await panel())
    expect(row.getAttribute("aria-current")).toBe("true")
    await press("Close details")
    expect(address).toBe("")
    await waitFor(() => expect(document.activeElement).toBe(row))
  })

  it("give the focus back to the row, not to a notice naming the same entry", async () => {
    device.phone = true
    api.pin.mockRejectedValue(new Error("down"))
    open("/memory")
    fireEvent.click((await screen.findByText("fact one")).closest("button")!)
    const pushed = await screen.findByRole("region", { name: "Entry details" })
    fireEvent.click(await within(pushed).findByRole("button", { name: "Pin" }))
    await within(pushed).findByRole("alert")
    // The phone's back button leaves without the panel's own way out, so the notice is there on the list.
    await act(async () => { await go(-1) })
    expect(await screen.findByRole("button", { name: "Open entry" })).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.className).toBe("mem-row__main"))
  })

  it("say where it came from and what happened to it, newest first, leaving out what the viewer may not read", async () => {
    held.set("one", detail(entry("one", { todoId: "SUP-7", recallCount: 2, lastUsedAt: "2026-01-07T09:00:00.000Z" }), {
      history: [line("write", { actor: { kind: "employee", id: "ada", name: "Ada" } }), line("edit", { detail: { before: "old words", after: "fact one" } })],
    }))
    open()
    const side = await inPanel()
    expect(await side.findByText("Agents have used it twice, last on 7 Jan. Reading it on this page does not count.")).toBeTruthy()
    expect(side.getByRole("link", { name: "SUP-7" }).getAttribute("href")).toBe("/todos/SUP-7")
    expect(side.queryByText("Session")).toBeNull()
    expect(side.queryByText("Project")).toBeNull()
    const history = within(side.getByRole("region", { name: "History" })).getAllByRole("listitem")
    expect(history.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Sam edited the text"), expect.stringContaining("Ada wrote it in Support"),
    ])
    expect(history[0]!.textContent).toContain("Beforeold wordsAfterfact one")
  })

  it("offer a member who may only read nothing to press", async () => {
    who.member = { user: { id: "u1" } }
    held.set("one", { ...detail(entry("one", { sessionId: "s1", sessionTitle: "My chat" })), can: { edit: false, move: false, archive: false, restore: false, pin: false, delete: false } })
    open()
    const side = await inPanel()
    expect(await side.findByText("You can read Support. Changing its entries needs the Collaborator role.")).toBeTruthy()
    expect(side.queryByRole("group", { name: "Entry actions" })).toBeNull()
    // Their own chat, at their own address for it.
    expect(side.getByRole("link", { name: "My chat" }).getAttribute("href")).toBe("/employees/s1")
  })

  it("say an entry that is gone is gone, and try again where the gateway did not answer", async () => {
    api.entry.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"))
    open()
    const side = await inPanel()
    fireEvent.click(await side.findByRole("button", { name: "Try again" }, { timeout: 4000 }))
    await side.findByRole("group", { name: "Entry actions" })
    held.delete("one")
    await act(async () => refreshMemory(client))
    expect(await side.findByText("This entry is not there any more, or it is not yours to read.")).toBeTruthy()
    expect(side.queryByText("fact one")).toBeNull()
  })

  it("is a pushed view on a phone, which the back button leaves, with the list kept underneath", async () => {
    device.phone = true
    const view = open("/memory")
    fireEvent.click((await screen.findByText("fact one")).closest("button")!)
    const pushed = await screen.findByRole("region", { name: "Entry details" })
    expect(await within(pushed).findByRole("group", { name: "Entry actions" })).toBeTruthy()
    expect(view.container.querySelector(".mem-base")!.hasAttribute("hidden")).toBe(true)
    await act(async () => { await go(-1) })
    expect(address).toBe("")
    expect(screen.queryByRole("region", { name: "Entry details" })).toBeNull()
    expect(appViewPushed("app:memory", { search: "?entry=one" })).toBe(true)
  })
})

describe("editing", () => {
  const editing = async () => {
    open()
    await press("Edit")
    expect(document.activeElement).toBe(textBox())
  }

  it("saves what was changed at the version read, and gives the focus back", async () => {
    api.edit.mockImplementation(async (id: string, body: { text: string }) => ({ entry: change(id, { text: body.text }) }))
    await editing()
    type("new words")
    await press("Save")
    expect(await (await inPanel()).findByText("Saved.")).toBeTruthy()
    expect(api.edit.mock.calls).toEqual([["one", { text: "new words", version: 1 }]])
    expect((await inPanel()).queryByRole("textbox")).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" })))
    expect(sessionStorage.length).toBe(0)
  })

  it("is sent once, and keeps what is typed while it is on its way", async () => {
    const answer = deferred<{ entry: MemoryEntryWire }>()
    api.edit.mockReturnValue(answer.promise)
    await editing()
    type("first")
    const save = screen.getByRole("button", { name: "Save" })
    fireEvent.click(save)
    fireEvent.click(save)
    expect(await screen.findByRole("button", { name: "Saving…" })).toBe(save)
    type("first, and more")
    await act(async () => answer.resolve({ entry: change("one", { text: "first" }) }))
    await settled()
    expect(api.edit).toHaveBeenCalledTimes(1)
    expect(textBox().value).toBe("first, and more")
    // What was typed since is written over what was saved, so it is no clash.
    expect(screen.queryByText("This entry changed while you were editing.")).toBeNull()
  })

  it("shows the other person's text beside yours when they saved first, and loses neither", async () => {
    api.edit.mockImplementationOnce(async () => {
      const theirs = change("one", { text: "their words" })
      held.set("one", { ...held.get("one")!, history: [line("edit", { detail: { before: "fact one", after: "their words" } })] })
      throw refusal(409, "version_conflict", theirs)
    })
    api.edit.mockImplementation(async (id: string, body: { text: string }) => ({ entry: change(id, { text: body.text }) }))
    await editing()
    type("my words")
    await press("Save")
    const side = await inPanel()
    expect(await side.findByText("This entry changed while you were editing.")).toBeTruthy()
    expect(side.getByText("their words")).toBeTruthy()
    expect(textBox().value).toBe("my words")
    await waitFor(() => expect(side.getByRole("alert").textContent).toMatch(/Sam saved it at \d\d:\d\d\. Your text is not saved yet\./))
    await press("Save mine instead")
    await side.findByText("Saved.")
    expect(api.edit.mock.calls.at(-1)).toEqual(["one", { text: "my words", version: 2 }])
  })

  it("keeps theirs when yours is discarded", async () => {
    await editing()
    type("my words")
    await theyChange(detail(entry("one", { text: "their words", version: 2 })))
    await press("Discard mine")
    expect((await inPanel()).getByText("their words")).toBeTruthy()
    expect(sessionStorage.length).toBe(0)
    expect(api.edit).not.toHaveBeenCalled()
  })

  it("never puts back a text nobody typed over", async () => {
    api.edit.mockImplementation(async (id: string, body: { kind: "log" }) => ({ entry: change(id, { kind: body.kind }) }))
    await editing()
    fireEvent.click(screen.getByRole("radio", { name: "Log" }))
    await theyChange(detail(entry("one", { text: "their words", version: 2 })))
    await waitFor(() => expect(textBox().value).toBe("their words"))
    await press("Save")
    await (await inPanel()).findByText("Saved.")
    expect(api.edit.mock.calls).toEqual([["one", { kind: "log", version: 2 }]])
  })

  it("keeps the words through a close, and shows them again", async () => {
    await editing()
    type("half done")
    await press("Close details")
    fireEvent.click((await screen.findByText("fact two")).closest("button")!)
    await (await inPanel()).findByRole("group", { name: "Entry actions" })
    await act(async () => { await go("/memory?entry=one") })
    await waitFor(() => expect(textBox().value).toBe("half done"))
  })

  it("says a save that failed after the entry was closed, and leads back to the words", async () => {
    const answer = deferred<{ entry: MemoryEntryWire }>()
    api.edit.mockReturnValue(answer.promise)
    await editing()
    type("slow words")
    await press("Save")
    await press("Close details")
    const search = screen.getByRole("searchbox", { name: "Search memory" })
    search.focus()
    await act(async () => answer.reject(new Error("down")))
    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toContain("“fact one” The gateway did not answer, so it may not have been saved. Your text is still here.")
    expect(document.activeElement).toBe(search)
    fireEvent.click(within(alert).getByRole("button", { name: "Open entry" }))
    await waitFor(() => expect(textBox().value).toBe("slow words"))
  })

  it("keeps the words of an entry that goes while they are typed", async () => {
    await editing()
    type("mine")
    held.delete("one")
    await act(async () => refreshMemory(client))
    expect(await (await inPanel()).findByText("Your text, not saved")).toBeTruthy()
    expect((await inPanel()).getByText("mine")).toBeTruthy()
  })
})

describe("the actions", () => {
  it("send one change at a time, and say how it went", async () => {
    const answer = deferred<{ entry: MemoryEntryWire }>()
    api.pin.mockReturnValue(answer.promise)
    open()
    await press("Pin")
    const busy = await screen.findByRole("button", { name: "Pinning…" })
    fireEvent.click(busy)
    fireEvent.click((await inPanel()).getByRole("button", { name: "Archive" }))
    // From a panel opened again while the first is still on its way, too.
    await press("Close details")
    await act(async () => { await go("/memory?entry=one") })
    fireEvent.click(await screen.findByRole("button", { name: "Pinning…" }))
    await act(async () => answer.resolve({ entry: change("one", { pinned: true }) }))
    expect(await (await inPanel()).findByText("Pinned.")).toBeTruthy()
    expect(api.pin.mock.calls).toEqual([["one", true]])
    expect(api.archive).not.toHaveBeenCalled()
  })

  it("archive, then offer to restore, and say a failure without changing anything", async () => {
    api.archive.mockRejectedValueOnce(new Error("down"))
    api.archive.mockImplementation(async (id: string) => ({ entry: change(id, { archivedAt: "2026-01-08T10:00:00.000Z", archivedReason: "person" }) }))
    open()
    await press("Archive")
    const side = await inPanel()
    expect((await side.findByRole("alert")).textContent).toBe("The gateway did not answer, so it may not have been archived.")
    await press("Archive")
    expect(await side.findByRole("button", { name: "Restore" })).toBeTruthy()
    expect(side.queryByRole("alert")).toBeNull()
    expect(side.queryByRole("button", { name: "Edit" })).toBeNull()
  })

  it("say a change that lost to another's, and show what is there now", async () => {
    api.archive.mockImplementation(async () => { throw refusal(409, "version_conflict", change("one", { text: "their words" })) })
    open()
    await press("Archive")
    const side = await inPanel()
    expect((await side.findByRole("alert")).textContent).toBe("It was not archived: the entry changed after you read it.")
    expect(side.getByText("their words")).toBeTruthy()
  })

  const archived = () => held.set("one", detail(entry("one", { archivedAt: "2026-01-08T10:00:00.000Z", archivedReason: "person" })))

  it("delete for good once, shown as working, and close what showed it", async () => {
    archived()
    const answer = deferred<{ deleted: true }>()
    api.remove.mockReturnValue(answer.promise)
    open("/memory?tab=archive&entry=one")
    await press("Delete for good…")
    const dialog = within(await screen.findByRole("alertdialog"))
    const confirm = dialog.getByRole("button", { name: "Delete for good" })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(await dialog.findByText(/Deleting\. On a large store/)).toBeTruthy()
    // Closing the dialog cancels nothing, and it cannot be asked for twice from behind it.
    fireEvent.click(dialog.getByRole("button", { name: "Close" }))
    fireEvent.click(await screen.findByRole("button", { name: "Deleting…" }))
    expect(screen.queryByRole("alertdialog")).toBeNull()
    held.delete("one")
    await act(async () => answer.resolve({ deleted: true }))
    expect(await screen.findByText("Deleted for good.")).toBeTruthy()
    expect(address).toBe("?tab=archive")
    expect(screen.queryByText("fact one")).toBeNull()
    expect(api.remove.mock.calls).toEqual([["one", 1]])
    // Said once: it goes when the list is asked something else.
    fireEvent.click(screen.getByRole("button", { name: "Entries" }))
    await waitFor(() => expect(screen.queryByText("Deleted for good.")).toBeNull())
  })

  it("delete nothing on a press meant for other words", async () => {
    archived()
    api.remove.mockResolvedValue({ deleted: true })
    open("/memory?tab=archive&entry=one")
    await press("Delete for good…")
    const dialog = within(await screen.findByRole("alertdialog"))
    await theyChange(detail(entry("one", { text: "other words", version: 2, archivedAt: "2026-01-08T10:00:00.000Z" })))
    expect(await dialog.findByText("This entry changed while this was open. The text above is as it is now.")).toBeTruthy()
    fireEvent.click(dialog.getByRole("button", { name: "Delete it anyway" }))
    await waitFor(() => expect(api.remove.mock.calls).toEqual([["one", 2]]))
  })

  it("move to a store that takes entries, and keep the dialog where it failed", async () => {
    api.move.mockRejectedValueOnce(new Error("down"))
    api.move.mockImplementation(async (id: string, to: string) => ({ entry: change(id, { store: to, storeName: "Company" }) }))
    open()
    await press("Move…")
    const dialog = within(await screen.findByRole("dialog"))
    await waitFor(() => expect(dialog.getAllByRole("radio")).toHaveLength(2))
    expect((dialog.getByRole("radio", { name: /Support/ }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(dialog.getByRole("radio", { name: "Company" }))
    fireEvent.click(dialog.getByRole("button", { name: "Move to Company" }))
    expect((await dialog.findByRole("alert")).textContent).toBe("The gateway did not answer, so it may not have been moved.")
    fireEvent.click(dialog.getByRole("button", { name: "Move to Company" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(await (await inPanel()).findByText("Moved to Company.")).toBeTruthy()
    expect(api.move.mock.calls.at(-1)).toEqual(["one", "company", 1])
  })
})

describe("the sections", () => {
  it("ask for pinned and archived entries, and close what was open", async () => {
    open()
    await panel()
    fireEvent.click(screen.getByRole("button", { name: "Pinned" }))
    expect(address).toBe("?tab=pinned")
    await waitFor(() => expect(Object.fromEntries(api.list.mock.calls.at(-1)![0] as URLSearchParams).state).toBe("pinned"))
    fireEvent.click(screen.getByRole("button", { name: "Archive" }))
    await waitFor(() => expect(Object.fromEntries(api.list.mock.calls.at(-1)![0] as URLSearchParams).state).toBe("archived"))
    expect(await screen.findByText("2 archived entries")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull()
  })

  it("drop an action a link cannot mean", async () => {
    open("/memory?tab=activity&action=constructor")
    await screen.findByText("Nothing has happened yet")
    expect(Object.fromEntries(api.activity.mock.calls[0]![0] as URLSearchParams)).toEqual({ limit: "50" })
  })

  it("list Activity day by day, a refused request without its text", async () => {
    api.activity.mockImplementation(async (query: URLSearchParams) => ({
      activity: [
        line("refused", { rule: "private_mark", target: "company", detail: { kind: "write" } }),
        ...(query.get("action") ? [] : [line("delete"), line("move", { target: "company", detail: { direction: "out" } })]),
      ],
      nextCursor: null,
    }))
    open("/memory?tab=activity")
    expect(await screen.findByText("Refused", { selector: "span" })).toBeTruthy()
    const lines = [...document.querySelectorAll(".mem-act")].map((each) => each.textContent)
    expect(lines[0]).toContain("Sam tried to write to Company")
    expect(lines[0]).toContain("Their session had read a private store")
    expect(lines[2]).toContain("moved an entry from Support to Company")
    // A deleted entry has nothing to open.
    expect(screen.getAllByRole("button", { name: "Open entry" })).toHaveLength(2)
    fireEvent.click(screen.getByRole("button", { name: "Refused" }))
    await waitFor(() => expect(document.querySelectorAll(".mem-act")).toHaveLength(1))
    expect(address).toBe("?tab=activity&action=refused")
    fireEvent.click(screen.getByRole("button", { name: "Open entry" }))
    expect(await (await inPanel()).findByText("fact one")).toBeTruthy()
  })
})
