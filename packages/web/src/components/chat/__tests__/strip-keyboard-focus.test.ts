import { afterEach, describe, expect, it } from 'vitest'
import { handKeyboardOn, keyboardOnTabStrip } from '../strip-keyboard-focus'

afterEach(() => { document.body.replaceChildren() })

function button() {
  const node = document.createElement('button')
  document.body.append(node)
  return node
}

describe('keyboardOnTabStrip', () => {
  it('is false for the body, a plain control and nothing', () => {
    expect(keyboardOnTabStrip(null)).toBe(false)
    expect(keyboardOnTabStrip(document.body)).toBe(false)
    expect(keyboardOnTabStrip(button())).toBe(false)
  })

  it('holds for the control the strip handed the keyboard to, while it keeps it', () => {
    const handed = button()
    const other = button()
    handKeyboardOn(handed)
    expect(document.activeElement).toBe(handed)
    expect(keyboardOnTabStrip(document.activeElement)).toBe(true)
    expect(keyboardOnTabStrip(other)).toBe(false)
    other.focus()
    expect(keyboardOnTabStrip(handed)).toBe(false)
  })

  it('names the latest control only', () => {
    const first = button()
    const second = button()
    handKeyboardOn(first)
    handKeyboardOn(second)
    expect(keyboardOnTabStrip(first)).toBe(false)
    expect(keyboardOnTabStrip(second)).toBe(true)
  })

  it('is not handed a control that cannot take the focus, or one that has left the page', () => {
    const fieldset = document.createElement('fieldset')
    fieldset.disabled = true
    const inside = document.createElement('input')
    fieldset.append(inside)
    document.body.append(fieldset)
    handKeyboardOn(inside)
    expect(keyboardOnTabStrip(inside)).toBe(false)
    const gone = button()
    handKeyboardOn(gone)
    gone.remove()
    expect(keyboardOnTabStrip(gone)).toBe(false)
  })
})
