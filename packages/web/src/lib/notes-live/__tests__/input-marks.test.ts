// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { markInput } from '../input-marks'

const done: string[] = []
const link = { act: () => void done.push('act'), settle: () => void done.push('settle') }
let stop: () => void
let canvas: HTMLElement
let page: HTMLElement

const send = (target: EventTarget, type: string, init: PointerEventInit = {}) =>
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }))
/** What the link was told since the last look, once the event loop has turned. */
const told = () => {
  vi.advanceTimersByTime(1)
  return done.splice(0).join(' ')
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div class="affine-edgeless-viewport"><p></p></div><main></main>'
  canvas = document.querySelector('p')!
  page = document.querySelector('main')!
  stop = markInput(link)
  done.length = 0
})
afterEach(() => {
  stop()
  vi.useRealTimers()
})

test('on the page each event is its own action', () => {
  send(page, 'pointerdown')
  expect(told()).toBe('act settle')
})

test('on the canvas a press is one action until it is let go', () => {
  send(canvas, 'pointerdown')
  expect(told()).toBe('settle act')
  send(canvas, 'keydown')
  send(canvas, 'pointermove', { buttons: 1 })
  expect(told()).toBe('')
  send(canvas, 'pointerup')
  send(canvas, 'click')
  expect(told()).toBe('settle')
})

for (const [how, end] of [
  ['the press is taken away', () => send(canvas, 'pointercancel')],
  ['the browser drags what was pressed', () => send(canvas, 'dragstart')],
  ['the window loses the focus', () => window.dispatchEvent(new Event('blur'))],
  ['the pointer moves with nothing held', () => send(page, 'pointermove', { buttons: 0 })],
] as const) {
  test(`a press with no release ends when ${how}`, () => {
    send(canvas, 'pointerdown')
    told()
    end()
    expect(told()).toBe('settle')
  })
}
