import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FramedAppView } from '../framed-app-view'
import { FIRST_MS } from '../starting'

vi.mock('../../loader', () => ({ fetchAppSource: async () => 'export default () => null' }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('says that an app could not load when its page never came, and tries again when asked to', async () => {
  vi.useFakeTimers()
  await act(async () => void render(<FramedAppView appId="meal-prep" part="page" path="/" build="1" name="Meal prep" />))
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  act(() => void vi.advanceTimersByTime(FIRST_MS))
  expect(document.querySelector('iframe')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('Meal prep could not load')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
})
