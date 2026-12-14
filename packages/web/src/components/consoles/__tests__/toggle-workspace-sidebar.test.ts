import { describe, expect, it, vi, type Mock } from 'vitest'
import { CHATS_SECTION, CONSOLES_SECTION, type ShellSection } from '@/components/shell/shell-section'
import { toggleWorkspaceSidebar } from '@/routes/chat/use-workspace-section'

// The workspace's sidebar toggle (the rail's top button, and the toggle-chat-list shortcuts ⌘\ and ⌘⌥S): it folds
// the sidebar the section shows: a page is no section, so it folds the sidebar that was showing, not Chats' own.

function section(name: string, consolesOpen = true): ShellSection & { pick: Mock<(section: string) => void>; setConsolesOpen: Mock<(open: boolean) => void> } {
  return { section: name, pick: vi.fn<(section: string) => void>(), addressOf: (href) => href, consolesOpen, setConsolesOpen: vi.fn<(open: boolean) => void>() }
}

describe('toggleWorkspaceSidebar', () => {
  it('folds and unfolds the consoles list in Consoles, leaving the section where it is', () => {
    const toggleChats = vi.fn()
    const open = section(CONSOLES_SECTION, true)
    toggleWorkspaceSidebar(open, toggleChats)
    expect(open.setConsolesOpen).toHaveBeenCalledWith(false)
    const folded = section(CONSOLES_SECTION, false)
    toggleWorkspaceSidebar(folded, toggleChats)
    expect(folded.setConsolesOpen).toHaveBeenCalledWith(true)
    expect(open.pick).not.toHaveBeenCalled()
    expect(folded.pick).not.toHaveBeenCalled()
    expect(toggleChats).not.toHaveBeenCalled()
  })

  it('toggles the chat list in Chats', () => {
    const toggleChats = vi.fn()
    const chats = section(CHATS_SECTION)
    toggleWorkspaceSidebar(chats, toggleChats)
    expect(toggleChats).toHaveBeenCalledTimes(1)
    expect(chats.pick).not.toHaveBeenCalled()
  })

  it('never picks a section: a fold is not a section change', () => {
    const toggleChats = vi.fn()
    for (const name of [CHATS_SECTION, CONSOLES_SECTION]) {
      const shell = section(name)
      toggleWorkspaceSidebar(shell, toggleChats)
      expect(shell.pick).not.toHaveBeenCalled()
    }
  })
})
