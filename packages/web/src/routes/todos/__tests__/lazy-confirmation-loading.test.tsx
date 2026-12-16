import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-dialogs"
import { act, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { confirmCascadeClose } from "@/lib/cascade-close-confirm"
import { confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { CascadeCloseHost } from "../cascade-close-host"
import { PrivateBoardMoveHost } from "../private-board-move-host"

/* A question asked before its dialog's chunk has landed: an inert scrim stands in, and a host that goes away in the
 * meantime still answers "no", since nobody is left to answer. */

vi.mock("../cascade-close-dialog", () => new Promise(() => {}))
vi.mock("../private-board-move-dialog", () => new Promise(() => {}))

const withClient = (node: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>
)

describe("a confirmation dialog still loading", () => {
  it("shows the scrim for a cascade close, and cancels it when the host goes away", async () => {
    const view = render(withClient(<CascadeCloseHost />))
    let answer!: Promise<boolean>
    act(() => { answer = confirmCascadeClose("TSK-1") })
    expect(await screen.findByTestId("cascade-close-loading")).toBeTruthy()
    expect(screen.queryByTestId("cascade-close-dialog")).toBeNull()
    view.unmount()
    await expect(answer).resolves.toBe(false)
  })

  it("shows the scrim for a private-board move, and cancels it when the host goes away", async () => {
    const view = render(<PrivateBoardMoveHost />)
    const refused = Object.assign(new Error("refused"), { code: "private_board_move" })
    const write = vi.fn().mockRejectedValue(refused)
    let outcome!: Promise<unknown>
    act(() => { outcome = confirmingPrivateMove(write).catch((error: Error) => error.name) })
    expect(await screen.findByTestId("private-move-loading")).toBeTruthy()
    view.unmount()
    await expect(outcome).resolves.toBe("BoardMoveCancelled")
  })
})
