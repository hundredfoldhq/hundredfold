import { vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, type RenderResult } from "@testing-library/react"
import { useState, type ComponentProps } from "react"
import type { TodoFilters } from "@/lib/todo-filters"
import { FilterBar } from "@/routes/todos/filter-bar"
import { TodoFilterSheet } from "@/routes/todos/todo-filter-sheet"

/* A filter surface over real state, so what one tick does shows in the chip beside it: the board's row, or the phone's sheet.
 * `latest()` is the filters as last set. */

export interface FilterHarness extends RenderResult {
  latest: () => TodoFilters
  changes: TodoFilters[]
}

type BarProps = Partial<Omit<ComponentProps<typeof FilterBar>, "filters" | "onChange">>
type SheetProps = Partial<Omit<ComponentProps<typeof TodoFilterSheet>, "filters" | "onChange">>

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

export function mountFilterBar(initial: TodoFilters = { status: "open" }, props: BarProps = {}): FilterHarness {
  const changes: TodoFilters[] = []
  let current = initial
  function Harness() {
    const [filters, setFilters] = useState(initial)
    current = filters
    return (
      <FilterBar
        filters={filters}
        onChange={(next) => { changes.push(next); current = next; setFilters(next) }}
        employees={[]}
        departments={[]}
        byName={new Map()}
        {...props}
      />
    )
  }
  const result = render(<QueryClientProvider client={client()}><Harness /></QueryClientProvider>)
  return Object.assign(result, { latest: () => current, changes })
}

export function mountFilterSheet(initial: TodoFilters = { status: "open" }, props: SheetProps = {}): FilterHarness & { onClose: ReturnType<typeof vi.fn> } {
  const changes: TodoFilters[] = []
  const onClose = vi.fn()
  let current = initial
  function Harness() {
    const [filters, setFilters] = useState(initial)
    current = filters
    return (
      <TodoFilterSheet
        filters={filters}
        onChange={(next) => { changes.push(next); current = next; setFilters(next) }}
        employees={[]}
        departments={[]}
        byName={new Map()}
        onClose={onClose}
        {...props}
      />
    )
  }
  const result = render(<QueryClientProvider client={client()}><Harness /></QueryClientProvider>)
  return Object.assign(result, { latest: () => current, changes, onClose })
}
