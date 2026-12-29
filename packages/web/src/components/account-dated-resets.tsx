import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { addDatedReset, deleteDatedReset, setDatedResetAutoUse, setDatedResetState, type DatedResetsAnswer } from "@/lib/api-dated-resets"
import type { DatedReset, DatedResetKind, DatedResetsView } from "@/lib/api-engine-limits"
import { expiryLabel } from "@/routes/limits/format"

/**
 * A local Claude account's one-off limit resets, on its card on the Engines page: the ones held with their use-by
 * dates, adding and removing them, and the switch for using them automatically. With nothing held it is one button.
 */

const KINDS: ReadonlyArray<[DatedResetKind, string]> = [["five_hour", "5-hour"], ["weekly", "Weekly"], ["fable", "Fable"], ["full", "Full"]]
const KIND_NAMES = Object.fromEntries(KINDS) as Record<DatedResetKind, string>

const OFFERED_LINES: Record<DatedResetsView["offered"], string> = {
  yes: "Claude Code offers one-off resets on this login.",
  no: "Claude Code does not offer one-off resets on this login, so you are only reminded of them.",
  unknown: "Not known yet whether Claude Code offers one-off resets on this login. Anthropic enables it per account.",
}

const STATE_LINES: Partial<Record<DatedReset["state"], string>> = {
  used: "Used.",
  uncertain: "Could not confirm the use. Check your usage settings on claude.ai. It will not be tried again: marked as not used, you are only reminded of it.",
  "needs-person": "Claude Code did not offer it. Use it yourself on claude.ai.",
}

/** What is shown: nothing that has expired, and a used one only while it could still be taken back. */
export function shownResets(view: DatedResetsView, now: number): DatedReset[] {
  return view.resets.filter((reset) => reset.state !== "expired" && !(reset.state === "used" && Date.parse(reset.useBy) <= now))
}

function useByLine(reset: DatedReset, now: number): string {
  const at = new Date(reset.useBy).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  return `Use by ${at} (${expiryLabel(reset.useBy, now).split(" · ")[0]})`
}

/** What the last write answered stands until a newer reading of the card arrives. */
function useDatedResets(reading: DatedResetsView) {
  const [answer, setAnswer] = useState<{ over: DatedResetsView; view: DatedResetsView }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const write = (request: Promise<DatedResetsAnswer>): Promise<boolean> => {
    setBusy(true)
    setError(undefined)
    return request
      .then((next) => { setAnswer({ over: reading, view: next.datedResets }); return true })
      .catch((failure: unknown) => { setError(failure instanceof Error ? failure.message : "Could not save the change."); return false })
      .finally(() => setBusy(false))
  }
  return { view: answer?.over === reading ? answer.view : reading, busy, error, write }
}

type Write = ReturnType<typeof useDatedResets>["write"]

function ResetRow({ reset, label, busy, write }: { reset: DatedReset; label: string; busy: boolean; write: Write }) {
  const name = `${KIND_NAMES[reset.kind]} reset`
  const note = reset.remindOnly ? "Already tried once, so it is not used automatically. You are only reminded of it." : STATE_LINES[reset.state]
  return (
    <li data-dated-reset={reset.state} className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
      <div className="min-w-0">
        <p className="text-[length:var(--text-footnote)] text-[var(--text-primary)]">{name}</p>
        <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{useByLine(reset, Date.now())}</p>
        {note ? <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{note}</p> : null}
      </div>
      <div className="flex gap-[var(--space-1)]">
        {reset.state === "held" || reset.state === "needs-person" ? (
          <Button size="sm" variant="outline" disabled={busy} aria-label={`Mark the ${name} on ${label} as used`} onClick={() => void write(setDatedResetState(reset.id, "used"))}>Mark used</Button>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} aria-label={`Mark the ${name} on ${label} as held`} onClick={() => void write(setDatedResetState(reset.id, "held"))}>Not used</Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Delete the ${name} on ${label}`} onClick={() => void write(deleteDatedReset(reset.id))}>Delete</Button>
      </div>
    </li>
  )
}

/** A date and time in the reader's time zone, sent as the instant it names. */
function AddForm({ account, busy, write, onDone }: { account: string; busy: boolean; write: Write; onDone: () => void }) {
  const [kind, setKind] = useState<DatedResetKind>("fable")
  const [useBy, setUseBy] = useState("")
  const at = new Date(useBy).getTime()
  const past = !Number.isNaN(at) && at <= Date.now()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void write(addDatedReset(account, kind, new Date(at).toISOString())).then((saved) => { if (saved) onDone() })
  }
  return (
    <form data-dated-reset-form className="flex flex-col gap-[var(--space-2)] rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] py-[var(--space-2)]" onSubmit={submit}>
      <label className="flex flex-col gap-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
        Which reset
        <select aria-label="Kind of reset" className="input input--primary h-[34px] w-full text-[length:var(--text-footnote)]" value={kind} onChange={(event) => setKind(event.target.value as DatedResetKind)}>
          {KINDS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
        Use by
        <Input type="datetime-local" aria-label="Use by" value={useBy} onChange={(event) => setUseBy(event.target.value)} />
      </label>
      {past ? <p role="alert" className="text-[length:var(--text-caption1)] text-[var(--system-red)]">That time has passed.</p> : null}
      <div className="flex gap-[var(--space-2)]">
        <Button size="sm" type="submit" disabled={busy || past || Number.isNaN(at)}>Save reset</Button>
        <Button size="sm" type="button" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  )
}

function AutoUse({ account, label, view, busy, write }: { account: string; label: string; view: DatedResetsView; busy: boolean; write: Write }) {
  return (
    <div className="flex flex-col gap-[var(--space-1)]">
      <div className="flex items-center justify-between gap-[var(--space-3)]">
        <span className="text-[length:var(--text-footnote)] text-[var(--text-primary)]">Use one-off resets automatically</span>
        <Switch checked={view.autoUse} disabled={busy} onCheckedChange={(enabled) => void write(setDatedResetAutoUse(account, enabled))} aria-label={`Use one-off resets automatically on ${label}`} />
      </div>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        Uses a held reset only when waiting gains nothing, or in the last 2 hours before its use-by date. It cannot be undone. Rarely, turning this on can use the weekly 5-hour reset instead.
      </p>
      <p data-dated-reset-offered={view.offered} className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{OFFERED_LINES[view.offered]}</p>
    </div>
  )
}

export function DatedResetsControl({ account, label, reading }: { account: string; label: string; reading: DatedResetsView }) {
  const { view, busy, error, write } = useDatedResets(reading)
  const [adding, setAdding] = useState(false)
  const resets = shownResets(view, Date.now())
  const quiet = !adding && !view.autoUse && resets.length === 0
  return (
    <div data-dated-resets={account} className="flex flex-col gap-[var(--space-2)]">
      {quiet ? null : <p className="text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)]">One-off resets</p>}
      {resets.length > 0 ? (
        <ul className="flex flex-col gap-[var(--space-2)]">
          {resets.map((reset) => <ResetRow key={reset.id} reset={reset} label={label} busy={busy} write={write} />)}
        </ul>
      ) : null}
      {adding ? <AddForm account={account} busy={busy} write={write} onDone={() => setAdding(false)} /> : (
        <div><Button size="sm" variant={quiet ? "ghost" : "outline"} aria-label={`Add a reset on ${label}`} onClick={() => setAdding(true)}>Add a reset</Button></div>
      )}
      {quiet ? null : <AutoUse account={account} label={label} view={view} busy={busy} write={write} />}
      {error ? <p role="alert" className="text-[length:var(--text-caption1)] text-[var(--system-red)]">{error}</p> : null}
    </div>
  )
}
