import { afterEach, describe, expect, it, vi } from "vitest"
import { installAndroidBack, type AndroidBackHandlers } from "../android-back"

function handlers(overrides: Partial<AndroidBackHandlers> = {}) {
  return {
    start: vi.fn(() => true),
    progress: vi.fn(),
    cancel: vi.fn(),
    commit: vi.fn(() => true),
    ...overrides,
  }
}

const page = () => window.__HUNDREDFOLD_BACK__!

describe("installAndroidBack", () => {
  afterEach(() => { delete window.__HUNDREDFOLD_BACK__ })

  it("passes a gesture through to the handlers", () => {
    const fake = handlers()
    installAndroidBack(fake)

    expect(page().start("right")).toBe(true)
    page().progress(0.5, 120)
    page().cancel()

    expect(fake.start).toHaveBeenCalledWith("right")
    expect(fake.progress).toHaveBeenCalledWith(0.5, 120)
    expect(fake.cancel).toHaveBeenCalledTimes(1)
  })

  it("answers a commit with what the handlers answer", () => {
    const answers = [true, false]
    installAndroidBack(handlers({ commit: () => answers.shift()! }))

    expect(page().commit()).toBe(true)
    expect(page().commit()).toBe(false)
  })

  it("drops progress and cancel that arrive after the gesture ended", () => {
    const fake = handlers()
    installAndroidBack(fake)

    page().start("left")
    page().commit()
    page().progress(1, 300)
    page().cancel()
    page().start("left")
    page().cancel()
    page().progress(0.2, 30)
    page().cancel()

    expect(fake.progress).not.toHaveBeenCalled()
    expect(fake.cancel).toHaveBeenCalledTimes(1)
  })

  it("sends no progress when there is nothing to slide, and still asks on Back", () => {
    const fake = handlers({ start: vi.fn(() => false) })
    installAndroidBack(fake)

    expect(page().start("left")).toBe(false)
    page().progress(0.5, 100)
    page().cancel()

    expect(fake.progress).not.toHaveBeenCalled()
    expect(fake.cancel).not.toHaveBeenCalled()
    expect(page().commit()).toBe(true)
  })

  it("cancels a gesture under way when the handlers are taken away", () => {
    const fake = handlers()
    const remove = installAndroidBack(fake)
    page().start("left")

    remove()

    expect(fake.cancel).toHaveBeenCalledTimes(1)
  })

  it("cancels a gesture under way when other handlers replace them, once", () => {
    const first = handlers()
    const removeFirst = installAndroidBack(first)
    page().start("left")
    const second = handlers()

    installAndroidBack(second)
    removeFirst()

    expect(first.cancel).toHaveBeenCalledTimes(1)
    expect(second.cancel).not.toHaveBeenCalled()
  })

  it("takes the global away again", () => {
    const remove = installAndroidBack(handlers())
    remove()

    expect("__HUNDREDFOLD_BACK__" in window).toBe(false)
  })

  it("leaves a later install in place when an earlier one is removed", () => {
    const removeFirst = installAndroidBack(handlers())
    const second = handlers()
    installAndroidBack(second)
    removeFirst()

    page().commit()

    expect(second.commit).toHaveBeenCalledTimes(1)
  })
})
