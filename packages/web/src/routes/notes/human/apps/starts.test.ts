import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { keepAppStart } from "../api"
import { useAppStarts, type AppStart } from "./starts"

vi.mock("../api", () => ({ keepAppStart: vi.fn(() => Promise.resolve()) }))
const kept = vi.mocked(keepAppStart)
const FREEZER = { app: "meal-prep", path: "/freezer" }

const held = (known?: AppStart[], note = "n1") =>
  renderHook(({ note, known }: { note: string; known?: AppStart[] }) => useAppStarts(note, known), { initialProps: { note, known } })

beforeEach(() => kept.mockClear())

describe("the pages of apps a reader has started", () => {
  it("has an app's first page start by itself, and any other wait for the reader's own press there", () => {
    const { result } = held([FREEZER])
    expect(result.current.starts({ app: "meal-prep", path: "/" })).toBe(true)
    expect(result.current.starts(FREEZER)).toBe(true)
    expect(result.current.starts({ app: "meal-prep", path: "/freezer/1" })).toBe(false)
    expect(result.current.starts({ app: "other", path: "/freezer" })).toBe(false)
    expect(held().result.current.starts(FREEZER)).toBe(false)
  })

  it("sends a press once, and none for what starts by itself", () => {
    const { result } = held()
    act(() => { result.current.press(FREEZER); result.current.press(FREEZER); result.current.press({ app: "meal-prep", path: "/" }) })
    expect(kept.mock.calls).toEqual([["n1", FREEZER]])
    expect(result.current.starts(FREEZER)).toBe(true)
  })

  it("starts the app all the same where the press could not be kept", async () => {
    kept.mockRejectedValueOnce(new Error("offline"))
    const { result } = held()
    await act(async () => result.current.press(FREEZER))
    expect(result.current.starts(FREEZER)).toBe(true)
  })

  it("carries no press into another note", () => {
    const { result, rerender } = held()
    act(() => result.current.press(FREEZER))
    rerender({ note: "n2", known: undefined })
    expect(result.current.starts(FREEZER)).toBe(false)
  })

  it("leaves nothing in the browser", () => {
    const { result } = held()
    act(() => result.current.press(FREEZER))
    expect([localStorage.length, sessionStorage.length]).toEqual([0, 0])
  })
})
