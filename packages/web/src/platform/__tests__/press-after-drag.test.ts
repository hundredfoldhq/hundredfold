import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { restorePressAfterDrag } from "../press-after-drag"

// jsdom has no PointerEvent: this stands in with the fields the made event is read by.
class FakePointerEvent extends MouseEvent {
  pointerType: string
  pointerId: number
  constructor(type: string, init: MouseEventInit & { pointerType?: string; pointerId?: number }) {
    super(type, init)
    this.pointerType = init.pointerType ?? ""
    this.pointerId = init.pointerId ?? 0
  }
}

let stop = () => {}
let button: HTMLButtonElement
const seen = vi.fn<(event: PointerEvent) => void>()

const press = (init: MouseEventInit = { button: 0, buttons: 1 }) => fireEvent("mousedown", init)
const fireEvent = (type: string, init: MouseEventInit = {}) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  button.dispatchEvent(event)
  return event
}

beforeEach(() => {
  vi.stubGlobal("PointerEvent", FakePointerEvent)
  button = document.body.appendChild(document.createElement("button"))
  button.addEventListener("pointerdown", seen as EventListener)
  stop = restorePressAfterDrag()
})
afterEach(() => {
  stop()
  button.remove()
  seen.mockReset()
  vi.unstubAllGlobals()
})

describe("the first press after a drag", () => {
  it("is given the pointerdown that WebKit leaves out, made from its mousedown", () => {
    fireEvent("dragstart")
    press({ button: 0, buttons: 1, clientX: 12, clientY: 34 })
    expect(seen).toHaveBeenCalledOnce()
    const made = seen.mock.calls[0]![0]
    expect(made).toMatchObject({ pointerType: "mouse", pointerId: 1, clientX: 12, clientY: 34, button: 0 })
  })

  it("is the only one: the next press is left as it came", () => {
    fireEvent("dragstart")
    press()
    press()
    expect(seen).toHaveBeenCalledOnce()
  })

  it("is left alone when the engine sends its own pointerdown, as Chromium and Firefox do", () => {
    fireEvent("dragstart")
    button.dispatchEvent(new FakePointerEvent("pointerdown", { bubbles: true }))
    press()
    expect(seen).toHaveBeenCalledOnce()
  })

  it("is nothing to make up when there was no drag, or for another button", () => {
    press()
    fireEvent("dragstart")
    press({ button: 2, buttons: 2 })
    press({ button: 0, buttons: 3 })
    expect(seen).not.toHaveBeenCalled()
  })

  it("keeps the mousedown from acting when the made pointerdown is refused", () => {
    button.addEventListener("pointerdown", (event) => event.preventDefault())
    fireEvent("dragstart")
    expect(press().defaultPrevented).toBe(true)
  })
})
