import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { TaskDescription } from "../task-page/task-document"

/* The description stays on screen when the page moves to another Todo, so an open editor must not go with it. */

function page(client: QueryClient, todoId: string, body: string) {
  return (
    <QueryClientProvider client={client}>
      <TaskDescription todoId={todoId} body={body} editable isDark onCommit={() => {}} contributed={false} />
    </QueryClientProvider>
  )
}

describe("the description across Todos", () => {
  it("closes an open editor and reads the next Todo's own text", async () => {
    const client = new QueryClient()
    const view = render(page(client, "TSK-12", "* starred list, so it edits as raw markdown"))
    fireEvent.click(screen.getByTestId("task-body-read"))
    expect(await screen.findByTestId("task-body-raw-edit", {}, { timeout: 5000 })).toBeTruthy()

    view.rerender(page(client, "TSK-13", "The next description"))

    expect(screen.queryByTestId("task-body-raw-edit")).toBeNull()
    expect(screen.getByTestId("task-body-read").textContent).toContain("The next description")
  }, 10000)
})
