import { describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useEscapeToClose } from "./use-escape-to-close"

const press = (init: KeyboardEventInit = {}, prevent = false) => {
  const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, ...init })
  if (prevent) event.preventDefault()
  window.dispatchEvent(event)
}

describe("useEscapeToClose", () => {
  it("closes the open panel on Escape", () => {
    const close = vi.fn()
    renderHook(() => useEscapeToClose(true, close))
    press()
    expect(close).toHaveBeenCalledTimes(1)
  })
  it("leaves the panel alone when a dialog inside it already handled the key", () => {
    const close = vi.fn()
    renderHook(() => useEscapeToClose(true, close))
    press({}, true)
    expect(close).not.toHaveBeenCalled()
  })
  it("ignores other keys and a closed panel", () => {
    const close = vi.fn()
    renderHook(() => useEscapeToClose(false, close))
    press()
    expect(close).not.toHaveBeenCalled()
    renderHook(() => useEscapeToClose(true, close))
    press({ key: "Enter" })
    expect(close).not.toHaveBeenCalled()
  })
})
