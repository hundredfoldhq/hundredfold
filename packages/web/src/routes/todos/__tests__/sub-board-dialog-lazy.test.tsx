import { render, screen, waitFor } from "@testing-library/react"
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TodoBoardTabContext } from "@/components/chat/file-open-context"

/* The sub-board's own export decides where it opens, and it is never a pop-up: a `todo-board:` tab where the chat layout
 * takes one, else the chat route asked for that tab with its one-shot address; a board member, with no chat route, gets the sub-board's own page. Every caller (a board card, the Todo page)
 * gets the tab without changing. */

let member: object | null = null
vi.mock("@/hooks/use-principal", () => ({ useMember: () => member }))

const { LazySubBoardDialog, preloadSubBoardDialog, SUB_BOARD_PRELOAD } = await import("../board/sub-board-dialog-lazy")

function Where() {
  const location = useLocation()
  return <div data-testid="where" data-path={`${location.pathname}${location.search}`} />
}

/** The Todo page at its route with the board asked for, as the button leaves it: a pushed `?view=board` over the page. */
function mount(element: React.ReactNode) {
  const router = createMemoryRouter(
    [
      { path: "/", element: <Where /> },
      { path: "/todos/:todoId", element: <>{element}<Where /></> },
      { path: "/todos/:todoId/board", element: <Where /> },
    ],
    { initialEntries: ["/todos/TSK-7", "/todos/TSK-7?view=board"], initialIndex: 1 },
  )
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  member = null
})

describe("LazySubBoardDialog", () => {
  it("opens the sub-board as a tab and closes itself where the layout takes it, drawing nothing", async () => {
    const pin = vi.fn(() => true)
    const onClose = vi.fn()
    const { container } = render(
      <MemoryRouter>
        <TodoBoardTabContext.Provider value={pin}>
          <LazySubBoardDialog rootId="TSK-7" onClose={onClose} />
        </TodoBoardTabContext.Provider>
      </MemoryRouter>,
    )
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(pin).toHaveBeenCalledTimes(1)
    expect(pin).toHaveBeenCalledWith("TSK-7")
    expect(container.innerHTML).toBe("")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("draws nothing even when the layout's opener says no", async () => {
    const pin = vi.fn(() => false)
    const onClose = vi.fn()
    const { container } = render(
      <MemoryRouter>
        <TodoBoardTabContext.Provider value={pin}>
          <LazySubBoardDialog rootId="TSK-7" onClose={onClose} />
        </TodoBoardTabContext.Provider>
      </MemoryRouter>,
    )
    // Not even a loading scrim stands in: there is no pop-up to load.
    expect(screen.queryByTestId("sub-board-loading")).toBeNull()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(container.innerHTML).toBe("")
    expect(screen.queryByTestId("sub-board-loading")).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("asks the chat route for the tab where there is no layout, in place of the page's board entry", async () => {
    const onClose = vi.fn()
    const router = mount(<LazySubBoardDialog rootId="TSK-7" onClose={onClose} />)
    await waitFor(() => expect(router.state.location.pathname).toBe("/"))
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe("/?open=todo-board:TSK-7")
    expect(screen.queryByRole("dialog")).toBeNull()
    // The `?view=board` entry is replaced, not stacked on: Back is the Todo page, which does not send you on again.
    await router.navigate(-1)
    await waitFor(() => expect(router.state.location.search).toBe(""))
    expect(router.state.location.pathname).toBe("/todos/TSK-7")
    expect(onClose).not.toHaveBeenCalled()
  })

  it("takes a board member to the sub-board's own page, in place of the page's board entry", async () => {
    member = { user: { id: "u1" } }
    const onClose = vi.fn()
    const router = mount(<LazySubBoardDialog rootId="TSK-7" onClose={onClose} />)
    expect(screen.queryByTestId("sub-board-loading")).toBeNull()
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos/TSK-7/board"))
    expect(router.state.location.search).toBe("")
    expect(screen.queryByRole("dialog")).toBeNull()
    // Replaced, not stacked on: Back is the Todo page, which does not send them on again.
    await router.navigate(-1)
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos/TSK-7"))
    expect(router.state.location.search).toBe("")
    expect(onClose).not.toHaveBeenCalled()
  })

  it("keeps its preload exports, which fetch the tab's chunk", async () => {
    expect(() => preloadSubBoardDialog()).not.toThrow()
    expect(SUB_BOARD_PRELOAD.onPointerEnter).toBe(preloadSubBoardDialog)
    expect(SUB_BOARD_PRELOAD.onFocus).toBe(preloadSubBoardDialog)
    expect(SUB_BOARD_PRELOAD.onTouchStart).toBe(preloadSubBoardDialog)
  })
})
