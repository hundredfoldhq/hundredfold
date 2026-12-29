import { act, renderHook } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useListSelection } from "../use-list-selection"

interface Lists { query: string; commands: string[]; results: string[] }

function setup(initial: Lists) {
  const seen: number[] = []
  const hook = renderHook(({ query, commands, results }: Lists) => {
    const selection = useListSelection(query, commands, results)
    seen.push(selection[0])
    return selection
  }, { initialProps: initial })
  return { ...hook, seen, pick: (index: number) => act(() => hook.result.current[1](index)), at: () => hook.result.current[0] }
}

describe("the selection over the commands and the results", () => {
  it("starts at the top, and again at the top for each query, in the very first render of it", () => {
    const view = setup({ query: "match", commands: [], results: ["a", "b"] })
    view.pick(1)
    expect(view.at()).toBe(1)
    view.seen.length = 0
    view.rerender({ query: "assign", commands: ["todo-assign"], results: ["a", "b"] })
    expect(new Set(view.seen)).toEqual(new Set([0]))
  })

  it("forgets a pick once its query is left, so the same words typed again start at the top", () => {
    const close = { query: "close", commands: ["close-tab", "close-all-tabs"], results: ["a"] }
    const view = setup(close)
    view.pick(1)
    view.rerender({ query: "", commands: [], results: [] })
    view.rerender(close)
    expect(view.at()).toBe(0)
  })

  it("stays on a picked command when results land under it", () => {
    const view = setup({ query: "tab", commands: ["close-tab", "new-tab"], results: [] })
    view.pick(1)
    view.rerender({ query: "tab", commands: ["close-tab", "new-tab"], results: ["a"] })
    expect(view.at()).toBe(1)
  })

  it("follows a picked result to its new place, and gives way to the first result, never a command", () => {
    const view = setup({ query: "tab", commands: ["close-tab"], results: ["a", "b"] })
    view.pick(2)
    view.rerender({ query: "tab", commands: ["close-tab"], results: ["b", "c"] })
    expect(view.at()).toBe(1)
    view.rerender({ query: "tab", commands: ["close-tab"], results: ["x", "y"] })
    expect(view.at()).toBe(1)
  })

  it("falls back to the top when there is no result left, and ignores a pick outside the lists", () => {
    const view = setup({ query: "tab", commands: ["close-tab"], results: ["a"] })
    view.pick(1)
    view.rerender({ query: "tab", commands: ["close-tab"], results: [] })
    expect(view.at()).toBe(0)
    view.pick(7)
    expect(view.at()).toBe(0)
  })
})
