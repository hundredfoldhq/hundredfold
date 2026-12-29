import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearNoticeSink, registerNoticeSink } from '@/lib/notices'
import { useCopyFeedback } from '../use-copy-feedback'

const copyText = vi.hoisted(() => vi.fn())
const getSession = vi.hoisted(() => vi.fn())
vi.mock('@/platform', () => ({ copyText }))
vi.mock('@/lib/api', () => ({ api: { getSession } }))

afterEach(() => { clearNoticeSink(); vi.resetAllMocks() })

describe('what a copy from a chat says', () => {
  it.each([
    ['id', 'performed', 'success', 'Copied the session ID'],
    ['cli', 'performed', 'success', 'Copied the resume command'],
    ['id', 'denied', 'error', "Couldn't copy the session ID"],
    ['cli', 'failed', 'error', "Couldn't copy the resume command"],
  ] as const)('names a copy of the %s that was %s', async (target, status, level, title) => {
    const said = vi.fn()
    registerNoticeSink(said)
    copyText.mockResolvedValue({ status })

    useCopyFeedback().copyToClipboard('words', target)

    await vi.waitFor(() => expect(said).toHaveBeenCalledWith({ key: 'copy', level, title }))
  })

  it('says a chat that could not be read was not copied', async () => {
    const said = vi.fn()
    registerNoticeSink(said)
    getSession.mockRejectedValue(new Error('gone'))

    await useCopyFeedback().copyChat('a')

    expect(said).toHaveBeenCalledWith({ key: 'copy', level: 'error', title: "Couldn't copy the chat" })
    expect(copyText).not.toHaveBeenCalled()
  })
})
