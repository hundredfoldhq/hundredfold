import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimNavigation, claimOpen, resetPerson, watchPerson } from '../person'

/** A frame can focus itself. What counts is that the person gave it the focus. */
let composer: HTMLTextAreaElement
let frame: HTMLIFrameElement
let under: boolean
let person: ReturnType<typeof watchPerson>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  resetPerson()
  composer = document.body.appendChild(document.createElement('textarea'))
  frame = document.body.appendChild(document.createElement('iframe'))
  under = false
  const matches = frame.matches.bind(frame)
  vi.spyOn(frame, 'matches').mockImplementation((selector) => (selector === ':hover' ? under : matches(selector)))
  person = watchPerson(frame)
  composer.focus()
})

afterEach(() => {
  person.dispose()
  document.body.replaceChildren()
  vi.useRealTimers()
})

function takeFocus(): void {
  frame.focus()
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
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(person.holds()).toBe(false)
  })
})

describe('a press the frame reports', () => {
  it('is believed only under the pointer', () => {
    expect(person.pressed()).toBe(false)
    under = true
    expect(person.pressed()).toBe(true)
  })
})

describe('turns', () => {
  it('gives one link in five seconds, across every frame', () => {
    expect(claimOpen()).toBe(true)
    expect(claimOpen()).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(claimOpen()).toBe(true)
  })

  it('gives twenty moves in ten seconds', () => {
    for (let i = 0; i < 20; i += 1) expect(claimNavigation()).toBe(true)
    expect(claimNavigation()).toBe(false)
    vi.advanceTimersByTime(10_000)
    expect(claimNavigation()).toBe(true)
  })
})
