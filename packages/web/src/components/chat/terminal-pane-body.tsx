import { lazy, Suspense, useRef, useState, type RefObject } from 'react'
import { CornerDownLeft } from '@/components/ui/icon'
import { CliKeybar } from '@/components/chat/cli-keybar'
import { ConsoleDetails } from '@/components/consoles/console-details'
import { PhoneConsole } from '@/components/consoles/phone-console'
import { useChatViewport } from '@/routes/chat/use-chat-viewport'
import type { CliTerminalHandle } from '@/components/cli-terminal'
import { isCoarsePointer } from '@/lib/terminal-input'

const CliTerminal = lazy(() => import('@/components/cli-terminal').then((m) => ({ default: m.CliTerminal })))

/**
 * A console's pane body (an operator terminal). On a phone it is the phone console (its details, output, a line
 * input and the key row), under the page's own header and tab strip; wider, it is its details, then the shell.
 */
export function TerminalPaneBody({ sessionId }: { sessionId: string }) {
  const { mobile } = useChatViewport()
  return mobile ? <PhoneConsole sessionId={sessionId} /> : <DesktopConsole sessionId={sessionId} />
}

/**
 * A console in a pane wider than a phone: its details, then the shell.
 * There is no composer — a terminal takes no messages — so on a desktop the
 * terminal itself is the input. A touch device keeps the display-only terminal
 * (swipe to scroll), so it gets a line input and the key bar instead.
 *
 * The details take the top inset the page gives a terminal under its floating
 * header (`--cli-terminal-top-inset`), so the terminal below them needs only a
 * small one of its own.
 */
function DesktopConsole({ sessionId }: { sessionId: string }) {
  const terminalRef = useRef<CliTerminalHandle | null>(null)
  const [touch] = useState(() => isCoarsePointer())
  return (
    <div data-console-pane className="flex min-h-0 flex-1 flex-col">
      <ConsoleDetails sessionId={sessionId} className="pt-[var(--cli-terminal-top-inset,0.75rem)]" />
      <div className="flex min-h-0 flex-1 flex-col [--cli-terminal-top-inset:0.25rem]">
        <Suspense fallback={<div style={{ flex: 1, minHeight: 0, background: 'var(--bg)' }} />}>
          <CliTerminal ref={terminalRef} sessionId={sessionId} shell />
        </Suspense>
      </div>
      {touch ? <TerminalTouchInput terminalRef={terminalRef} /> : null}
    </div>
  )
}

const KEY_BUTTON_CLASS = 'h-9 shrink-0 rounded-[var(--radius-sm)] px-2 font-[family-name:var(--font-code)] text-footnote text-[var(--text-secondary)] active:scale-[0.96]'

function TerminalTouchInput({ terminalRef }: { terminalRef: RefObject<CliTerminalHandle | null> }) {
  const [line, setLine] = useState('')
  const send = (data: string) => terminalRef.current?.sendInput(data)
  const sendLine = () => {
    send(`${line}\r`)
    setLine('')
  }
  return (
    <div data-terminal-touch-input className="flex shrink-0 items-center gap-2 border-t border-[var(--separator)] px-3 py-2">
      <input
        value={line}
        onChange={(event) => setLine(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          sendLine()
        }}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="send"
        aria-label="Type into the terminal"
        placeholder="Type a command"
        className="min-w-0 flex-1 rounded-[var(--radius-sm)] bg-surface-secondary px-3 py-2 font-[family-name:var(--font-code)] text-footnote text-[var(--text-primary)] outline-none"
      />
      <button type="button" aria-label="Send to the terminal" onClick={sendLine}
        className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-contrast)] active:scale-[0.96]">
        <CornerDownLeft className="size-4" aria-hidden />
      </button>
      <button type="button" aria-label="Send Ctrl-C" onClick={() => send('\x03')} className={KEY_BUTTON_CLASS}>^C</button>
      <CliKeybar onKey={send} />
    </div>
  )
}
