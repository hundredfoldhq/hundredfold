import { useState } from "react"
import { Switch } from "@/components/ui/switch"
import type { WeeklyResetView } from "@/lib/api-engine-limits"
import { setWeeklyReset } from "@/lib/api-weekly-reset"
import { agoLabel, expiryLabel } from "@/routes/limits/format"
import { InlineMessage } from "@/components/ui/inline-message"

/**
 * A local Claude account's weekly 5-hour limit reset, on its card on the Engines page: the switch and one line saying
 * what is known. It never says a reset is available, because that cannot be read.
 */

const STATE_LINES: Record<Exclude<WeeklyResetView["state"], "unknown" | "used">, string> = {
  "not-offered": "Claude Code does not offer /limit-reset on this account.",
  unrecognised: "Claude Code's wording for /limit-reset was not recognised, so it was not entered.",
  "needs-person": "Stopped at a question from Claude Code. Open Claude Code on this account.",
  uncertain: "The last attempt could not be confirmed. The reset may have been used.",
}

export function weeklyResetLine(view: WeeklyResetView, now: number): string {
  if (!view.enabled) return "Off."
  if (view.state !== "unknown" && view.state !== "used") return STATE_LINES[view.state]
  const used = view.lastUsedAt ? `Last used ${agoLabel(view.lastUsedAt, now)}.` : "On. Nothing used yet."
  return view.nextAvailableAt ? `${used} Next available ${expiryLabel(view.nextAvailableAt, now)}.` : used
}

/** What the last switch answered stands until a newer reading of the card arrives. */
function useWeeklyResetSwitch(account: string, reading: WeeklyResetView) {
  const [answer, setAnswer] = useState<{ over: WeeklyResetView; view: WeeklyResetView }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const change = (enabled: boolean) => {
    setBusy(true)
    setError(undefined)
    void setWeeklyReset(account, enabled)
      .then((next) => setAnswer({ over: reading, view: next.weeklyReset }))
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "Could not change the setting."))
      .finally(() => setBusy(false))
  }
  return { view: answer?.over === reading ? answer.view : reading, busy, error, change }
}

export function WeeklyResetControl({ account, label, reading }: { account: string; label: string; reading: WeeklyResetView }) {
  const { view, busy, error, change } = useWeeklyResetSwitch(account, reading)
  return (
    <div data-weekly-reset={account} className="flex flex-col gap-[var(--space-1)]">
      <div className="flex items-center justify-between gap-[var(--space-3)]">
        <span className="text-[length:var(--text-footnote)] text-[var(--text-primary)]">Use the weekly limit reset</span>
        <Switch checked={view.enabled} disabled={busy} onCheckedChange={change} aria-label={`Use the weekly limit reset on ${label}`} />
      </div>
      <p data-weekly-reset-state={view.state} className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{weeklyResetLine(view, Date.now())}</p>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        Resets the 5-hour limit by itself when this account reaches it. It cannot be undone, and the usage still counts towards the weekly limit.
      </p>
      {error ? <InlineMessage level="error" size="caption">{error}</InlineMessage> : null}
    </div>
  )
}
