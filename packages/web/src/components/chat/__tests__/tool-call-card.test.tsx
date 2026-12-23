import "@/test/preload-dialogs"
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ChatMessages } from '../chat-messages'
import type { OpenSubagentCard } from '../tool-group'
import type { Message } from '@/lib/conversations'
import { api } from '@/lib/api'
import { FileLinkSessionContext } from '../file-link-session-context'
import { FileOpenContext, ViewTabOpenContext, type OpenFile, type OpenViewTab } from '../file-open-context'
import type { ReactElement } from 'react'
import { ToolCallCard } from '../tool-call-card'
import { toolDetailFromWire } from '@/lib/tool-summary'
import { installGatewayTransport } from '@/lib/gateway-transport'

// Every path opens here: whether one does is file-link-reachability.test.tsx's to say.
vi.mock("@/lib/file-reachability", () => ({ useFileReachable: (path: string | null) => path !== null }))

/** The tool chip's card: what the call was about at a glance, and its input and result once opened. */

function renderChat(messages: Message[], onOpenSubagent?: OpenSubagentCard, loading = false) {
  return render(
    <MemoryRouter>
      <ChatMessages messages={messages} loading={loading} onOpenSubagent={onOpenSubagent} />
    </MemoryRouter>,
  )
}

const answer: Message = { id: 'answer', role: 'assistant', content: 'Done.', timestamp: 200 }

function toolRow(id: string, toolCall: string, tool: Record<string, unknown> | undefined, content = `Used ${toolCall}`, extra: Record<string, unknown> = {}): Message {
  return { id, role: 'assistant', content, timestamp: 100, toolCall, meta: { ...(tool ? { tool } : {}), ...extra } }
}

/** The work starts folded behind the answer, and its tool group behind a pill. */
function openGroup(count = 1) {
  fireEvent.click(screen.getByRole('button', { name: /show the work/i }))
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${count} tools?$`, 'i') }))
}

describe('a tool call with detail', () => {
  it('shows what a Bash call ran on its chip and the command and result once opened', () => {
    renderChat([toolRow('t1', 'Bash', { input: { command: 'ls -la', description: 'list files' }, output: 'a.txt\nb.txt' }), answer])
    openGroup()

    expect(screen.getByTestId('tool-summary').textContent).toBe('ls -la')
    expect(screen.queryByTestId('tool-call-card')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /show the bash call/i }))
    const card = screen.getByTestId('tool-call-card')
    expect(within(card).getByTestId('tool-input-command').textContent).toContain('$ ls -la')
    expect(within(card).getByText('list files')).toBeTruthy()
    expect(within(card).getByTestId('tool-output').textContent).toContain('a.txt')

    fireEvent.click(screen.getByRole('button', { name: /hide the bash call/i }))
    expect(screen.queryByTestId('tool-call-card')).toBeNull()
  })

  it('draws an Edit as a diff under its file, marking only the lines that changed', () => {
    renderChat([toolRow('t1', 'Edit', { input: { file_path: '/src/a.ts', old_string: 'const a = 1\nexport { a }', new_string: 'const a = 2\nexport { a }' } }), answer])
    openGroup()
    expect(screen.getByTestId('tool-summary').textContent).toBe('/src/a.ts')
    fireEvent.click(screen.getByRole('button', { name: /show the edit call/i }))
    const card = screen.getByTestId('tool-call-card')
    expect(within(card).getByText('/src/a.ts')).toBeTruthy()
    expect(within(card).getByText('+1')).toBeTruthy()
    expect(within(card).getByText('−1')).toBeTruthy()
    const diff = screen.getByTestId('tool-input-diff')
    const row = (sign: string) => diff.querySelector(`[data-diff="${sign}"] > span:last-child`)?.textContent
    expect(row('-')).toBe('removed: const a = 1')
    expect(row('+')).toBe('added: const a = 2')
    expect(row(' ')).toBe('export { a }')
    expect(screen.queryByText('No output')).toBeNull()
  })

  it("draws an edit whose result is numbered hunks from that result, numbered as the file is, and does not repeat it", () => {
    const patch = '@@ -20,3 +20,3 @@\n before\n-const a = 1\n+const a = 2\n after'
    renderChat([toolRow('t1', 'Edit', { input: { file_path: '/src/a.ts', old_string: 'const a = 1', new_string: 'const a = 2' }, output: patch }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the edit call/i }))
    const diff = screen.getByTestId('tool-input-diff')
    const numbers = [...diff.querySelectorAll('[data-testid="tool-diff-line-number"]')].map((cell) => cell.textContent)
    expect(numbers).toEqual(['20', '21', '21', '22'])
    expect(diff.querySelector('[data-diff=" "] > span:last-child')?.textContent).toBe('before')
    expect(screen.queryByTestId('tool-output')).toBeNull()
  })

  it('numbers a read line by line, with a gutter that keeps a two-digit number on one line', () => {
    const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')
    renderChat([toolRow('t1', 'Read', { input: { file_path: '/src/a.ts' }, output: body }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the read call/i }))
    const cells = screen.getAllByTestId('tool-line-number')
    expect(cells.map((cell) => cell.textContent)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)))
    expect(cells[0].className).toContain('whitespace-nowrap')
    expect(cells[0].style.width).toBe('calc(2ch + 0.75rem)')
  })

  it('leaves an edit unnumbered when its result is not a patch', () => {
    renderChat([toolRow('t1', 'Edit', { input: { file_path: '/src/a.ts', old_string: 'x', new_string: 'y' } }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the edit call/i }))
    expect(screen.queryAllByTestId('tool-diff-line-number')).toHaveLength(0)
  })

  it("does not repeat an edit tool's success message under its diff", () => {
    renderChat([toolRow('t1', 'edit', { input: { filePath: '/a', oldString: 'x', newString: 'y' }, output: 'Edit applied successfully.' }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the edit call/i }))
    expect(screen.queryByTestId('tool-output')).toBeNull()
  })

  it('numbers the lines a Read returned from where it started, under the file it read', () => {
    renderChat([toolRow('t1', 'Read', { input: { file_path: '/src/a.ts', offset: 10 }, output: 'one\ntwo' }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the read call/i }))
    const out = screen.getByTestId('tool-output')
    expect(within(out).getByText('/src/a.ts')).toBeTruthy()
    expect(within(out).getByText('10')).toBeTruthy()
    expect(within(out).getByText('11')).toBeTruthy()
    expect(screen.queryByTestId('tool-input')).toBeNull()
  })

  it('titles an MCP call by its server and tool, lists its arguments and lays out a JSON result', () => {
    renderChat([toolRow('t1', 'mcp__hundredfold__get_work_item', { input: { id: 'TASK-1' }, output: '{"ok":true}' }), answer])
    openGroup()
    expect(screen.getByText('hundredfold › get_work_item')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /show the mcp__hundredfold__get_work_item call/i }))
    expect(within(screen.getByTestId('tool-input-fields')).getByText('id')).toBeTruthy()
    expect(screen.getByTestId('tool-input-id').textContent).toBe('TASK-1')
    expect(within(screen.getByTestId('tool-output')).getByText('JSON')).toBeTruthy()
    expect(screen.getByTestId('tool-output-text').textContent).toContain('"ok": true')
  })

  it('marks a failed call and labels its text as the error', () => {
    renderChat([toolRow('t1', 'Read', { input: { file_path: '/nope' }, output: 'File does not exist.', isError: true }), answer])
    openGroup()
    expect(screen.getByLabelText('Failed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /show the read call/i }))
    expect(screen.getByText('Error')).toBeTruthy()
  })

  it("names a chip's state in the name of the button that opens it", () => {
    renderChat([
      toolRow('t1', 'Read', { input: { file_path: '/nope' }, output: 'File does not exist.', isError: true }),
      toolRow('t2', 'Bash', { input: { command: 'ls' }, output: 'a.txt' }),
      answer,
    ])
    openGroup(2)
    expect(screen.getByRole('button', { name: "Show the Read call's input and result, Failed" })).toBeTruthy()
    expect(screen.getByRole('button', { name: "Show the Bash call's input and result, Done" })).toBeTruthy()
  })

  it('names a running chip Running in the name of its button', () => {
    renderChat([
      { id: 'u', role: 'user', content: 'go', timestamp: 50 },
      toolRow('t1', 'Bash', { input: { command: 'sleep 30' } }, 'Using Bash'),
    ], undefined, true)
    fireEvent.click(screen.getByRole('button', { name: /1 tool running/i }))
    expect(screen.getByRole('button', { name: "Show the Bash call's input and result, Running" })).toBeTruthy()
  })

  it('shows a running call with its input and no result yet', () => {
    renderChat([
      { id: 'u', role: 'user', content: 'go', timestamp: 50 },
      toolRow('t1', 'Bash', { input: { command: 'sleep 30' } }, 'Using Bash'),
    ], undefined, true)
    fireEvent.click(screen.getByRole('button', { name: /1 tool running/i }))
    expect(screen.getByLabelText('Running')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /show the bash call/i }))
    expect(screen.getByText('Running…')).toBeTruthy()
  })

  it('says Running, not No output, for an unfinished call that is not the newest one', () => {
    renderChat([
      { id: 'u', role: 'user', content: 'go', timestamp: 50 },
      toolRow('t1', 'Bash', { input: { command: 'sleep 30; echo A' } }, 'Using Bash'),
      toolRow('t2', 'Bash', { input: { command: 'sleep 30; echo B' } }, 'Using Bash'),
    ], undefined, true)
    fireEvent.click(screen.getByRole('button', { name: /2 tools running/i }))
    expect(screen.getAllByLabelText('Running')).toHaveLength(1)
    fireEvent.click(screen.getAllByRole('button', { name: /show the bash call/i })[0])
    expect(screen.getByText('Running…')).toBeTruthy()
    expect(screen.queryByText('No output')).toBeNull()
  })

  it('says when the gateway cut the input or the result, and folds a long result', () => {
    const output = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
    renderChat([toolRow('t1', 'Bash', { input: { command: 'cat big' }, inputTruncated: true, output, outputChars: 90_000 }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the bash call/i }))
    expect(screen.getByTestId('tool-output-cut').textContent).toContain('90,000')
    // Nothing was kept to fetch, so nothing is offered.
    expect(screen.queryByRole('button', { name: /load full/i })).toBeNull()
    const shown = () => screen.getByTestId('tool-output-text').querySelectorAll('pre > span').length
    expect(shown()).toBe(14)
    fireEvent.click(screen.getByRole('button', { name: /show 16 more lines/i }))
    expect(shown()).toBe(30)
  })

  it('fetches the whole of a cut call the gateway kept, and shows it in place', async () => {
    const getToolDetail = vi.spyOn(api, 'getToolDetail').mockResolvedValue(toolDetailFromWire({ input: { command: 'cat big' }, output: 'all of it' }))
    render(
      <MemoryRouter>
        <FileLinkSessionContext.Provider value="s-1">
          <ChatMessages
            messages={[{ ...toolRow('t1', 'Bash', { input: { command: 'cat big' }, output: 'part…', outputChars: 90_000, full: true }), toolId: 'call-1' }, answer]}
            loading={false}
          />
        </FileLinkSessionContext.Provider>
      </MemoryRouter>,
    )
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the bash call/i }))
    fireEvent.click(screen.getByRole('button', { name: /load full output · 90,000 characters/i }))
    await waitFor(() => expect(screen.getByTestId('tool-output-text').textContent).toBe('all of it'))
    expect(getToolDetail).toHaveBeenCalledWith('s-1', 'call-1')
    expect(screen.queryByTestId('tool-cut')).toBeNull()
    getToolDetail.mockRestore()
  })

  it('says so when even the kept input was a head of a longer one, with nothing more to load', async () => {
    const getToolDetail = vi.spyOn(api, 'getToolDetail').mockResolvedValue(toolDetailFromWire({ input: { content: 'head…' }, inputChars: 400_000 }))
    render(
      <MemoryRouter>
        <FileLinkSessionContext.Provider value="s-1">
          <ChatMessages
            messages={[{ ...toolRow('t1', 'mcp__docs__upload', { input: { content: 'he…' }, inputTruncated: true, full: true }), toolId: 'call-1' }, answer]}
            loading={false}
          />
        </FileLinkSessionContext.Provider>
      </MemoryRouter>,
    )
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the .* call/i }))
    fireEvent.click(screen.getByRole('button', { name: /load full input/i }))
    await waitFor(() => expect(screen.getByTestId('tool-input-cut').textContent).toContain('400,000 characters in all'))
    expect(screen.queryByRole('button', { name: /load full/i })).toBeNull()
    getToolDetail.mockRestore()
  })

  it('counts the loaded output exactly when the store kept only its first part', async () => {
    const getToolDetail = vi.spyOn(api, 'getToolDetail').mockResolvedValue(toolDetailFromWire({ output: 'y'.repeat(50), outputChars: 2_000_000 }))
    render(
      <FileLinkSessionContext.Provider value="s-1">
        <ToolCallCard toolCall="Bash" toolId="c1" detail={{ input: { command: 'cat' }, output: 'yy…', outputChars: 2_000_000, full: true }} running={false} />
      </FileLinkSessionContext.Provider>,
    )
    expect(screen.getByTestId('tool-output-cut').textContent).toContain('Showing the first 2 of 2,000,000 characters')
    fireEvent.click(screen.getByRole('button', { name: /load full output/i }))
    await waitFor(() => expect(screen.getByTestId('tool-output-cut').textContent).toContain('Showing the first 50 of 2,000,000 characters'))
    expect(screen.queryByRole('button', { name: /load full/i })).toBeNull()
    getToolDetail.mockRestore()
  })

  it('keeps the result that arrives after the input of a running call was loaded', async () => {
    const getToolDetail = vi.spyOn(api, 'getToolDetail').mockResolvedValue(toolDetailFromWire({ input: { command: 'x'.repeat(50) } }))
    const running = { input: { command: 'xx…' }, inputTruncated: true, full: true as const }
    const card = (detail: Record<string, unknown>, isRunning: boolean) => (
      <FileLinkSessionContext.Provider value="s-1">
        <ToolCallCard toolCall="Bash" toolId="c1" detail={detail} running={isRunning} />
      </FileLinkSessionContext.Provider>
    )
    const { rerender } = render(card(running, true))
    fireEvent.click(screen.getByRole('button', { name: /load full input/i }))
    await waitFor(() => expect(screen.getByTestId('tool-input-command').textContent).toContain('x'.repeat(50)))
    rerender(card({ ...running, output: 'the result', isError: true }, false))
    expect(screen.getByTestId('tool-output').textContent).toContain('the result')
    expect(screen.getByTestId('tool-input-command').textContent).toContain('x'.repeat(50))
    expect(screen.queryByRole('button', { name: /load full/i })).toBeNull()
    // A result that arrives cut can still be loaded whole.
    rerender(card({ ...running, output: 'part…', outputChars: 9_000 }, false))
    expect(screen.getByRole('button', { name: /load full output · 9,000 characters/i })).toBeTruthy()
    getToolDetail.mockRestore()
  })

  it('keeps an Agent card opening its transcript, with the call detail on a toggle beside it', () => {
    const onOpenSubagent = vi.fn()
    renderChat([toolRow('t1', 'Agent', { input: { description: 'scan the repo', prompt: 'look' } }, 'Used Agent', { agentId: 'agent-7' }), answer], onOpenSubagent)
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /Agent sub-agent transcript/i }))
    expect(onOpenSubagent).toHaveBeenCalledOnce()
    expect(screen.getByTestId('tool-summary').textContent).toBe('scan the repo')
    fireEvent.click(screen.getByRole('button', { name: /show the agent call/i }))
    expect(screen.getByTestId('tool-input-prompt').textContent).toBe('look')
  })
})

describe('a tool call stored before calls carried detail', () => {
  it('draws as its plain name with nothing to open', () => {
    renderChat([toolRow('t1', 'Bash', undefined), answer])
    openGroup()
    const group = screen.getByTestId('tool-group-list')
    expect(within(group).getByText('Bash')).toBeTruthy()
    expect(within(group).queryByRole('button')).toBeNull()
    expect(screen.queryByTestId('tool-summary')).toBeNull()
  })
})

describe('a tool call that returned pictures', () => {
  const shot = { url: '/api/files/shot-1', name: 'tool-image.png', mimeType: 'image/png' }

  it('shows each picture in the card as a link to the picture itself, which a plain click opens in the app', () => {
    renderChat([toolRow('t1', 'mcp__browser__screenshot', { output: 'Captured screenshot', images: [shot] }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the mcp__browser__screenshot call/i }))
    const card = screen.getByTestId('tool-call-card')
    const link = within(card).getByTestId('tool-image-link') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/api/files/shot-1?inline=1')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(link.getAttribute('aria-label')).toBe('Open tool-image.png')
    expect((within(link).getByTestId('tool-image') as HTMLImageElement).getAttribute('src')).toBe('/api/files/shot-1')
    // The call's text is still there beside it.
    expect(within(card).getByTestId('tool-output').textContent).toContain('Captured screenshot')
  })

  it('opens a call with only pictures, titled by the file a Read opened, with no "No output" placeholder', () => {
    renderChat([toolRow('t1', 'Read', { input: { file_path: '/work/diagram.png' }, images: [shot] }), answer])
    openGroup()
    fireEvent.click(screen.getByRole('button', { name: /show the read call/i }))
    const card = screen.getByTestId('tool-call-card')
    expect(within(card).getByTestId('tool-images').textContent).toContain('/work/diagram.png')
    expect(within(card).queryByText('No output')).toBeNull()
    expect(within(card).getAllByTestId('tool-image-link')).toHaveLength(1)
  })

  it('lists several pictures of one call, each its own link', () => {
    const images = [shot, { url: '/api/files/shot-2', name: 'tool-image-2.png' }]
    render(<ToolCallCard toolCall="mcp__browser__screenshot" detail={{ images }} running={false} />)
    const links = screen.getAllByTestId('tool-image-link') as HTMLAnchorElement[]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/api/files/shot-1?inline=1', '/api/files/shot-2?inline=1'])
  })

  describe('inside the chat layout', () => {
    function renderWithOpeners(openImage: OpenViewTab | null, ui: ReactElement = <ToolCallCard toolCall="mcp__browser__screenshot" detail={{ images: [shot] }} running={false} />) {
      return render(
        <FileLinkSessionContext.Provider value="chat-1">
          <ViewTabOpenContext.Provider value={openImage}>{ui}</ViewTabOpenContext.Provider>
        </FileLinkSessionContext.Provider>,
      )
    }

    it('opens the picture as a tab of the app beside its chat on a plain click, not a browser tab', () => {
      const openImage = vi.fn<OpenViewTab>(() => true)
      renderWithOpeners(openImage)
      const link = screen.getByTestId('tool-image-link')
      // fireEvent.click returns false when the default (following the href) was prevented.
      expect(fireEvent.click(link)).toBe(false)
      expect(openImage).toHaveBeenCalledWith({ url: '/api/files/shot-1', name: 'tool-image.png' }, 'chat-1')
      expect(link.getAttribute('title')).toBe('Open full size')
      // The href stays, for a modified click or a copied link.
      expect(link.getAttribute('href')).toBe('/api/files/shot-1?inline=1')
    })

    it('leaves a modified or middle click to the browser, which opens the picture itself', () => {
      const openImage = vi.fn<OpenViewTab>(() => true)
      renderWithOpeners(openImage)
      const link = screen.getByTestId('tool-image-link')
      for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
        expect(fireEvent.click(link, modifier)).toBe(true)
      }
      expect(openImage).not.toHaveBeenCalled()
    })

    it('falls back to the browser tab when the app has no tab to open it in', () => {
      renderWithOpeners(vi.fn<OpenViewTab>(() => false))
      expect(fireEvent.click(screen.getByTestId('tool-image-link'))).toBe(true)
    })

    it('opens one picture of several, each by its own address', () => {
      const openImage = vi.fn<OpenViewTab>(() => true)
      const images = [shot, { url: '/api/files/shot-2', name: 'tool-image-2.png' }]
      renderWithOpeners(openImage, <ToolCallCard toolCall="mcp__browser__screenshot" detail={{ images }} running={false} />)
      fireEvent.click(screen.getAllByTestId('tool-image-link')[1])
      expect(openImage).toHaveBeenCalledWith({ url: '/api/files/shot-2', name: 'tool-image-2.png' }, 'chat-1')
    })
  })

  it('opens a picture in an app tab from the viewer button where the shell has no browser tab', async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const request = vi.fn(async () => new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test/shot')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const restore = installGatewayTransport({
      profile: { id: 'native:https://gw.example', origin: 'https://gw.example' },
      httpUrl: (path) => `https://gw.example${path}`,
      socketUrl: (path) => `wss://gw.example${path}`,
      openSocket: vi.fn(),
      request,
      navigate: vi.fn(),
    })
    try {
      const openImage = vi.fn<OpenViewTab>(() => true)
      render(
        <FileLinkSessionContext.Provider value="chat-1">
          <ViewTabOpenContext.Provider value={openImage}>
            <ToolCallCard toolCall="mcp__browser__screenshot" detail={{ images: [{ url: '/api/files/native-shot', name: 'tool-image.png' }] }} running={false} />
          </ViewTabOpenContext.Provider>
        </FileLinkSessionContext.Provider>,
      )
      fireEvent.click(await screen.findByTestId('tool-image-viewer-button'))
      expect(openImage).toHaveBeenCalledWith({ url: '/api/files/native-shot', name: 'tool-image.png' }, 'chat-1')
      // The app took it: no viewer over the chat as well.
      expect(screen.queryByTestId('attachment-lightbox')).toBeNull()
    } finally {
      restore()
      delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
      vi.restoreAllMocks()
    }
  })

  it('draws a picture that fails to load as a note, not a broken image', () => {
    render(<ToolCallCard toolCall="mcp__browser__screenshot" detail={{ images: [shot] }} running={false} />)
    fireEvent.error(screen.getByTestId('tool-image'))
    expect(screen.getByTestId('tool-image-failed').textContent).toContain('tool-image.png')
    expect(screen.queryByTestId('tool-image-link')).toBeNull()
  })

  it('opens the picture in the app viewer, not a dead new-tab link, where the shell has no tab to open', async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const request = vi.fn(async () => new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test/shot')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const restore = installGatewayTransport({
      profile: { id: 'native:https://gw.example', origin: 'https://gw.example' },
      httpUrl: (path) => `https://gw.example${path}`,
      socketUrl: (path) => `wss://gw.example${path}`,
      openSocket: vi.fn(),
      request,
      navigate: vi.fn(),
    })
    try {
      render(<ToolCallCard toolCall="mcp__browser__screenshot" detail={{ images: [{ url: '/api/files/native-shot', name: 'tool-image.png' }] }} running={false} />)
      const open = await screen.findByTestId('tool-image-viewer-button')
      expect(screen.queryByTestId('tool-image-link')).toBeNull()
      expect(document.querySelector('a[target="_blank"]')).toBeNull()
      fireEvent.click(open)
      expect(screen.getByTestId('attachment-lightbox')).toBeTruthy()
      // Its open-in-app control is a button, not a link to a browser tab that would be as dead as the tile's.
      expect(screen.getByTestId('attachment-lightbox-new-tab').tagName).toBe('BUTTON')
      expect(document.querySelector('a[target="_blank"]')).toBeNull()
    } finally {
      restore()
      delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
      vi.restoreAllMocks()
    }
  })

  it('shows no picture for a failed call', () => {
    render(<ToolCallCard toolCall="Read" detail={{ isError: true, output: 'File does not exist.', images: [shot] }} running={false} />)
    expect(screen.queryByTestId('tool-image')).toBeNull()
  })

  it('reads only gateway file paths as pictures: a stored row cannot make the card load another address', () => {
    const detail = toolDetailFromWire({
      images: [
        { url: 'https://example.com/a.png', name: 'remote' },
        { url: 'javascript:alert(1)', name: 'script' },
        { url: '/api/files/../secret', name: 'dots' },
        { url: '//example.com/x', name: 'protocol relative' },
        { url: '/api/files/ok-1', name: 'ok' },
      ],
    })
    expect(detail.images).toEqual([{ url: '/api/files/ok-1', name: 'ok' }])
  })
})

describe('a tool call whose text names a picture file', () => {
  function renderOutput(output: string, openFile: OpenFile | null = null) {
    return render(
      <FileLinkSessionContext.Provider value="chat-1">
        <FileOpenContext.Provider value={openFile}>
          <ToolCallCard toolCall="Bash" detail={{ input: { command: 'ls /tmp' }, output }} running={false} />
        </FileOpenContext.Provider>
      </FileLinkSessionContext.Provider>,
    )
  }

  it('makes each picture path a link that opens it in the app, read where the session runs', () => {
    const openFile = vi.fn<OpenFile>(() => true)
    renderOutput('saved /tmp/shots/page-1.png and ~/Pictures/b.JPG\ndone', openFile)
    const links = screen.getAllByRole('link') as HTMLAnchorElement[]
    expect(links.map((a) => a.textContent)).toEqual(['/tmp/shots/page-1.png', '~/Pictures/b.JPG'])
    expect(links[0].getAttribute('href')).toBe('/file?path=%2Ftmp%2Fshots%2Fpage-1.png&session=chat-1')
    expect(fireEvent.click(links[0])).toBe(false)
    expect(openFile).toHaveBeenCalledWith('/tmp/shots/page-1.png', 'chat-1')
    // The rest of the line stays as it was.
    expect(screen.getByTestId('tool-output').textContent).toContain('saved /tmp/shots/page-1.png and ~/Pictures/b.JPG')
  })

  it('links only picture files, and never part of a web address', () => {
    renderOutput('/tmp/notes.txt\nhttps://example.com/a/b.png\n/tmp/dir/photo.webp:12 matched')
    expect((screen.queryAllByRole('link') as HTMLAnchorElement[]).map((a) => a.textContent)).toEqual(['/tmp/dir/photo.webp'])
  })
})

describe('a todo list call', () => {
  it('names each todo state for assistive tech', () => {
    render(
      <ToolCallCard
        toolCall="TodoWrite"
        detail={{ input: { todos: [
          { content: 'Read code', status: 'completed' },
          { content: 'Patch UI', status: 'in_progress' },
          { content: 'Ship it', status: 'pending' },
        ] } }}
        running={false}
      />,
    )
    expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'In progress' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'To do' })).toBeTruthy()
  })
})
