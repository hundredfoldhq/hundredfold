import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-dialogs"
import { act, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { confirmCascadeClose } from "@/lib/cascade-close-confirm"
import { confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { CascadeCloseHost } from "../cascade-close-host"
import { PrivateBoardMoveHost } from "../private-board-move-host"

/* The two confirmation dialogs are chunks of their own, not part of the first screen. From a cold start the host
 * draws nothing, then draws the dialog for a question it was asked, and a host that goes away with a question open
 * cancels it. A chunk still loading, or one that cannot be fetched, is covered in lazy-confirmation-loading.test.tsx
 * and lazy-confirmation-load-failure.test.tsx. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getWorkItemTree: () => new Promise(() => {}) } }
})

const withClient = (node: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>
)

describe("the lazily loaded confirmation hosts", () => {
  it("draws the private-move dialog for a question asked from a cold start, and cancels one left open on unmount", async () => {
    const view = render(<PrivateBoardMoveHost />)
    expect(screen.queryByTestId("private-move-dialog")).toBeNull()

    const refused = Object.assign(new Error("refused"), { code: "private_board_move" })
    const write = vi.fn().mockRejectedValue(refused)
    let outcome!: Promise<unknown>
    act(() => { outcome = confirmingPrivateMove(write).catch((error: Error) => error.name) })
    expect(await screen.findByTestId("private-move-dialog")).toBeTruthy()

    view.unmount()
    await expect(outcome).resolves.toBe("BoardMoveCancelled")
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("draws the cascade-close dialog for a question asked from a cold start, and cancels one left open on unmount", async () => {
    const view = render(withClient(<CascadeCloseHost />))
    expect(screen.queryByTestId("cascade-close-dialog")).toBeNull()

    let answer!: Promise<boolean>
    act(() => { answer = confirmCascadeClose("TSK-1") })
    expect(await screen.findByTestId("cascade-close-dialog")).toBeTruthy()

    view.unmount()
    await expect(answer).resolves.toBe(false)
  })
})
