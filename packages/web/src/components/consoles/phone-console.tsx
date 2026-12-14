import { lazy, Suspense, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { ArrowDown, ArrowUp, ChevronLeft, CornerDownLeft } from "@/components/ui/icon"
import type { CliTerminalHandle } from "@/components/cli-terminal"
import { cn } from "@/lib/utils"
import { ConsoleDetails } from "./console-details"

const CliTerminal = lazy(() => import("@/components/cli-terminal").then((m) => ({ default: m.CliTerminal })))

/** A phone target: at least 44px each way (spec FR-062, the mock-ups' touch rule). */
const TARGET: CSSProperties = { minHeight: 44, minWidth: 44 }

export type KeyRowKey = "esc" | "tab" | "up" | "down" | "interrupt"

/** What a key of the row sends. Ctrl changes the arrows (xterm's modifier form); Esc, Tab and ^C are the same
 *  bytes with it or without. */
export function keyRowInput(key: KeyRowKey, ctrl: boolean): string {
  switch (key) {
    case "esc": return "\x1b"
    case "tab": return "\t"
    case "up": return ctrl ? "\x1b[1;5A" : "\x1b[A"
    case "down": return ctrl ? "\x1b[1;5B" : "\x1b[B"
    case "interrupt": return "\x03"
  }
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

/**
 * The console drawn full screen on a phone (the m-console mock-up): ‹ Consoles, the console's name and details,
 * its output, a line input and the key row Esc, Tab, Ctrl, ↑, ↓ and ^C. Ctrl latches: it modifies the next key,
 * from the row or typed on the phone's keyboard, then lets go. Every key goes through the terminal's own input
 * path (`sendInput`), on the one socket its terminal holds.
 */
export function PhoneConsole({ sessionId, title, onBack }: { sessionId: string; title: string; onBack: () => void }) {
  const terminalRef = useRef<CliTerminalHandle | null>(null)
  const [line, setLine] = useState("")
  const [ctrl, setCtrl] = useState(false)
  const send = (data: string) => terminalRef.current?.sendInput(data)
  const press = (key: KeyRowKey) => {
    send(keyRowInput(key, ctrl))
    setCtrl(false)
  }
  const type = (next: string, caret: number | null) => {
    if (ctrl && next.length === line.length + 1) {
      const typed = next[(caret ?? next.length) - 1] ?? ""
      const control = ctrlChar(typed)
      setCtrl(false)
      if (control !== null) {
        send(control)
        return
      }
    }
    setLine(next)
  }
  return (
    <div data-phone-console className="flex h-full min-h-0 flex-col bg-[var(--bg)]">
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
      <ConsoleDetails sessionId={sessionId} className="border-b border-[var(--separator)] px-4 pb-2 pt-1" />
      <div className="mx-3 mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl [--cli-terminal-top-inset:0.5rem]">
        <Suspense fallback={<div style={{ flex: 1, minHeight: 0, background: "var(--bg)" }} />}>
          <CliTerminal ref={terminalRef} sessionId={sessionId} shell />
        </Suspense>
      </div>
      <footer className="flex shrink-0 flex-col gap-2 px-3 pb-[max(0.75rem,var(--safe-bottom,0px))] pt-2">
        <form
          className="flex items-center gap-2 rounded-full bg-[var(--fill-tertiary)] pl-4 pr-0.5"
          onSubmit={(event) => {
            event.preventDefault()
            send(`${line}\r`)
            setLine("")
          }}
        >
          <span aria-hidden className="font-[family-name:var(--font-code)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--accent)]">$</span>
          <input
            value={line}
            onChange={(event) => type(event.target.value, event.target.selectionStart)}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="send"
            aria-label="Type into the console"
            placeholder={ctrl ? "Ctrl + the next key" : "Type a command"}
            className="min-h-11 min-w-0 flex-1 bg-transparent font-[family-name:var(--font-code)] text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none placeholder:font-[family-name:var(--font-ui)] placeholder:text-[var(--text-tertiary)]"
          />
          <button type="submit" aria-label="Run" style={TARGET} className="grid shrink-0 place-items-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] active:scale-[0.97]">
            <CornerDownLeft aria-hidden className="size-4" />
          </button>
        </form>
        <div role="toolbar" aria-label="Terminal keys" className="grid grid-cols-7 gap-1.5">
          <Key label="Escape" onPress={() => press("esc")}>Esc</Key>
          <Key label="Tab" onPress={() => press("tab")}>Tab</Key>
          <Key label="Control" pressed={ctrl} onPress={() => setCtrl((on) => !on)}>Ctrl</Key>
          <Key label="Up arrow" onPress={() => press("up")}><ArrowUp aria-hidden className="size-4" /></Key>
          <Key label="Down arrow" onPress={() => press("down")}><ArrowDown aria-hidden className="size-4" /></Key>
          <Key label="Control C: interrupt" wide onPress={() => press("interrupt")}>^C</Key>
        </div>
      </footer>
    </div>
  )
}
