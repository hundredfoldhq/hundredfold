import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronRight, Copy, Minimize2, X } from "@/components/ui/icon"
import { api } from "@/lib/api"
import { parseLogLine } from "@/components/activity/log-browser"
import type { ParsedLogEntry } from "@/components/activity/log-browser"
import { copyText } from "@/platform"

/* ── Constants ────────────────────────────────────────────────── */

const WIDGET_EVENT = "open-live-stream"

/** Each level's soft tint, its short label and the word the label stands for (its title). */
const LEVEL_STYLE: Record<string, { tone: string; label: string; word: string }> = {
  info: { tone: "bg-success-soft text-success-soft-foreground", label: "INF", word: "Info" },
  warn: { tone: "bg-warning-soft text-warning-soft-foreground", label: "WRN", word: "Warning" },
  error: { tone: "bg-danger-soft text-danger-soft-foreground", label: "ERR", word: "Error" },
  debug: { tone: "bg-surface-secondary text-[var(--text-tertiary)]", label: "DBG", word: "Debug" },
}

function formatTime(ts: string): string {
  if (!ts) return ""
  // The gateway's ISO lines carry their zone ("2026-12-14T06:01:57.126Z"): shown at the reader's own time of day.
  if (ts.includes("T")) {
    const at = new Date(ts)
    if (!Number.isNaN(at.getTime())) {
      const two = (n: number) => String(n).padStart(2, "0")
      return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
    }
  }
  // A zoneless line ("2026-03-07 12:00:00") is shown as written, to the second.
  const time = ts.split(/T|\s+/)[1]
  return time ? time.slice(0, 8) : ts
}

function formatCopyLine(entry: ParsedLogEntry): string {
  return `[${entry.timestamp}] [${entry.level.toUpperCase()}] ${entry.message}`
}

/* ── Visual states ────────────────────────────────────────────── */

type WidgetState = "hidden" | "collapsed" | "expanded"

/* ── LogRow ───────────────────────────────────────────────────── */

function LogRow({ entry }: { entry: ParsedLogEntry }) {
  const [open, setOpen] = useState(false)
  const lvl = LEVEL_STYLE[entry.level] ?? LEVEL_STYLE.debug
  const isLong = entry.message.length > 100

  return (
    <div className="border-b border-[var(--separator)]">
      <button
        onClick={() => isLong && setOpen((o) => !o)}
        className={`flex items-center w-full min-h-8 px-3 py-1 gap-2 border-none bg-transparent text-left ${isLong ? "cursor-pointer hover:bg-[var(--fill-tertiary)]" : "cursor-default"}`}
      >
        {/* Expand chevron */}
        {isLong ? (
          <ChevronRight
            size={12}
            aria-hidden
            className={`text-[var(--text-tertiary)] shrink-0 transition-transform duration-150 ${open ? "rotate-90" : "rotate-0"}`}
          />
        ) : (
          <span className="w-3 shrink-0" />
        )}

        {/* Time */}
        <span className="font-mono text-[var(--text-tertiary)] text-[length:var(--text-caption2)] tabular-nums shrink-0 min-w-16">
          {formatTime(entry.timestamp)}
        </span>

        {/* Level pill */}
        <abbr
          title={lvl.word}
          className={`text-[length:var(--text-caption2)] font-[var(--weight-semibold)] no-underline px-1 rounded-[var(--radius-sm)] shrink-0 leading-4 ${lvl.tone}`}
        >
          {lvl.label}
        </abbr>

        {/* Message (truncated) */}
        <span
          className={`font-mono text-[length:var(--text-caption2)] leading-snug overflow-hidden text-ellipsis whitespace-nowrap flex-1 min-w-0 ${
            entry.level === "error" ? "text-[var(--system-red)]" : "text-[var(--text-secondary)]"
          }`}
        >
          {entry.message}
        </span>
      </button>

      {/* Expanded detail */}
      {open && isLong && (
        <div className="px-3 pt-2 pb-2 pl-8 border-t border-[var(--separator)] bg-surface-secondary">
          <pre className="font-mono text-[length:var(--text-caption2)] leading-normal text-[var(--text-secondary)] whitespace-pre-wrap break-words m-0">
            {entry.message}
          </pre>
        </div>
      )}
    </div>
  )
}

/* ── Live dot ─────────────────────────────────────────────────── */

/** The stream is live: a pulsing dot, named so it is not colour alone. */
function LiveDot() {
  return (
    <span role="img" aria-label="Live" title="Live" className="w-2 h-2 rounded-full bg-[var(--system-green)] shrink-0 motion-safe:animate-pulse" />
  )
}

/* ── Component ────────────────────────────────────────────────── */

export function LiveStreamWidget() {
  const [state, setState] = useState<WidgetState>("hidden")
  const [entries, setEntries] = useState<ParsedLogEntry[]>([])
  const [autoScroll, setAutoScroll] = useState(true)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)

  /* ── Auto-scroll ──────────────────────────────────────────── */

  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [entries, autoScroll])

  const handleScroll = useCallback(() => {
    if (!scrollRef.current) return
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current
    const atBottom = scrollHeight - scrollTop - clientHeight < 40
    if (!atBottom) setAutoScroll(false)
    else setAutoScroll(true)
  }, [])

  /* ── Fetch initial logs when expanded ─────────────────────── */

  useEffect(() => {
    if (state !== "expanded") return
    api
      .getLogs(50)
      .then((data) => {
        const parsed = (data.lines ?? []).map(parseLogLine)
        setEntries(parsed)
        setError(null)
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load logs")
      })
  }, [state])

  /* ── Actions ──────────────────────────────────────────────── */

  const handleClose = useCallback(() => {
    setState("hidden")
  }, [])

  const handleCopy = useCallback(async () => {
    const text = entries.map(formatCopyLine).join("\n")
    if ((await copyText(text)).status !== "performed") return
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }, [entries])

  /* ── DOM event listener ───────────────────────────────────── */

  useEffect(() => {
    function onOpen() {
      setState("expanded")
    }
    window.addEventListener(WIDGET_EVENT, onOpen)
    return () => window.removeEventListener(WIDGET_EVENT, onOpen)
  }, [])

  /* ── Hidden ───────────────────────────────────────────────── */

  if (state === "hidden") return null

  /* ── Collapsed pill ───────────────────────────────────────── */

  if (state === "collapsed") {
    return (
      <button
        onClick={() => setState("expanded")}
        className="focus-outline flex min-h-11 items-center fixed bottom-5 right-5 z-50 px-4 py-2 rounded-full bg-overlay shadow-overlay cursor-pointer gap-2"
      >
        <LiveDot />
        <span className="text-[length:var(--text-caption1)] text-[var(--text-secondary)] font-[var(--weight-medium)]">
          Live Stream
        </span>
        {entries.length > 0 && (
          <span className="text-[length:var(--text-caption2)] tabular-nums text-[var(--text-tertiary)] bg-surface-secondary px-2 rounded-full">
            {entries.length}
          </span>
        )}
      </button>
    )
  }

  /* ── Expanded panel ───────────────────────────────────────── */

  return (
    <div
      className="panel-slide-in fixed bottom-5 right-5 z-50 w-[min(440px,calc(100vw-40px))] h-[min(400px,calc(100dvh-40px))] rounded-[var(--radius-lg)] bg-overlay shadow-overlay flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center shrink-0 px-4 py-2 border-b border-[var(--separator)] gap-2">
        <LiveDot />
        <span className="text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
          Live Stream
        </span>
        {entries.length > 0 && (
          <span className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">
            {entries.length} line{entries.length !== 1 ? "s" : ""}
          </span>
        )}

        <div className="ml-auto flex gap-1">
          <button
            onClick={handleCopy}
            title="Copy all logs"
            disabled={entries.length === 0}
            className={`focus-outline size-8 flex items-center justify-center rounded-[var(--radius-sm)] border-none transition-all duration-150 ${
              copied ? "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]" : "bg-transparent text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)]"
            } ${entries.length === 0 ? "cursor-default opacity-30" : "cursor-pointer opacity-100"}`}
          >
            <Copy size={14} />
          </button>
          <button
            onClick={() => setState("collapsed")}
            className="focus-outline size-8 flex items-center justify-center rounded-[var(--radius-sm)] border-none bg-transparent text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)] cursor-pointer transition-colors duration-150"
            title="Minimize"
          >
            <Minimize2 size={14} />
          </button>
          <button
            onClick={handleClose}
            className="focus-outline size-8 flex items-center justify-center rounded-[var(--radius-sm)] border-none bg-transparent text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)] cursor-pointer transition-colors duration-150"
            title="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Error banner */}
      {error && (
        <div role="alert" className="px-4 py-2 border-b border-[var(--separator)] bg-danger-soft text-[length:var(--text-caption2)] text-danger-soft-foreground shrink-0">
          {error}
        </div>
      )}

      {/* Log area */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
      >
        {entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-[var(--text-secondary)] gap-[var(--space-2)] p-[var(--space-4)]">
            <svg
              aria-hidden
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-[var(--text-tertiary)]"
            >
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
            </svg>
            <span className="text-[length:var(--text-caption1)] font-[var(--weight-medium)]">
              Waiting for log data...
            </span>
          </div>
        ) : (
          <div>
            {entries.map((entry) => (
              <LogRow key={entry.id} entry={entry} />
            ))}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center shrink-0 px-4 py-2 border-t border-[var(--separator)] gap-2">
        {!autoScroll && entries.length > 0 && (
          <button
            onClick={() => setAutoScroll(true)}
            className="focus-outline px-3 py-1 rounded-[var(--radius-sm)] border-none cursor-pointer text-[length:var(--text-caption2)] font-[var(--weight-medium)] bg-surface-secondary text-[var(--text-secondary)] hover:bg-surface-tertiary"
          >
            Scroll to bottom
          </button>
        )}
      </div>

    </div>
  )
}
