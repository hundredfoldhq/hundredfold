import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ShortcutOverlay } from '../shortcut-overlay'
import { COMMAND_CATALOG, keybindingsFor, type AvailableCommand, type CommandId } from '@/lib/commands'

/** A live command for a catalog id, with this host's keys, as the registry lists it. */
function live(id: CommandId, host: 'desktop' | 'web' = 'web'): AvailableCommand {
  const meta = COMMAND_CATALOG.find(candidate => candidate.id === id)!
  return { meta, keybindings: keybindingsFor(meta, host), run: vi.fn() }
}

const commands: AvailableCommand[] = [
  live('next-session'),
  live('prev-session'),
  live('new-chat'),
  live('toggle-sidebar'),
  live('keyboard-shortcuts'),
  live('open-todos'),
]

describe('ShortcutOverlay', () => {
  it('renders category headings', () => {
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    expect(screen.getByText('Navigation')).toBeTruthy()
    expect(screen.getByText('Actions')).toBeTruthy()
    expect(screen.getByText('Help')).toBeTruthy()
  })

  it('renders command titles', () => {
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    expect(screen.getByText('Next Session')).toBeTruthy()
    expect(screen.getByText('New Chat')).toBeTruthy()
  })

  it('renders key badges with uppercase letters', () => {
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    expect(screen.getByText('J')).toBeTruthy()
    expect(screen.getByText('K')).toBeTruthy()
    expect(screen.getByText('N')).toBeTruthy()
  })

  it('renders Ctrl for the primary modifier on Windows and Linux', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32')
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    expect(screen.getByText('Ctrl+B')).toBeTruthy()
    expect(screen.queryByText('⌘B')).toBeNull()
    vi.restoreAllMocks()
  })

  it('renders modifier symbols', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    const badges = screen.getAllByText((_, el) => el?.textContent?.includes('⌘') ?? false)
    expect(badges.length).toBeGreaterThan(0)
    vi.restoreAllMocks()
  })

  it('shows every key a command has on this host, a chord as its keys in turn', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    const row = screen.getAllByText('Keyboard Shortcuts', { selector: 'span.pt-0\\.5' })[0].parentElement!
    expect([...row.querySelectorAll('kbd')].map(kbd => kbd.textContent)).toEqual(['?', 'Ctrl+K Ctrl+S'])
    vi.restoreAllMocks()
  })

  it('shows the desktop\'s keys in the desktop app and the web\'s in a browser', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    const { unmount } = render(<ShortcutOverlay commands={[live('quick-open', 'desktop')]} onClose={vi.fn()} />)
    expect(screen.getByText('Ctrl+P')).toBeTruthy()
    unmount()
    render(<ShortcutOverlay commands={[live('quick-open', 'web')]} onClose={vi.fn()} />)
    expect(screen.getByText('Ctrl+K')).toBeTruthy()
    vi.restoreAllMocks()
  })

  it('leaves out a command with no key on this host', () => {
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    expect(screen.queryByText('Open Todos')).toBeNull()
  })

  it('has keyboard shortcuts heading', () => {
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    expect(screen.getAllByText('Keyboard Shortcuts').length).toBeGreaterThan(0)
  })

  it('has correct aria attributes', () => {
    render(<ShortcutOverlay commands={commands} onClose={vi.fn()} />)
    const el = screen.getByRole('complementary')
    expect(el).toBeTruthy()
    expect(el.getAttribute('aria-label')).toBe('Keyboard shortcuts')
  })
})
