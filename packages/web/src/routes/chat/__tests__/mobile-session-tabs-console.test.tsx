import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { ChatHeaderPills } from '@/components/chat/chat-tabs'
import { usePhoneStrip } from '../use-mobile-session-tabs'
import { stripLayout } from './phone-strip-support'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, getSessionMessages: () => new Promise(() => {}) } }
})

const noop = () => {}

const sessions = [
  { id: 'chat-1', title: 'Release plan', employee: 'builder' },
  { id: 'term-1', title: 'Build host', employee: null, engine: 'terminal', source: 'terminal' },
]

function NavBar() {
  const strip = usePhoneStrip({
    enabled: true,
    layout: stripLayout(['chat-1', 'term-1'], 'term-1'),
    frontId: 'term-1',
    sessions,
    subscribe: () => noop,
    connectionSeq: 0,
    onSelect: noop,
    onClose: noop,
    dropChat: noop,
  })
  return <ChatHeaderPills title="Build host" onNew={noop} onBack={noop} mobileWorkingSet={strip} />
}

describe("the phone's tab strip: a console tab", () => {
  it('wears the console glyph, as the desktop strips and the list draw it, not an employee emoji', () => {
    const { container } = render(<NavBar />)
    const tab = (id: string) => container.querySelector(`[data-mobile-session-tab="${id}"]`) ?? container.querySelectorAll('[data-mobile-session-tab]')[id === 'chat-1' ? 0 : 1]
    expect(tab('term-1')?.textContent).toContain('\u{1F5A5}️')
    expect(tab('chat-1')?.textContent).not.toContain('\u{1F5A5}️')
  })
})
