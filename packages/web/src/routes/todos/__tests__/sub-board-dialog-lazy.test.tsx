import { render, screen, waitFor } from "@testing-library/react"
import { beforeAll, describe, expect, it, vi } from "vitest"
import { TodoBoardTabContext } from "@/components/chat/file-open-context"

/* The sub-board's own export decides where it opens: as a `todo-board:` tab where the chat layout takes one, so every
 * caller (a board card, the Todo page) gets the tab without changing; the pop-up only where no tab can hold it. */

vi.mock("../board/sub-board-dialog", () => ({
  default: ({ rootId, onClose }: { rootId: string; onClose: () => void }) => (
    <div data-testid="sub-board-dialog" data-root={rootId}><button type="button" onClick={onClose}>Close</button></div>
  ),
}))

const { LazySubBoardDialog } = await import("../board/sub-board-dialog-lazy")

beforeAll(async () => {
  await import("../board/sub-board-dialog")
})

describe("LazySubBoardDialog", () => {
  it("opens the sub-board as a tab and closes itself when the layout takes it, drawing no pop-up", async () => {
    const pin = vi.fn(() => true)
    const onClose = vi.fn()
    const { container } = render(
      <TodoBoardTabContext.Provider value={pin}>
        <LazySubBoardDialog rootId="TSK-7" onClose={onClose} />
      </TodoBoardTabContext.Provider>,
    )
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(pin).toHaveBeenCalledTimes(1)
    expect(pin).toHaveBeenCalledWith("TSK-7")
    expect(screen.queryByTestId("sub-board-dialog")).toBeNull()
    expect(screen.queryByTestId("sub-board-loading")).toBeNull()
    expect(container.innerHTML).toBe("")
  })

  it("falls back to the pop-up where the layout cannot take a tab", async () => {
    const pin = vi.fn(() => false)
    const onClose = vi.fn()
    render(
      <TodoBoardTabContext.Provider value={pin}>
        <LazySubBoardDialog rootId="TSK-7" onClose={onClose} />
      </TodoBoardTabContext.Provider>,
    )
    expect((await screen.findByTestId("sub-board-dialog")).getAttribute("data-root")).toBe("TSK-7")
    expect(pin).toHaveBeenCalledWith("TSK-7")
    expect(onClose).not.toHaveBeenCalled()
  })

  it("is the pop-up outside the chat layout, where there is no opener at all", async () => {
    const onClose = vi.fn()
    render(<LazySubBoardDialog rootId="TSK-7" onClose={onClose} />)
    expect(await screen.findByTestId("sub-board-dialog")).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })
})
