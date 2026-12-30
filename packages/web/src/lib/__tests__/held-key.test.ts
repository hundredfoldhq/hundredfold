import { fireEvent } from "@testing-library/react"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { guardHeldKeys } from "../held-key"

/* The app-wide guard: a held Enter or Space does nothing once focus has moved from where the key went down. */

let stop: () => void
beforeAll(() => { stop = guardHeldKeys() })
afterAll(() => stop())

const add = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.body.appendChild(document.createElement(tag))
/** Whether the key is left to do what it does: `fireEvent` answers false once something has prevented it. */
const press = (target: Element, key: string) => fireEvent.keyDown(target, { key })
const held = (target: Element, key: string) => fireEvent.keyDown(target, { key, repeat: true })

beforeEach(() => document.body.replaceChildren())

describe("guardHeldKeys", () => {
  it.each(["Enter", " "])("stops the repeats of %j once focus has moved, and hears the next fresh press", (key) => {
    const [opener, confirm] = [add("button"), add("button")]
    const heard = vi.fn()
    confirm.addEventListener("keydown", heard)

    expect(press(opener, key)).toBe(true)
    expect(held(confirm, key)).toBe(false)
    expect(heard).not.toHaveBeenCalled()

    expect(press(confirm, key)).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it("leaves a key held where it went down, and every other key", () => {
    const [one, other] = [add("button"), add("button")]
    press(one, "Enter")
    expect(held(one, "Enter")).toBe(true)
    expect(held(other, "ArrowDown")).toBe(true)
  })

  it("goes on writing where focus moved to a box, but does not send a field", () => {
    const [opener, box, field] = [add("button"), add("textarea"), add("input")]
    press(opener, "Enter")
    expect(held(box, "Enter")).toBe(true)
    expect(held(field, " ")).toBe(true)
    expect(held(field, "Enter")).toBe(false)
  })
})
