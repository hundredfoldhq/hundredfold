import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import type { Employee } from "@/lib/api"
import { workItemNode } from "./fixtures/task-wire"
import { LabelsPickerContent } from "../pickers/labels-picker-content"
import { AssigneePickerContent } from "../pickers/picker-contents"

/* The Todo page's pickers name a department as its rail and the boards do: the display name, else the slug in words.
 * "side-project" has a display name here and "field-ops" has none. */

function withDepartments(seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["departments"], [{ slug: "side-project", displayName: "Side Quests" }, { slug: "field-ops", displayName: null }])
  seed?.(client)
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

const detail = { workItem: workItemNode("TSK-13"), spendUsd: 0, events: [] }
const employee = (name: string, department: string): Employee =>
  ({ name, displayName: name, department, rank: "senior", engine: "claude", model: "m", persona: "p" })

describe("the assignee picker's department sub-label", () => {
  it("shows the department's display name, else its slug in words", () => {
    render(
      <AssigneePickerContent detail={detail} employees={[employee("quest", "side-project"), employee("ops", "field-ops")]} commit={vi.fn()} onDone={vi.fn()} />,
      { wrapper: withDepartments() },
    )
    expect(screen.getByTestId("assignee-option-quest").textContent).toContain("Side Quests")
    expect(screen.getByTestId("assignee-option-ops").textContent).toContain("Field Ops")
    expect(screen.getByTestId("assignee-option-ops").textContent).not.toContain("Field-ops")
  })
})

describe("the labels picker's department sub-label", () => {
  it("shows the department's display name, else its slug in words", () => {
    const labels = [
      { id: "lbl_a", name: "Quest", color: null, department: "side-project", createdAt: "2026-12-01T00:00:00Z" },
      { id: "lbl_b", name: "Ops", color: null, department: "field-ops", createdAt: "2026-12-01T00:00:00Z" },
    ]
    render(<LabelsPickerContent detail={detail} commit={vi.fn()} />, {
      wrapper: withDepartments((client) => client.setQueryData(["labels"], labels)),
    })
    expect(screen.getByTestId("label-option-lbl_a").textContent).toContain("Side Quests")
    expect(screen.getByTestId("label-option-lbl_b").textContent).toContain("Field Ops")
  })
})
