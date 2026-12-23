import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatInput } from '../chat-input'

vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const props = { disabled: false, loading: false, onNewSession: vi.fn(), onStatusRequest: vi.fn() }
const MiB = 1024 * 1024

function fileOfSize(name: string, size: number): File {
  const file = new File(['x'], name, { type: 'text/plain' })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

function attach(...files: File[]) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files } })
}

beforeEach(() => { sessionStorage.clear(); localStorage.clear() })
afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__; vi.restoreAllMocks() })

describe('composer attachments in the native app', () => {
  it('refuses a file over the shell cap when it is attached, with a message naming the limit', async () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)

    attach(fileOfSize('big.txt', 10 * MiB))

    expect((await screen.findByTestId('attach-error')).textContent).toBe(
      'big.txt (10 MB) is too large to attach in the app, which sends files up to 8 MB.',
    )
    expect(screen.queryByRole('button', { name: 'Remove attachment' })).toBeNull()
  })

  it('still attaches a file under the cap, and says nothing', async () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)

    attach(fileOfSize('ok.txt', 6 * MiB))

    await screen.findByRole('button', { name: 'Remove attachment' })
    expect(screen.queryByTestId('attach-error')).toBeNull()
  })

  it('leaves a browser composer unlimited here', async () => {
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)

    attach(fileOfSize('big.txt', 10 * MiB))

    await screen.findByRole('button', { name: 'Remove attachment' })
    expect(screen.queryByTestId('attach-error')).toBeNull()
  })

  it('refuses a dropped file over the cap, and takes the rest of the drop', async () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    const { rerender } = render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} droppedFiles={undefined} />)

    rerender(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} droppedFiles={[fileOfSize('big.txt', 9 * MiB), fileOfSize('ok.txt', MiB)]} />)

    expect((await screen.findByTestId('attach-error')).textContent).toBe(
      'big.txt (9 MB) is too large to attach in the app, which sends files up to 8 MB.',
    )
    expect(await screen.findAllByRole('button', { name: 'Remove attachment' })).toHaveLength(1)
  })

  it('refuses a pasted image over the cap', async () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    render(<ChatInput {...props} sessionId="s1" onSend={vi.fn()} />)
    const png = fileOfSize('shot.png', 9 * MiB)
    Object.defineProperty(png, 'type', { value: 'image/png' })

    const box = screen.getByRole('textbox')
    const event = createEvent.paste(box)
    Object.defineProperty(event, 'clipboardData', {
      value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => png }], files: [png] },
    })
    fireEvent(box, event)

    expect((await screen.findByTestId('attach-error')).textContent).toBe(
      'shot.png (9 MB) is too large to attach in the app, which sends files up to 8 MB.',
    )
    expect(screen.queryByRole('button', { name: 'Remove attachment' })).toBeNull()
  })
})
