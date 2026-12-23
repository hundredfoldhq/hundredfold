import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAccountBoost, useStartAccountBoost, useStopAccountBoost } from "@/hooks/use-account-boost"
import type { ActiveBoost, BoostAccount } from "@/lib/api-account-boost"
import { expiryLabel } from "@/routes/limits/format"

/**
 * The temporary account boost, on Settings > Engines and on the Engines page: while it is on, every new session starts on the
 * boosted account, and the configured chains and agents stay as they are. The banner says what is on and stops it; each Claude
 * account's card has the control that starts it, with the account's headroom and the reset its default end follows.
 */

const WINDOW_NOTE = "Running sessions and sessions that name their own engine, model or profile do not move."

/** The `datetime-local` value of a moment, in the reader's time zone. */
function localInputValue(at: Date): string {
  const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
  return shifted.toISOString().slice(0, 16)
}

function headroomLine(account: BoostAccount, now: number): string {
  if (account.state === "exhausted") return "At its limit"
  if (account.headroomPercent === undefined) return "No usage reading yet"
  const reset = account.resetsAt ? ` · ${account.window ?? "usage"} window resets ${expiryLabel(account.resetsAt, now)}` : ""
  return `${account.headroomPercent}% headroom${reset}`
}

/** What is on, until when, and the way to stop it. Nothing while no boost is on. */
export function AccountBoostBanner() {
  const { data } = useAccountBoost()
  const stop = useStopAccountBoost()
  const boost = data?.boost
  if (!boost) return null
  const now = Date.now()
  const paused = boost.status === "paused"
  return (
    <div
      data-account-boost-banner={boost.status}
      role="status"
      className="mb-[var(--space-3)] flex flex-wrap items-center justify-between gap-[var(--space-3)] rounded-[var(--radius-md)] bg-[var(--accent-fill)] px-[var(--space-3)] py-[var(--space-2)]"
    >
      <div className="min-w-0 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
        <span className="font-[var(--weight-semibold)]">{paused ? "Boost paused" : "Boost on"}</span>
        {": "}
        {paused ? bannerPaused(boost) : `new sessions start on ${boost.label}`}.
        {" Ends "}
        <span data-account-boost-ends>{expiryLabel(boost.endsAt, now)}</span>
        {boost.endsAtSource === "reset" && boost.window ? ` (its ${boost.window} window resets)` : ""}.
        <span className="block text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{WINDOW_NOTE}</span>
      </div>
      <Button size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>Stop boost</Button>
    </div>
  )
}

function bannerPaused(boost: ActiveBoost): string {
  return boost.pausedBecause === "undeclared"
    ? `${boost.label} is no longer declared, so new sessions route as normal`
    : `${boost.label} is at its limit, so new sessions route as normal until it reopens`
}

/** The default login's key; a declared account is `claude:<profile key>`, so its key never equals this. */
const DEFAULT_LOGIN = "claude"

/** Whether an account is the one a card names: by key when it has one, else by label and by being the default login or not. */
function namesAccount(entry: BoostAccount, card: { label?: string; accountKey?: string; defaultLogin: boolean }): boolean {
  if (card.accountKey !== undefined) return entry.account === card.accountKey
  return entry.label === card.label && (entry.account === DEFAULT_LOGIN) === card.defaultLogin
}

/**
 * An account card's boost: its headroom and reset, and the button that boosts it (or, when it is boosted, stops it).
 * A card is named by `accountKey` (`claude`, or `claude:<8hex>`) when it knows it, else matched on the account key of the
 * entry its label and `defaultLogin` pick out: a declared account may be named `claude` too, so a label alone is not enough.
 * `compact`: for a card that already draws the account's usage windows, so the headroom line is left out.
 */
export function AccountBoostControl({ label, accountKey, defaultLogin = false, compact = false }: {
  label?: string
  accountKey?: string
  defaultLogin?: boolean
  compact?: boolean
}) {
  const { data } = useAccountBoost()
  const account = data?.accounts.find((entry) => namesAccount(entry, { label, accountKey, defaultLogin }))
  if (!data || !account) return null
  return <BoostBody account={account} active={data.boost} compact={compact} />
}

function BoostBody({ account, active, compact }: { account: BoostAccount; active: ActiveBoost | null; compact: boolean }) {
  const boosted = active?.account === account.account
  return (
    <div data-account-boost={account.account} className="mt-[var(--space-1)] flex flex-col gap-[var(--space-2)]">
      {compact && !boosted ? null : <BoostSummary account={account} boosted={boosted} compact={compact} />}
      {boosted ? <StopButton label={account.label} /> : <StartForm key={active?.account ?? "off"} account={account} replaces={active?.label} />}
    </div>
  )
}

function BoostSummary({ account, boosted, compact }: { account: BoostAccount; boosted: boolean; compact: boolean }) {
  return (
    <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
      {boosted ? <span className="font-[var(--weight-medium)] text-[var(--text-primary)]">Boosted{compact ? "" : " · "}</span> : null}
      {compact ? null : headroomLine(account, Date.now())}
    </p>
  )
}

function StopButton({ label }: { label: string }) {
  const stop = useStopAccountBoost()
  return (
    <div>
      <Button size="sm" variant="outline" aria-label={`Stop boosting ${label}`} disabled={stop.isPending} onClick={() => stop.mutate()}>Stop boost</Button>
    </div>
  )
}

function StartForm({ account, replaces }: { account: BoostAccount; replaces: string | undefined }) {
  const start = useStartAccountBoost()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<"reset" | "custom">(account.resetsAt ? "reset" : "custom")
  const [custom, setCustom] = useState(() => localInputValue(new Date(Date.now() + 6 * 3_600_000)))
  const customAt = new Date(custom)
  const valid = mode === "reset" || (!Number.isNaN(customAt.getTime()) && customAt.getTime() > Date.now())

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-[var(--space-2)]">
        <Button size="sm" variant="outline" aria-label={`Boost ${account.label}`} disabled={account.state === "exhausted"} onClick={() => setOpen(true)}>
          {replaces ? "Boost this one instead" : "Boost"}
        </Button>
        {replaces ? <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{replaces} is boosted now.</span> : null}
      </div>
    )
  }
  return (
    <form
      data-account-boost-form
      className="flex flex-col gap-[var(--space-2)] rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] py-[var(--space-2)]"
      onSubmit={(event) => {
        event.preventDefault()
        start.mutate({ account: account.account, ...(mode === "custom" ? { endsAt: customAt.toISOString() } : {}) }, { onSuccess: () => setOpen(false) })
      }}
    >
      <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">New sessions start on {account.label} until:</p>
      <EndChoice account={account} mode={mode} custom={custom} onMode={setMode} onCustom={setCustom} />
      {start.isError ? <p role="alert" className="text-[length:var(--text-caption1)] text-[var(--system-red)]">{start.error.message}</p> : null}
      <div className="flex gap-[var(--space-2)]">
        <Button size="sm" type="submit" disabled={!valid || start.isPending}>Start boost</Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  )
}

/** When the boost ends: the reset of the window that limits the account, or a time of the operator's own. */
function EndChoice({ account, mode, custom, onMode, onCustom }: {
  account: BoostAccount
  mode: "reset" | "custom"
  custom: string
  onMode: (mode: "reset" | "custom") => void
  onCustom: (value: string) => void
}) {
  const group = `boost-end-${account.account}`
  return (
    <>
      <label className="flex items-center gap-[var(--space-2)] text-[length:var(--text-footnote)]">
        <input type="radio" name={group} checked={mode === "reset"} disabled={!account.resetsAt} onChange={() => onMode("reset")} />
        {account.resetsAt ? `its ${account.window ?? "usage"} window resets, ${expiryLabel(account.resetsAt, Date.now())}` : "its reset (no reset time is known yet)"}
      </label>
      <label className="flex flex-wrap items-center gap-[var(--space-2)] text-[length:var(--text-footnote)]">
        <input type="radio" name={group} checked={mode === "custom"} onChange={() => onMode("custom")} />
        another time
        <Input
          type="datetime-local"
          aria-label="Boost ends at"
          className="w-auto"
          value={custom}
          min={localInputValue(new Date())}
          onFocus={() => onMode("custom")}
          onChange={(event) => { onCustom(event.target.value); onMode("custom") }}
        />
      </label>
    </>
  )
}
