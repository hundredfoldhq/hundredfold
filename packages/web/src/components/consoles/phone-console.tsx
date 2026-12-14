import { lazy, Suspense, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { ArrowDown, ArrowUp, ChevronLeft, CornerDownLeft } from "@/components/ui/icon"
import type { CliTerminalHandle } from "@/components/cli-terminal"
import { CLI_KEYS } from "@/components/chat/cli-keybar"
import { cn } from "@/lib/utils"
import { ConsoleDetails } from "./console-details"

const CliTerminal = lazy(() => import("@/components/cli-terminal").then((m) => ({ default: m.CliTerminal })))

/** A phone target: at least 44px each way (spec FR-062, the mock-ups' touch rule). */
const TARGET: CSSProperties = { minHeight: 44, minWidth: 44 }

export type KeyRowKey = "esc" | "tab" | "up" | "down" | "interrupt"

/** The bytes of the keys the CLI key bar shares with this row. */
const KEY_BAR_INPUT = { esc: "Escape", tab: "Tab", up: "Arrow up", down: "Arrow down" } as const
const keyBarData = (aria: string): string => CLI_KEYS.find((key) => key.aria === aria)?.data ?? ""

/** What a key of the row sends: the CLI key bar's bytes, and ^C. Ctrl changes the arrows (xterm's modifier form);
 *  Esc, Tab and ^C are the same bytes with it or without. */
export function keyRowInput(key: KeyRowKey, ctrl: boolean): string {
  if (key === "interrupt") return "\x03"
  if (ctrl && key === "up") return "\x1b[1;5A"
  if (ctrl && key === "down") return "\x1b[1;5B"
  return keyBarData(KEY_BAR_INPUT[key])
}

/** The control character Ctrl makes of a typed character, as a terminal keyboard does; null for one it does not. */
export function ctrlChar(char: string): string | null {
  if (char === " ") return "\x00"
  if (char === "?") return "\x7f"
  const code = char.toUpperCase().charCodeAt(0)
  return char.length === 1 && code >= 0x40 && code <= 0x5f ? String.fromCharCode(code - 0x40) : null
}

function Key({ label, pressed, onPress, wide, children }: {
  label: string
  pressed?: boolean
  onPress: () => void
  wide?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      // Keep the phone's keyboard up: a key is pressed, not focused.
      onPointerDown={(event) => event.preventDefault()}
      onClick={onPress}
      style={TARGET}
      className={cn(
        "inline-flex items-center justify-center rounded-lg font-[family-name:var(--font-code)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] active:scale-[0.97]",
        pressed ? "bg-[var(--accent)] text-[var(--accent-contrast)]" : "bg-[var(--fill-secondary)] text-[var(--text-primary)]",
        wide && "col-span-2",
      )}
    >
      {children}
    </button>
  )
}

/** The line being typed and the Ctrl latch. Ctrl modifies the next key, from the row or the phone's keyboard,
 *  then lets go; a typed character it modifies is sent at once and never joins the line. */
function useConsoleKeys(send: (data: string) => void) {
  const [line, setLine] = useState("")
  const [ctrl, setCtrl] = useState(false)
  const press = (key: KeyRowKey) => {
    send(keyRowInput(key, ctrl))
    setCtrl(false)
  }
  const type = (next: string, caret: number | null) => {
    const control = ctrl && next.length === line.length + 1 ? ctrlChar(next[(caret ?? next.length) - 1] ?? "") : null
    if (ctrl && next.length === line.length + 1) setCtrl(false)
    if (control !== null) send(control)
    else setLine(next)
  }
  const submit = () => {
    send(`${line}\r`)
    setLine("")
  }
  return { line, ctrl, press, type, submit, toggleCtrl: () => setCtrl((on) => !on) }
}

function PhoneConsoleHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <header className="flex shrink-0 items-center gap-1 px-1 pt-[var(--safe-top,0px)]">
      <button
        type="button"
        aria-label="Back to Consoles"
        onClick={onBack}
        style={TARGET}
        className="inline-flex shrink-0 items-center rounded-lg pr-2 text-[length:var(--text-body)] text-[var(--accent)]"
      >
        <ChevronLeft aria-hidden className="size-5" />
        <span aria-hidden>Consoles</span>
      </button>
      <h1 className="min-w-0 flex-1 truncate pr-12 text-center text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{title}</h1>
    </header>
  )
}

function LineInput({ keys }: { keys: ReturnType<typeof useConsoleKeys> }) {
  return (
    <form
      className="flex items-center gap-2 rounded-full bg-[var(--fill-tertiary)] pl-4 pr-0.5"
      onSubmit={(event) => {
        event.preventDefault()
        keys.submit()
      }}
    >
      <span aria-hidden className="font-[family-name:var(--font-code)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--accent)]">$</span>
      <input
        value={keys.line}
        onChange={(event) => keys.type(event.target.value, event.target.selectionStart)}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="send"
        aria-label="Type into the console"
        placeholder={keys.ctrl ? "Ctrl + the next key" : "Type a command"}
        className="min-h-11 min-w-0 flex-1 bg-transparent font-[family-name:var(--font-code)] text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none placeholder:font-[family-name:var(--font-ui)] placeholder:text-[var(--text-tertiary)]"
      />
      <button type="submit" aria-label="Run" style={TARGET} className="grid shrink-0 place-items-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] active:scale-[0.97]">
        <CornerDownLeft aria-hidden className="size-4" />
      </button>
    </form>
  )
}

function KeyRow({ keys }: { keys: ReturnType<typeof useConsoleKeys> }) {
  return (
    <div role="toolbar" aria-label="Terminal keys" className="grid grid-cols-7 gap-1.5">
      <Key label="Escape" onPress={() => keys.press("esc")}>Esc</Key>
      <Key label="Tab" onPress={() => keys.press("tab")}>Tab</Key>
      <Key label="Control" pressed={keys.ctrl} onPress={keys.toggleCtrl}>Ctrl</Key>
      <Key label="Up arrow" onPress={() => keys.press("up")}><ArrowUp aria-hidden className="size-4" /></Key>
      <Key label="Down arrow" onPress={() => keys.press("down")}><ArrowDown aria-hidden className="size-4" /></Key>
      <Key label="Control C: interrupt" wide onPress={() => keys.press("interrupt")}>^C</Key>
    </div>
  )
}

/**
 * The console drawn full screen on a phone (the m-console mock-up): ‹ Consoles, the console's name and details,
 * its output, a line input and the key row Esc, Tab, Ctrl, ↑, ↓ and ^C. Ctrl latches: it modifies the next key,
 * from the row or typed on the phone's keyboard, then lets go. Every key goes through the terminal's own input
 * path (`sendInput`), on the one socket its terminal holds.
 */
export function PhoneConsole({ sessionId, title, onBack }: { sessionId: string; title?: string; onBack?: () => void }) {
  const terminalRef = useRef<CliTerminalHandle | null>(null)
  const keys = useConsoleKeys((data) => terminalRef.current?.sendInput(data))
  return (
    <div data-phone-console className="flex h-full min-h-0 flex-col bg-[var(--bg)]">
      {onBack ? <PhoneConsoleHeader title={title ?? "Console"} onBack={onBack} /> : null}
      <ConsoleDetails sessionId={sessionId} className={cn("border-b border-[var(--separator)] px-4 pb-2", onBack ? "pt-1" : "pt-[var(--cli-terminal-top-inset,0.75rem)]")} />
      <div className="mx-3 mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl [--cli-terminal-top-inset:0.5rem]">
        <Suspense fallback={<div style={{ flex: 1, minHeight: 0, background: "var(--bg)" }} />}>
          <CliTerminal ref={terminalRef} sessionId={sessionId} shell />
        </Suspense>
      </div>
      <footer className="flex shrink-0 flex-col gap-2 px-3 pb-[max(0.75rem,var(--safe-bottom,0px))] pt-2">
        <LineInput keys={keys} />
        <KeyRow keys={keys} />
      </footer>
    </div>
  )
}
