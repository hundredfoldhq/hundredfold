import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-dialogs"
import { act, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { confirmCascadeClose } from "@/lib/cascade-close-confirm"
import { loadFailureMessage } from "@/lib/report-load-failure"
import { raiseNotice } from "@/lib/notices"
import { confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { CascadeCloseHost } from "../cascade-close-host"
import { PrivateBoardMoveHost } from "../private-board-move-host"

/* A confirmation dialog whose chunk cannot be fetched (a stale tab after a deploy, or offline) must not take the app
 * down: the question is answered "no", the notice surface says why, and the page stays. */

vi.mock("../cascade-close-dialog", () => { throw new Error("Failed to fetch dynamically imported module") })
vi.mock("../private-board-move-dialog", () => { throw new Error("Failed to fetch dynamically imported module") })
vi.mock("@/lib/notices", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/notices")>()), raiseNotice: vi.fn() }))

afterEach(() => vi.mocked(raiseNotice).mockClear())

const withClient = (node: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>
)

describe("a confirmation dialog that cannot load", () => {
  it("answers a cascade close with no, says so once, and keeps the page", async () => {
    render(withClient(<><CascadeCloseHost /><p>the page</p></>))
    let answer!: Promise<boolean>
    act(() => { answer = confirmCascadeClose("TSK-1") })
    await expect(answer).resolves.toBe(false)
    expect(screen.getByText("the page")).toBeTruthy()
    expect(raiseNotice).toHaveBeenCalledTimes(1)
    expect(vi.mocked(raiseNotice).mock.calls[0]![0]).toMatchObject({ title: loadFailureMessage("The close confirmation") })

    // The next question is refused the same way, not left hanging behind a dialog that cannot draw.
    let again!: Promise<boolean>
    act(() => { again = confirmCascadeClose("TSK-2") })
    await expect(again).resolves.toBe(false)
    expect(raiseNotice).toHaveBeenCalledTimes(2)
  })

  it("cancels a private-board move, says so, and keeps the page", async () => {
    render(<><PrivateBoardMoveHost /><p>the page</p></>)
    const refused = Object.assign(new Error("refused"), { code: "private_board_move" })
    const write = vi.fn().mockRejectedValue(refused)
    let outcome!: Promise<unknown>
    act(() => { outcome = confirmingPrivateMove(write).catch((error: Error) => error.name) })
    await expect(outcome).resolves.toBe("BoardMoveCancelled")
    expect(screen.getByText("the page")).toBeTruthy()
    expect(write).toHaveBeenCalledTimes(1)
    expect(vi.mocked(raiseNotice).mock.calls[0]![0]).toMatchObject({ title: loadFailureMessage("The move confirmation") })
  })
})
