import { api } from '@/lib/api'
import { raiseNotice } from '@/lib/notices'
import { copyText } from '@/platform'

/** What a copy from a chat takes, as the notice names it. */
const COPIED = { id: 'session ID', cli: 'resume command', chat: 'chat' } as const

export type CopyTarget = keyof typeof COPIED

function sayCopied(target: CopyTarget, performed: boolean): void {
  const what = COPIED[target]
  raiseNotice(performed
    ? { key: 'copy', level: 'success', title: `Copied the ${what}` }
    : { key: 'copy', level: 'error', title: `Couldn't copy the ${what}` })
}

// Copying goes through the platform adapter, which is the only place allowed to reach a clipboard API.
function copyToClipboard(text: string, target: CopyTarget): void {
  void copyText(text).then((result) => sayCopied(target, result.status === 'performed'))
}

async function copyChat(sessionId: string): Promise<void> {
  try {
    const session = await api.getSession(sessionId) as { messages?: Array<{ role: string; content: string }> }
    const text = (session.messages ?? [])
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => `[${message.role}]: ${message.content}`)
      .join('\n\n')
    sayCopied('chat', (await copyText(text)).status === 'performed')
  } catch {
    sayCopied('chat', false)
  }
}

const COPY = { copyToClipboard, copyChat }

export function useCopyFeedback() {
  return COPY
}
