import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimKey, claimNavigation, claimOpen, resetPerson, watchPerson } from '../person'

/** A frame can focus itself. What counts is that the person gave it the focus. */
let composer: HTMLTextAreaElement
let frame: HTMLIFrameElement
let under: boolean
let person: ReturnType<typeof watchPerson>
let grabbing: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  resetPerson()
  composer = document.body.appendChild(document.createElement('textarea'))
  frame = document.body.appendChild(document.createElement('iframe'))
  under = false
  const matches = frame.matches.bind(frame)
  vi.spyOn(frame, 'matches').mockImplementation((selector) => (selector === ':hover' ? under : matches(selector)))
  grabbing = vi.fn<() => void>()
  person = watchPerson(frame, grabbing)
  composer.focus()
})

afterEach(() => {
  person.dispose()
  document.body.replaceChildren()
  vi.useRealTimers()
})

/** As app code takes it: not through the dashboard's own `focus()` of the element. */
function takeFocus(): void {
  HTMLElement.prototype.focus.call(frame)
  vi.runAllTimers()
}

describe('a frame taking the focus', () => {
  it('hands it back when neither the pointer nor Tab gave it', () => {
    takeFocus()
    expect(document.activeElement).toBe(composer)
    expect(person.holds()).toBe(false)
  })

  it('keeps it when the pointer is over the frame', () => {
    under = true
    takeFocus()
    expect(document.activeElement).toBe(frame)
    under = false
    expect(person.holds()).toBe(true)
  })

  it('keeps it when Tab moved it there', () => {
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    takeFocus()
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
  })

  it('does not take Ctrl+Tab, which a frame can have pressed, for Tab', () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true }))
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('counts as theirs no longer once they are back in the dashboard', () => {
    under = true
    takeFocus()
    under = false
    composer.focus()
    vi.runAllTimers()
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('counts as theirs no longer after a press on something that takes no focus', () => {
    under = true
    takeFocus()
    under = false
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    vi.runAllTimers()
    expect(person.holds()).toBe(false)
  })

  it('stays theirs through a press that leaves the focus in the frame, and is not counted as taking it', () => {
    under = true
    takeFocus()
    under = false
    composer.addEventListener('mousedown', (event) => event.preventDefault())
    composer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    vi.runAllTimers()
    // Switching to another window and back.
    window.dispatchEvent(new Event('blur'))
    vi.runAllTimers()
    expect(person.holds()).toBe(true)
    expect(document.activeElement).toBe(frame)
  })

  it('keeps a focus the dashboard itself gives', () => {
    frame.focus()
    vi.runAllTimers()
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
  })

  it('does not take one arriving a moment after Tab for Tab’s', () => {
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    vi.advanceTimersByTime(100)
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('reports an app that goes on taking it while something is typed', () => {
    composer.dispatchEvent(new InputEvent('input', { bubbles: true }))
    takeFocus()
    takeFocus()
    expect(grabbing).not.toHaveBeenCalled()
    takeFocus()
    expect(grabbing).toHaveBeenCalledTimes(1)
  })

  it('counts those before the typing began', () => {
    takeFocus()
    takeFocus()
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    takeFocus()
    expect(grabbing).toHaveBeenCalledTimes(1)
  })

  it('reports one that takes it over and over with nothing typed, which would keep the typing from ever arriving', () => {
    for (let i = 0; i < 20; i += 1) takeFocus()
    expect(grabbing).not.toHaveBeenCalled()
    takeFocus()
    expect(grabbing).toHaveBeenCalledTimes(1)
  })
})

describe('a touch in the frame, which is not over it until it is a click', () => {
  it('gives the app the focus it moved as the finger landed', () => {
    takeFocus()
    expect(document.activeElement).toBe(composer)
    under = true
    expect(person.pressed()).toBe(true)
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
  })

  it('does not give it one it took at another time, or did not take', () => {
    expect(person.pressed()).toBe(false)
    expect(document.activeElement).toBe(composer)
    takeFocus()
    vi.advanceTimersByTime(1000)
    person.pressed()
    expect(document.activeElement).toBe(composer)
  })

  it('never stops the app for it, whether it taps or drags', () => {
    for (let i = 0; i < 20; i += 1) takeFocus()
    expect(document.activeElement).toBe(composer)
    under = true
    person.pressed()
    under = false
    composer.focus()
    for (let i = 0; i < 20; i += 1) takeFocus()
    person.pressed()
    composer.focus()
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    for (let i = 0; i < 6; i += 1) {
      takeFocus()
      person.pressed()
      composer.focus()
    }
    expect(grabbing).not.toHaveBeenCalled()
  })
})

describe('a press the frame reports', () => {
  it('is believed only under the pointer', () => {
    expect(person.under()).toBe(false)
    under = true
    expect(person.under()).toBe(true)
  })

  it('leaves the frame nothing once the pointer has gone', () => {
    under = true
    person.under()
    under = false
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })
})

describe('turns', () => {
  it('gives one link in five seconds, across every frame', () => {
    expect(claimOpen()).toBe(true)
    expect(claimOpen()).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(claimOpen()).toBe(true)
  })

  it('gives twenty moves of the dashboard in ten seconds', () => {
    for (let i = 0; i < 20; i += 1) expect(claimNavigation()).toBe(true)
    expect(claimNavigation()).toBe(false)
    vi.advanceTimersByTime(10_000)
    expect(claimNavigation()).toBe(true)
  })

  it('gives one changing key in five seconds, and moving keys as fast as they repeat', () => {
    expect(claimKey(true)).toBe(true)
    expect(claimKey(true)).toBe(false)
    for (let i = 0; i < 30; i += 1) expect(claimKey(false)).toBe(true)
    expect(claimKey(false)).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(claimKey(false)).toBe(true)
    expect(claimKey(true)).toBe(false)
  })
})
