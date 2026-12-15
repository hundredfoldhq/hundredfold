import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import type { Message } from '@/lib/conversations'
import { ChatMessages } from '../chat-messages'
import { readAnchorFromDom, type ReadAnchor } from '../transcript-virtualizer'
import { installVirtualLayout } from './virtual-layout'
import type { TranscriptOpenOptions } from '../transcript-open'

/**
 * The opening settle window closes 400ms after the opening write, read off
 * `performance.now()`. A 120-row transcript renders in a few ms on a quiet host
 * and in more than 400ms on a loaded one, which ends the window before it has
 * held the row and fails these cases for a reason that is not the behaviour
 * they guard. They are about the window's work, not its length (that is
 * `transcript-open.test.tsx`), so its clock stands still here.
 */
vi.mock('../transcript-open', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../transcript-open')>()
  return {
    ...actual,
    useTranscriptOpen: (options: TranscriptOpenOptions) => actual.useTranscriptOpen({ ...options, now: () => 0 }),
  }
})

/**
 * Leaving a windowed transcript and coming back to it.
 *
 * The saved `scrollTop` is a number in the coordinates of the heights that were
 * true when the reader left. Coming back, every row above the viewport re-enters
 * at its estimate (140px for a plain message) and has not measured yet, so the
 * same number lands on other content. The rows here are NOT the estimate — they
 * run from 50 to 260px — because a test whose rows happen to match the estimate
 * restores exactly either way and proves nothing.
 */

const VIEWPORT_H = 700
const COUNT = 120
/** The opening write happens inside the first commit, so the scroller must be bound by then. */
const EAGER = { eagerBinding: true }

const messages: Message[] = Array.from({ length: COUNT }, (_, k) => ({
  id: `m${k}`,
  role: 'user' as const,
  content: `message ${k}`,
  timestamp: 1_700_000_000_000 + k * 60_000,
}))

/** Measured height, by message number: deliberately nowhere near the 140 estimate. */
type Heights = (k: number) => number
const MIXED: Heights = (k) => 50 + ((k * 73) % 211)
const LONG_ROWS: Heights = (k) => 380 + (k % 5) * 40
const SHORT_ROWS: Heights = (k) => 36 + (k % 3) * 8
/** A phone: a question is a short card, an answer runs to a screen or three. */
const PHONE: Heights = (k) => (k % 2 === 0 ? 87 : 300 + ((k * 389) % 1700))
const heightsFor = (measured: Heights) => (row: HTMLElement) => {
  const id = row.querySelector('[data-message-id]')?.getAttribute('data-message-id') ?? 'm0'
  return measured(Number(id.slice(1)))
}
const heightOf = heightsFor(MIXED)

afterEach(() => { vi.restoreAllMocks() })

interface Left { scrollTop: number; anchor: ReadAnchor | null; rowId: string; y: number }

/** Open at the bottom, read up to mid-history, and leave. */
function readAndLeave(): Left {
  const vp = installVirtualLayout(heightOf, VIEWPORT_H, undefined, EAGER)
  const view = render(<ChatMessages messages={messages} loading={false} />)
  // Reading up through the thread measures the rows the reader passes, as a real reader does.
  for (let top = vp.scrollTop(); top > 6_000; top -= 300) act(() => { vp.scrollTo(top) })
  act(() => { vp.scrollTo(6_100) })
  const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
  const rowId = vp.visibleMessageIds()[2]
  const left = { scrollTop: vp.scrollTop(), anchor: readAnchorFromDom(scroller), rowId, y: vp.offsetOf(rowId) }
  view.unmount()
  vp.release()
  return left
}

/** Reopen the transcript where the reader left it, and let the browser's scroll
 *  event arrive: it is delivered after the commit that wrote the position, never
 *  inside it, which is also when the virtualizer starts listening. */
function reopen(
  left: { scrollTop: number; anchor: ReadAnchor | null },
  withAnchor: boolean,
  measured: Heights = MIXED,
) {
  const vp = installVirtualLayout(heightsFor(measured), VIEWPORT_H, undefined, EAGER)
  const view = render(
    <ChatMessages
      messages={messages}
      loading={false}
      initialScrollTop={left.scrollTop}
      initialAnchor={withAnchor ? left.anchor ?? undefined : undefined}
    />,
  )
  act(() => { fireEvent.scroll(document.querySelector('.chat-messages-scroll')!) })
  return { vp, view }
}

describe('reopening a windowed transcript', () => {
  it('leaves a row-based anchor on the transcript, not only a number', () => {
    const left = readAndLeave()
    expect(left.anchor).not.toBeNull()
    expect(left.anchor!.key).toMatch(/^plain-m\d+$/)
  })

  it('brings the row the reader left back to the same y', () => {
    const left = readAndLeave()
    const { vp } = reopen(left, true)
    expect(vp.mountedMessageIds()).toContain(left.rowId)
    expect(Math.abs(vp.offsetOf(left.rowId) - left.y)).toBeLessThanOrEqual(4)
    vp.release()
  })

  it.each([['long rows', LONG_ROWS], ['short rows', SHORT_ROWS], ['phone rows', PHONE]] as const)(
    'holds the row when the thread is all %s, far from the estimate',
    (_name, measured) => {
      const heights = heightsFor(measured)
      const first = installVirtualLayout(heights, VIEWPORT_H, undefined, EAGER)
      const view = render(<ChatMessages messages={messages} loading={false} />)
      act(() => { first.scrollTo(Math.round(first.scrollTop() * 0.45)) })
      const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
      const rowId = first.visibleMessageIds()[1]
      const left = { scrollTop: first.scrollTop(), anchor: readAnchorFromDom(scroller), y: first.offsetOf(rowId) }
      view.unmount()
      first.release()

      const { vp } = reopen(left, true, measured)
      expect(Math.abs(vp.offsetOf(rowId) - left.y)).toBeLessThanOrEqual(4)
      vp.release()
    },
  )

  it('would not, restoring the bare scrollTop (the defect this guards)', () => {
    const left = readAndLeave()
    const { vp } = reopen(left, false)
    const drift = vp.mountedMessageIds().includes(left.rowId) ? Math.abs(vp.offsetOf(left.rowId) - left.y) : Infinity
    expect(drift).toBeGreaterThan(50)
    vp.release()
  })

  it('falls back to the number when the anchored group no longer exists', () => {
    const left = readAndLeave()
    const gone: ReadAnchor = { key: 'plain-vanished', offset: 10 }
    const bare = reopen(left, false)
    const expected = bare.vp.scrollTop()
    bare.view.unmount()
    bare.vp.release()
    const { vp } = reopen({ scrollTop: left.scrollTop, anchor: gone }, true)
    expect(vp.scrollTop()).toBe(expected)
    vp.release()
  })

  it('names a plain transcript\'s row by its message, which a windowed restore does not take', () => {
    const vp = installVirtualLayout(heightOf, VIEWPORT_H, undefined, EAGER)
    render(<ChatMessages messages={messages.slice(0, 20)} loading={false} />)
    const anchor = readAnchorFromDom(document.querySelector<HTMLElement>('.chat-messages-scroll')!)
    expect(anchor?.attribute).toBe('data-message-id')
    expect(anchor?.key).toMatch(/^m\d+$/)
    vp.release()
  })
})
