import "@/test/preload-menus"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { Doc } from "yjs"

const mocks = vi.hoisted(() => ({ noteSharing: vi.fn(), shareNote: vi.fn(), unshareNote: vi.fn(), raiseNotice: vi.fn() }))

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  noteSharing: mocks.noteSharing, shareNote: mocks.shareNote, unshareNote: mocks.unshareNote,
}))
vi.mock("@/lib/notices", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/notices")>(), raiseNotice: mocks.raiseNotice }))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { ApiError } from "@/lib/api"
import type { Sharing } from "../api"
import { HUMAN_NOTES_KEY } from "../../people"
import { ShareDialog } from "../share-dialog"

const ANA = { id: "ana", name: "Ana" }
const BEN = { id: "ben", name: "Ben" }
const CAL = { id: "cal", name: "Cal" }

/** What the gateway holds, which each change made alters. */
let held: Sharing

/** A share that is not answered until the test says. */
function heldShare() {
  let answer!: { make(): void; refuse(error: Error): void }
  mocks.shareNote.mockImplementationOnce((_note: string, person: string, role: "read" | "edit") => new Promise<void>((resolve, reject) => {
    answer = {
      make() {
        const one = held.others.find((other) => other.id === person)!
        held = { people: [...held.people, { ...one, role }], others: held.others.filter((other) => other !== one) }
        resolve()
      },
      refuse: reject,
    }
  }))
  return () => answer
}

const draw = (client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => {
  return render(<QueryClientProvider client={client}><ShareDialog noteId="n1" doc={new Doc()} drawnApps={0} waiting={false} onClose={() => {}} /></QueryClientProvider>)
}

const combobox = (name: string) => screen.getByRole("combobox", { name })
const add = () => screen.getByRole("button", { name: /^Shar(e|ing…)$/ })

async function pick(label: string, option: string) {
  await userEvent.click(combobox(label))
  await userEvent.click(await screen.findByRole("option", { name: option }))
}

async function onRow(row: string, item: string) {
  await userEvent.click(screen.getByRole("button", { name: row }))
  await userEvent.click(await screen.findByRole(item === "Remove" ? "menuitem" : "menuitemradio", { name: item }))
}

const said = () => screen.queryAllByRole("alert").map((one) => one.textContent)

beforeAll(() => preloadDialogPopup())
beforeEach(() => {
  vi.resetAllMocks()
  held = { people: [{ ...BEN, role: "read" }], others: [ANA, CAL] }
  mocks.noteSharing.mockImplementation(() => Promise.resolve(held))
})
afterEach(cleanup)

describe("two changes out at once", () => {
  it("says what failed of the first though a second was made meanwhile, and stays busy until the first is answered", async () => {
    draw()
    await screen.findByRole("button", { name: "Ben: Can read" })
    const share = heldShare()
    await pick("Person", "Ana")
    await userEvent.click(add())
    mocks.shareNote.mockImplementationOnce(async () => { held = { ...held, people: [{ ...BEN, role: "edit" }] } })
    await onRow("Ben: Can read", "Can edit")
    await screen.findByRole("button", { name: "Ben: Can edit" })
    // The second was answered, and the first still is not.
    expect(add().textContent).toBe("Sharing…")
    expect(add()).toHaveProperty("disabled", true)
    share().refuse(new ApiError(422, "This note cannot be opened just now."))
    await waitFor(() => expect(said()).toEqual(["Ana: This note cannot be opened just now."]))
    expect(add().textContent).toBe("Share")
  })

  it("says both where both fail, each by name", async () => {
    draw()
    await screen.findByRole("button", { name: "Ben: Can read" })
    const share = heldShare()
    await pick("Person", "Ana")
    await userEvent.click(add())
    mocks.unshareNote.mockRejectedValueOnce(new Error("offline"))
    await onRow("Ben: Can read", "Remove")
    await waitFor(() => expect(said()).toEqual(["Ben: That did not work. Try again."]))
    share().refuse(new ApiError(404, "There is no such person"))
    await waitFor(() => expect(said()).toEqual(["This note can't be shared with Ana.", "Ben: That did not work. Try again."]))
    expect(mocks.raiseNotice).not.toHaveBeenCalled()
  })

  it("does not speak of sharing where taking it back is answered as not there", async () => {
    draw()
    await screen.findByRole("button", { name: "Ben: Can read" })
    mocks.unshareNote.mockRejectedValueOnce(new ApiError(404, "There is no such person"))
    await onRow("Ben: Can read", "Remove")
    await waitFor(() => expect(said()).toEqual(["Ben: There is no such person"]))
  })

  it("says it as a notice once the dialog is closed", async () => {
    const drawn = draw()
    await screen.findByRole("button", { name: "Ben: Can read" })
    const share = heldShare()
    await pick("Person", "Ana")
    await userEvent.click(add())
    drawn.unmount()
    share().refuse(new ApiError(404, "There is no such person"))
    await waitFor(() => expect(mocks.raiseNotice).toHaveBeenCalledWith(expect.objectContaining({ title: "This note can't be shared with Ana." })))
  })
})

describe("a choice half made", () => {
  it("stands when somebody else is removed, and is cleared by its own share", async () => {
    draw()
    await screen.findByRole("button", { name: "Ben: Can read" })
    await pick("Person", "Ana")
    await pick("What they may do", "Can read")
    mocks.unshareNote.mockImplementationOnce(async () => { held = { people: [], others: [ANA, BEN, CAL] } })
    await onRow("Ben: Can read", "Remove")
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Ben:/ })).toBeNull())
    expect(combobox("Person").textContent).toContain("Ana")
    expect(combobox("What they may do").textContent).toContain("Can read")

    const share = heldShare()
    await userEvent.click(add())
    share().make()
    await screen.findByRole("button", { name: "Ana: Can read" })
    await waitFor(() => expect(combobox("Person").textContent).toContain("Choose a person"))
    expect(combobox("What they may do").textContent).toContain("Can edit")
    await waitFor(() => expect(document.activeElement).toBe(combobox("Person")))
  })
  it("is left, with its right, where another's share is made while it was being chosen", async () => {
    draw()
    await screen.findByRole("button", { name: "Ben: Can read" })
    const share = heldShare()
    await pick("Person", "Ana")
    await userEvent.click(add())
    await pick("Person", "Cal")
    await pick("What they may do", "Can read")
    share().make()
    await screen.findByRole("button", { name: "Ana: Can edit" })
    await waitFor(() => expect(add().textContent).toBe("Share"))
    expect(combobox("Person").textContent).toContain("Cal")
    expect(combobox("What they may do").textContent).toContain("Can read")
  })
})

describe("the focus once a share is made", () => {
  it("is left where it is, where it has gone to the new row's menu meanwhile", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // Something else of the note's, whose reading again is slower than that of the list.
    let readNote = () => {}
    const own = vi.fn().mockResolvedValueOnce("").mockImplementationOnce(() => new Promise<string>((resolve) => { readNote = () => resolve("") }))
    const stop = new QueryObserver(client, { queryKey: [...HUMAN_NOTES_KEY, "n1"], queryFn: own }).subscribe(() => {})
    draw(client)
    await screen.findByRole("button", { name: "Ben: Can read" })
    const share = heldShare()
    await pick("Person", "Ana")
    await userEvent.click(add())
    share().make()
    await userEvent.click(await screen.findByRole("button", { name: "Ana: Can edit" }))
    await screen.findByRole("menu")
    readNote()
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.queryByRole("menu")).not.toBeNull()
    expect(document.activeElement).not.toBe(screen.getByRole("combobox", { name: "Person", hidden: true }))
    stop()
  })
})

describe("two of one name", () => {
  it("shows the gateway's line under each, in the picker and on the row", async () => {
    held = { people: [{ ...BEN, role: "read", hint: "on ops" }], others: [{ id: "ben2", name: "Ben", hint: "on design" }, CAL] }
    draw()
    await screen.findByRole("button", { name: "Ben, on ops: Can read" })
    expect(screen.getByRole("list", { name: "Shared with" }).textContent).toContain("on ops")
    await userEvent.click(combobox("Person"))
    expect((await screen.findByRole("option", { name: /^Ben/ })).textContent).toBe("Benon design")
    expect(screen.getByRole("option", { name: "Cal" }).textContent).toBe("Cal")
    await userEvent.click(screen.getByRole("option", { name: /^Ben/ }))
    expect(combobox("Person").textContent).toContain("on design")
  })

  it("shows and does not let be picked two that nothing tells apart, and says why", async () => {
    const alike = { hint: "on ops", alike: true as const }
    held = { people: [], others: [{ id: "a1", name: "Ana", ...alike }, { id: "a2", name: "Ana", ...alike }, CAL] }
    draw()
    await screen.findByRole("combobox", { name: "Person" })
    await userEvent.click(combobox("Person"))
    const both = await screen.findAllByRole("option", { name: /^Ana/ })
    expect(both.map((one) => one.getAttribute("aria-disabled"))).toEqual(["true", "true"])
    expect(both[0]!.textContent).toContain("Someone else has the same name and boards. Ask an owner to change one of the names.")
    await userEvent.click(both[0]!)
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull())
    expect(combobox("Person").textContent).toContain("Choose a person")
    expect(add()).toHaveProperty("disabled", true)
  })
})

/** The next list asked for is answered when the test says, with what was so when it was asked. */
function heldList() {
  let release!: () => void
  mocks.noteSharing.mockImplementationOnce(() => {
    const then = held
    return new Promise<Sharing>((resolve) => { release = () => resolve(then) })
  })
  return () => release()
}

describe("a list asked for before a change and answered after it", () => {
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  /** As the gateway telling of a change does. */
  const told = (to: QueryClient) => void to.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  const gone = (): Sharing => ({ people: [], others: [ANA, BEN, CAL] })

  /** The dialog drawn, with a list on its way since a change made elsewhere. */
  async function drawnAndAsking() {
    const asking = client()
    draw(asking)
    await screen.findByRole("button", { name: "Ben: Can read" })
    const release = heldList()
    told(asking)
    return { asking, release }
  }

  /** What is shown once the old answer is let through and has had its chance. */
  async function afterwards(release: () => void) {
    release()
    await new Promise((done) => setTimeout(done, 20))
    return screen.queryAllByRole("button", { name: /: Can (edit|read)$/ }).map((one) => one.getAttribute("aria-label"))
  }

  it("does not bring back somebody removed here", async () => {
    const { release } = await drawnAndAsking()
    mocks.unshareNote.mockImplementationOnce(async () => { held = gone() })
    await onRow("Ben: Can read", "Remove")
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Ben:/ })).toBeNull())
    expect(await afterwards(release)).toEqual([])
  })

  it("does not lose somebody added here", async () => {
    const { release } = await drawnAndAsking()
    mocks.shareNote.mockImplementationOnce(async () => { held = { people: [...held.people, { ...ANA, role: "edit" }], others: [CAL] } })
    await pick("Person", "Ana")
    await userEvent.click(add())
    await screen.findByRole("button", { name: "Ana: Can edit" })
    expect(await afterwards(release)).toEqual(["Ben: Can read", "Ana: Can edit"])
  })

  it("does not put back a right changed here", async () => {
    const { release } = await drawnAndAsking()
    mocks.shareNote.mockImplementationOnce(async () => { held = { ...held, people: [{ ...BEN, role: "edit" }] } })
    await onRow("Ben: Can read", "Can edit")
    await screen.findByRole("button", { name: "Ben: Can edit" })
    expect(await afterwards(release)).toEqual(["Ben: Can edit"])
  })

  it("does not bring back somebody removed in another window", async () => {
    const { asking, release } = await drawnAndAsking()
    held = gone()
    told(asking)
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Ben:/ })).toBeNull())
    expect(await afterwards(release)).toEqual([])
  })

  it("does not show it where it was the first, and the change was told before it came", async () => {
    const asking = client()
    const release = heldList()
    draw(asking)
    await waitFor(() => expect(mocks.noteSharing).toHaveBeenCalledTimes(1))
    held = gone()
    told(asking)
    await screen.findByRole("combobox", { name: "Person" })
    expect(await afterwards(release)).toEqual([])
  })
})
