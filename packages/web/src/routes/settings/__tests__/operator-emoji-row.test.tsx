import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

/**
 * The operator emoji lives in gateway config, not localStorage, so the row is
 * only honest if a refused write takes the pick back with it, and if a write the
 * operator has already replaced leaves the newer pick alone.
 */

vi.mock('@/routes/settings-provider', () => ({ useSettings: () => ({ settings: {} }) }))
vi.mock('@/components/ui/emoji-picker', () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (emoji: string) => void }) => (
    <>
      <button type="button" onClick={() => onSelect('🐼')}>pick panda</button>
      <button type="button" onClick={() => onSelect('🦊')}>pick fox</button>
    </>
  ),
}))

import { OperatorEmojiRow } from '../emoji-rows'

/** A save the test settles by hand, so two of them can be in flight at once. */
function pendingSave() {
  let settle: { resolve: () => void; reject: (err: Error) => void }
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })
  return { promise, ...settle! }
}

const swatch = () => screen.getByLabelText('Choose operator emoji')

function pick(name: 'panda' | 'fox') {
  fireEvent.click(swatch())
  fireEvent.click(screen.getByText(`pick ${name}`))
}

describe('OperatorEmojiRow', () => {
  it('shows the pick while it saves, and the stored emoji again when it is refused', async () => {
    const panda = pendingSave()
    const save = vi.fn().mockReturnValue(panda.promise)
    render(<OperatorEmojiRow stored="🐙" save={save} />)

    pick('panda')
    expect(save).toHaveBeenCalledWith({ operatorEmoji: '🐼' })
    expect(swatch().textContent).toBe('🐼')

    panda.reject(new Error('gateway offline'))
    await waitFor(() => expect(swatch().textContent).toBe('🐙'))
  })

  it('leaves the newest pick alone when an older save fails after it', async () => {
    const fox = pendingSave()
    const panda = pendingSave()
    const save = vi.fn().mockReturnValueOnce(fox.promise).mockReturnValueOnce(panda.promise)
    render(<OperatorEmojiRow stored={undefined} save={save} />)

    pick('fox')
    pick('panda')
    await act(async () => {
      fox.reject(new Error('gateway offline'))
      await fox.promise.catch(() => {})
    })

    expect(swatch().textContent).toBe('🐼')
  })
})
