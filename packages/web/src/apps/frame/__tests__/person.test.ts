import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimKey, claimNavigation, claimOpen, resetPerson, watchPerson } from '../person'

/** A frame can focus itself. What counts is that the person gave it the focus. */
let composer: HTMLTextAreaElement
let frame: HTMLIFrameElement
let person: ReturnType<typeof watchPerson>
let grabbing: ReturnType<typeof vi.fn<() => void>>
let refocus: ReturnType<typeof vi.fn<() => void>>
let ask: ReturnType<typeof vi.fn<() => void>>
const say = vi.fn<(whose: string) => void>()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  resetPerson()
  composer = document.body.appendChild(document.createElement('textarea'))
  frame = document.body.appendChild(document.createElement('iframe'))
  grabbing = vi.fn<() => void>()
  refocus = vi.fn<() => void>()
  ask = vi.fn<() => void>()
  say.mockClear()
  person = watchPerson(frame, { grabbing, refocus, ask })
  person.hears(say)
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

/** As the person gives it, by a press: it is reported, and the focus comes with it. */
function pressIn(): void {
  person.press()
  takeFocus()
}

describe('a frame taking the focus', () => {
  it('hands it back when neither a press nor Tab gave it', () => {
    takeFocus()
    expect(document.activeElement).toBe(composer)
    expect(person.holds()).toBe(false)
  })

  it('hands it back with the pointer over the frame', () => {
    const matches = frame.matches.bind(frame)
    vi.spyOn(frame, 'matches').mockImplementation((selector) => selector === ':hover' || matches(selector))
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('keeps it after a press in the frame, whichever is heard of first', () => {
    pressIn()
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
    composer.focus()
    HTMLElement.prototype.focus.call(frame)
    person.press()
    vi.runAllTimers()
    expect(person.holds()).toBe(true)
  })

  it('is asked for it as soon as it says it has the keyboard, and soon if it never does', () => {
    HTMLElement.prototype.focus.call(frame)
    vi.advanceTimersByTime(1)
    expect(document.activeElement).toBe(frame)
    person.came()
    expect(document.activeElement).toBe(composer)
    HTMLElement.prototype.focus.call(frame)
    vi.advanceTimersByTime(40)
    expect(document.activeElement).toBe(composer)
  })

  it('is given none for a press long before, or before the person was back in the dashboard', () => {
    person.press()
    vi.advanceTimersByTime(1000)
    takeFocus()
    expect(document.activeElement).toBe(composer)
    person.press()
    composer.blur()
    composer.focus()
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('keeps it when Tab moved it there, and not when Tab moved it in the dashboard', () => {
    const tab = () => composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    tab()
    takeFocus()
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
    const next = document.body.appendChild(document.createElement('input'))
    composer.focus()
    tab()
    next.focus()
    takeFocus()
    expect(document.activeElement).toBe(next)
  })

  it('does not take a Tab that was used for something else for one that moved it', () => {
    composer.addEventListener('keydown', (event) => event.preventDefault())
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('hears of Tab still once another frame is gone', () => {
    watchPerson(document.body.appendChild(document.createElement('iframe')), { grabbing, refocus, ask }).dispose()
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    takeFocus()
    expect(document.activeElement).toBe(frame)
  })

  it('does not take Ctrl+Tab, which a frame can have pressed, for Tab', () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true }))
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('counts as theirs no longer once they are back in the dashboard', () => {
    pressIn()
    composer.focus()
    vi.runAllTimers()
    takeFocus()
    expect(document.activeElement).toBe(composer)
  })

  it('counts as theirs no longer after a press on something that takes no focus', () => {
    pressIn()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    vi.runAllTimers()
    expect(person.holds()).toBe(false)
  })

  it('stays theirs through a press that leaves the focus in the frame, and is not counted as taking it', () => {
    pressIn()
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
    expect(refocus).toHaveBeenCalledTimes(1)
  })

  it('does not take one arriving a moment after Tab for Tab’s', () => {
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    vi.advanceTimersByTime(300)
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

it('does not hear a late answer about a frame inside an app, which has been decided', () => {
  takeFocus()
  const next = document.body.appendChild(document.createElement('input'))
  next.focus()
  person.inner()
  expect(ask).toHaveBeenCalled()
  expect(document.activeElement).toBe(next)
  expect(grabbing).not.toHaveBeenCalled()
})

describe('a press reported after the focus it moved', () => {
  it('gives the app the focus it was refused', () => {
    takeFocus()
    expect(document.activeElement).toBe(composer)
    person.press()
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
    expect(refocus).toHaveBeenCalledTimes(1)
  })

  it('does not give it one it took at another time, or did not take', () => {
    person.press()
    expect(document.activeElement).toBe(composer)
    vi.advanceTimersByTime(1000)
    takeFocus()
    vi.advanceTimersByTime(1000)
    person.press()
    expect(document.activeElement).toBe(composer)
  })

  it('does not give it one the person has since gone back from', () => {
    takeFocus()
    composer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    vi.advanceTimersByTime(300)
    person.press()
    expect(document.activeElement).toBe(composer)
  })

  it('counts as the person using the app, with the focus on its way', () => {
    person.press()
    expect(person.holds()).toBe(true)
    composer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    vi.runAllTimers()
    expect(person.holds()).toBe(false)
  })

  it('never stops the app for it', () => {
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    for (let i = 0; i < 6; i += 1) {
      takeFocus()
      person.press()
      composer.focus()
    }
    expect(grabbing).not.toHaveBeenCalled()
  })
})

describe('the keyboard going from one app to another', () => {
  let other: HTMLIFrameElement
  let second: ReturnType<typeof watchPerson>
  const stopped = vi.fn()
  const askOther = vi.fn()

  beforeEach(() => {
    stopped.mockClear()
    askOther.mockClear()
    for (const each of [frame, document.body.appendChild(document.createElement('iframe'))]) each.setAttribute('data-app-frame', '')
    other = document.body.lastElementChild as HTMLIFrameElement
    second = watchPerson(other, { grabbing: stopped, refocus: vi.fn(), ask: askOther })
    pressIn()
    person.came()
  })
  afterEach(() => second.dispose())

  /** The other has it, and each says so. In WebKit the document goes on naming the first. */
  function goes(how: 'left' | 'tabbed' = 'left', named = true): void {
    if (named) HTMLElement.prototype.focus.call(other)
    second.came()
    person[how]()
    vi.runAllTimers()
  }

  it.each([['as the document says', true], ['in WebKit', false]])('goes back when the other took it, %s, and that one is stopped for the third', (_where, named) => {
    for (const times of [0, 0, 1]) {
      goes('left', named)
      expect(document.activeElement).toBe(frame)
      expect(person.holds()).toBe(true)
      expect(stopped).toHaveBeenCalledTimes(times)
      second.left()
      person.came()
    }
    expect(refocus).toHaveBeenCalledTimes(3)
    expect(grabbing).not.toHaveBeenCalled()
  })

  it('is given back by way of this window', () => {
    const [ours, theirs] = [vi.spyOn(window, 'focus').mockImplementation(() => {}), vi.spyOn(frame, 'blur')]
    goes('left', false)
    expect(document.activeElement).toBe(frame)
    const order = [ours, theirs, refocus].map((each) => each.mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a! - b!))
    expect(ours).toHaveBeenCalledTimes(1)
    ours.mockRestore()
  })

  it('is given to an app that the document still names, by way of this window', () => {
    second.press()
    goes('left', false)
    expect(second.holds()).toBe(true)
    expect(document.activeElement).toBe(frame)
    const [ours, theirs] = [vi.spyOn(window, 'focus').mockImplementation(() => {}), vi.spyOn(frame, 'blur')]
    frame.focus()
    expect(ours).toHaveBeenCalledTimes(1)
    expect(theirs).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(frame)
    person.came()
    frame.focus()
    expect(ours).toHaveBeenCalledTimes(1)
    ours.mockRestore()
  })

  it('goes straight to the app it is given to, whenever the one before says that it has lost it', () => {
    const ours = vi.spyOn(window, 'focus').mockImplementation(() => {})
    other.focus()
    vi.runAllTimers()
    second.came()
    vi.runAllTimers()
    person.left()
    vi.runAllTimers()
    expect(ours).not.toHaveBeenCalled()
    expect(second.holds()).toBe(true)
    for (let times = 0; times < 3; times += 1) {
      second.left()
      person.came()
      vi.runAllTimers()
    }
    expect(second.holds()).toBe(true)
    expect(grabbing).toHaveBeenCalledTimes(1)
    ours.mockRestore()
  })

  it('stays with the other after a press in it, or Tab', () => {
    second.press()
    goes()
    expect(second.holds()).toBe(true)
    HTMLElement.prototype.focus.call(frame)
    person.came()
    second.tabbed()
    vi.runAllTimers()
    expect(person.holds()).toBe(true)
  })

  it('goes to none by the Tab it says it was left by, when a press in another moved it, or back to the same one', () => {
    second.press()
    person.tabbed()
    HTMLElement.prototype.focus.call(other)
    second.came()
    expect(second.holds()).toBe(true)
    second.tabbed()
    second.came()
    HTMLElement.prototype.focus.call(composer)
    vi.runAllTimers()
    HTMLElement.prototype.focus.call(other)
    vi.runAllTimers()
    expect(document.activeElement).toBe(composer)
  })

  it.each([['before', true], ['after', false]])('goes to the one pressed in, when the other had it back %s the press was heard of', (_when, back) => {
    vi.advanceTimersByTime(1000)
    const again = () => {
      person.left()
      person.came()
    }
    if (back) again()
    second.press()
    if (!back) again()
    vi.runAllTimers()
    expect(document.activeElement).toBe(other)
    expect(second.holds()).toBe(true)
    expect(person.holds()).toBe(false)
  })

  it('goes where the dashboard gives it, just after a press in another too, and that is not undone', () => {
    person.left()
    second.press()
    HTMLElement.prototype.focus.call(other)
    second.came()
    vi.runAllTimers()
    expect(second.holds()).toBe(true)
    frame.focus()
    second.left()
    person.came()
    vi.runAllTimers()
    expect(document.activeElement).toBe(frame)
    expect(person.holds()).toBe(true)
    expect(second.holds()).toBe(false)
  })

  it('goes on by Tab from an app that was not the last pressed in', () => {
    second.press()
    goes()
    second.tabbed()
    HTMLElement.prototype.focus.call(frame)
    person.came()
    vi.advanceTimersByTime(1000)
    person.tabbed()
    HTMLElement.prototype.focus.call(other)
    second.came()
    vi.runAllTimers()
    expect(second.holds()).toBe(true)
  })

  it('has every other app asked when it goes unsaid, and comes back from a frame inside one', () => {
    for (const each of [ask, askOther]) each.mockClear()
    person.left()
    expect(ask).not.toHaveBeenCalled()
    expect(askOther).toHaveBeenCalledTimes(1)
    second.inner()
    expect(refocus).toHaveBeenCalledTimes(1)
    second.inner()
    expect(refocus).toHaveBeenCalledTimes(1)
    for (const times of [0, 1]) {
      person.left()
      second.inner()
      expect(stopped).toHaveBeenCalledTimes(times)
    }
  })

  it('does not soon stop an app for a frame inside it that the person may have pressed in', () => {
    for (let i = 0; i < 20; i += 1) {
      person.left()
      second.innerUsed()
    }
    expect(stopped).not.toHaveBeenCalled()
    person.left()
    second.innerUsed()
    expect(stopped).toHaveBeenCalledTimes(1)
  })

  it('is nobody’s to answer for when it goes to another window', () => {
    person.left()
    vi.runAllTimers()
    expect(person.holds()).toBe(true)
  })
})

describe('what a frame is told of whose the keyboard is', () => {
  const last = (of = say) => of.mock.lastCall?.[0]
  const tab = (on: Element) => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))

  it('is that the person is elsewhere while they are in a field of the dashboard', () => {
    expect(last()).toBe('elsewhere')
    const button = document.body.appendChild(document.createElement('button'))
    button.focus()
    expect(last()).toBe('here')
    composer.focus()
    expect(last()).toBe('elsewhere')
    composer.blur()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    vi.runAllTimers()
    expect(last()).toBe('here')
  })

  it('is so still when the frame takes the focus, and no longer once the person gives it', () => {
    takeFocus()
    expect(last()).toBe('elsewhere')
    pressIn()
    expect(last()).toBe('here')
    composer.focus()
    frame.focus()
    expect(last()).toBe('here')
  })

  it('is so no longer once the field is gone', () => {
    composer.remove()
    person.hears(say)
    expect(last()).toBe('here')
  })

  it('is said before the keys that follow Tab, and again if it went somewhere else', () => {
    tab(composer)
    expect(last()).toBe('here')
    vi.advanceTimersByTime(300)
    expect(last()).toBe('elsewhere')
  })

  it('is that they are elsewhere still after a Tab that was used for something else', () => {
    composer.addEventListener('keydown', (event) => event.preventDefault())
    tab(composer)
    vi.advanceTimersByTime(1)
    expect(last()).toBe('elsewhere')
  })

  it('is so for an app that opens while they are in a field', () => {
    person.dispose()
    resetPerson()
    composer.blur()
    composer.focus()
    const opened = watchPerson(document.body.appendChild(document.createElement('iframe')), { grabbing, refocus, ask })
    opened.hears(say)
    expect(last()).toBe('elsewhere')
    opened.dispose()
  })

  it('is said to a page that starts', () => {
    say.mockClear()
    person.hears(say)
    expect(say.mock.calls).toEqual([['elsewhere']])
  })

  it('is that they are elsewhere while they use another app, until Tab or its end', () => {
    const sayOther = vi.fn<(whose: string) => void>()
    const other = document.body.appendChild(document.createElement('iframe'))
    for (const each of [frame, other]) each.setAttribute('data-app-frame', '')
    const second = watchPerson(other, { grabbing, refocus, ask })
    second.hears(sayOther)
    pressIn()
    expect([last(), last(sayOther)]).toEqual(['here', 'elsewhere'])
    person.tabbed()
    expect([last(), last(sayOther)]).toEqual(['here', 'here'])
    vi.runAllTimers()
    expect(last(sayOther)).toBe('elsewhere')
    composer.focus()
    sayOther.mockClear()
    person.tabbed()
    expect(last(sayOther)).toBeUndefined()
    pressIn()
    person.dispose()
    expect(last(sayOther)).toBe('here')
    second.dispose()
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
