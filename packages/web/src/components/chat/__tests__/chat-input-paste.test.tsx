import { createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatInput } from '../chat-input'

vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const props = { disabled: false, loading: false, onNewSession: vi.fn(), onStatusRequest: vi.fn() }
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

/** jsdom decodes no images: stand in a decoder that accepts PNG bytes and refuses anything the test marks broken. */
function stubImageDecoding({ fail = false }: { fail?: boolean } = {}) {
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    width = 40
    height = 30
    set src(_v: string) { queueMicrotask(() => (fail ? this.onerror?.() : this.onload?.())) }
  }
  vi.stubGlobal('Image', FakeImage)
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA')
}

function paste(clipboardData: unknown) {
  const box = screen.getByRole('textbox')
  const event = createEvent.paste(box)
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  fireEvent(box, event)
  return event
}

function dataTransfer(opts: { items?: { kind: string; type: string; file?: File }[]; files?: File[] }) {
  return {
    items: (opts.items ?? []).map((i) => ({ kind: i.kind, type: i.type, getAsFile: () => i.file ?? null })),
    files: opts.files ?? [],
  }
}

beforeEach(() => { sessionStorage.clear(); localStorage.clear() })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('composer image paste', () => {
  it('attaches an image listed in items and takes the paste', async () => {
    stubImageDecoding()
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)
    const png = new File([PNG], 'image.png', { type: 'image/png' })

    const event = paste(dataTransfer({ items: [{ kind: 'file', type: 'image/png', file: png }], files: [png] }))
    expect(event.defaultPrevented).toBe(true)

    await waitFor(() => expect((screen.getByRole('button', { name: /send/i }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    const media = onSend.mock.calls[0][1]
    expect(media).toHaveLength(1)
    expect(media[0]).toMatchObject({ type: 'image', name: 'image.png', mimeType: 'image/png' })
  })

  it('attaches an image that only appears in files', async () => {
    stubImageDecoding()
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

    paste(dataTransfer({ files: [new File([PNG], 'shot.png', { type: 'image/png' })] }))

    await waitFor(() => expect((screen.getByRole('button', { name: /send/i }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0][1][0]).toMatchObject({ type: 'image', name: 'shot.png' })
  })

  it('attaches an image whose file has no type, by its bytes', async () => {
    stubImageDecoding()
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)
    const bare = new File([PNG], '', { type: '' })

    paste(dataTransfer({ items: [{ kind: 'file', type: '', file: bare }] }))

    await waitFor(() => expect((screen.getByRole('button', { name: /send/i }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0][1][0]).toMatchObject({ type: 'image', name: 'pasted-image.png', mimeType: 'image/png' })
  })

  it('attaches every image in the clipboard', async () => {
    stubImageDecoding()
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

    paste(dataTransfer({ files: [new File([PNG], 'a.png', { type: 'image/png' }), new File([PNG], 'b.png', { type: 'image/png' })] }))

    await waitFor(() => expect((screen.getByRole('button', { name: /send/i }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0][1].map((m: { name: string }) => m.name)).toEqual(['a.png', 'b.png'])
  })

  it('leaves a text paste to the browser', () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    const event = paste(dataTransfer({ items: [{ kind: 'string', type: 'text/plain' }] }))
    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByTestId('attach-error')).toBeNull()
  })

  it('says so when the image cannot be decoded, and clears the notice on typing', async () => {
    stubImageDecoding({ fail: true })
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)

    paste(dataTransfer({ files: [new File([PNG], 'broken.png', { type: 'image/png' })] }))

    expect((await screen.findByTestId('attach-error')).textContent).toMatch(/could not be attached/i)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } })
    expect(screen.queryByTestId('attach-error')).toBeNull()
  })

  it('clears the notice when an image is then attached with the attach button', async () => {
    stubImageDecoding({ fail: true })
    const { container } = render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    paste(dataTransfer({ files: [new File([PNG], 'broken.png', { type: 'image/png' })] }))
    await screen.findByTestId('attach-error')

    vi.unstubAllGlobals()
    stubImageDecoding()
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File([PNG], 'ok.png', { type: 'image/png' })] } })

    await waitFor(() => expect(screen.queryByTestId('attach-error')).toBeNull())
  })

  describe('when the event leaves the image out (WebKitGTK)', () => {
    const WEBKIT_GTK = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15'
    function stubClipboard(read: () => Promise<unknown>) {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WEBKIT_GTK)
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } })
    }
    /** The event with nothing in it, then what the browser is about to insert. */
    function pasteUnreported(inserts: string) {
      paste({ types: [], items: [], files: [] })
      fireEvent(screen.getByRole('textbox'), new InputEvent('beforeinput', { inputType: 'insertFromPaste', data: inserts, bubbles: true, cancelable: true }))
    }
    const png = async () => [{ types: ['image/png'], getType: async () => new Blob([PNG], { type: 'image/png' }) }]
    afterEach(() => { Reflect.deleteProperty(navigator, 'clipboard') })

    it('attaches the image from the async clipboard', async () => {
      stubImageDecoding()
      stubClipboard(png)
      const onSend = vi.fn().mockResolvedValue(true)
      render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

      pasteUnreported('')

      await waitFor(() => expect((screen.getByRole('button', { name: /send/i }) as HTMLButtonElement).disabled).toBe(false))
      fireEvent.click(screen.getByRole('button', { name: /send/i }))
      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
      expect(onSend.mock.calls[0][1]).toMatchObject([{ type: 'image', name: 'pasted-image.png', mimeType: 'image/png' }])
    })

    it('attaches nothing when the paste was text with a picture of it, as copied cells are', async () => {
      stubImageDecoding()
      const onSend = vi.fn().mockResolvedValue(true)
      stubClipboard(png)
      render(<ChatInput {...props} sessionId="s1" onSend={onSend} />)

      pasteUnreported('Q1 100')
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Q1 100' } })
      await new Promise((resolve) => setTimeout(resolve, 50))
      fireEvent.click(screen.getByRole('button', { name: /send/i }))

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
      expect(onSend.mock.calls[0][1] ?? []).toEqual([])
    })

    it('says so when the clipboard cannot be read', async () => {
      stubClipboard(() => Promise.reject(new DOMException('no', 'NotAllowedError')))
      render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
      pasteUnreported('')
      expect((await screen.findByTestId('attach-error')).textContent).toMatch(/could not be attached/i)
    })
  })
})
