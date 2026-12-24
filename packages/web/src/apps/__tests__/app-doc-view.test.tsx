import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TabHostContext } from '@/components/shell/tabs/tab-state'
import AppDocView from '../app-doc-view'

vi.mock('../app-view', () => ({ AppView: () => <button type="button">In the app</button> }))

function draw(focusedTabId: string) {
  const show = vi.fn()
  render(
    <TabHostContext.Provider value={{ focusedTabId, setTabState: vi.fn(), show }}>
      <AppDocView tabId="apps:shopping:2" />
    </TabHostContext.Provider>,
  )
  return show
}

const pressed = () => screen.getByRole('button', { name: 'In the app' })

describe('an app tab pressed in while another is in front', () => {
  it('comes in front on the press, before what was pressed asks to navigate', () => {
    const show = draw('apps:shopping')
    fireEvent.pointerDown(pressed(), { button: 0 })
    expect(show).toHaveBeenCalledWith('apps:shopping:2')
  })

  it('comes in front on Enter', () => {
    const show = draw('apps:shopping')
    fireEvent.keyDown(pressed(), { key: 'Enter' })
    expect(show).toHaveBeenCalledWith('apps:shopping:2')
  })

  it('stays behind on a right press or another key', () => {
    const behind = draw('apps:shopping')
    fireEvent.pointerDown(pressed(), { button: 2 })
    fireEvent.keyDown(pressed(), { key: 'Tab' })
    expect(behind).not.toHaveBeenCalled()
  })

  it('does nothing when it is the tab in front', () => {
    const show = draw('apps:shopping:2')
    fireEvent.pointerDown(pressed(), { button: 0 })
    expect(show).not.toHaveBeenCalled()
  })
})
