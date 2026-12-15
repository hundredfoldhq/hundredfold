import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { finishGoogle, startGoogle } from "@/lib/google-calendar-api"
import { cn } from "@/lib/utils"
import { FIELD_CLASS } from "../shared"
import type { GoogleCalendarActions } from "./use-google-calendar"

/**
 * Connecting, in the two steps it takes: Google sends the browser to a `127.0.0.1` address that nothing serves, and
 * the address itself is what the gateway needs, so it is pasted back.
 */
export function ConnectSteps({ label, actions, ownApp }: {
  label: string
  actions: GoogleCalendarActions
  /** True for whoever set up the Google app; to anyone else it is the instance's. */
  ownApp: boolean
}) {
  const [attempt, setAttempt] = useState<{ authUrl: string; state: string }>()
  const [pasted, setPasted] = useState("")

  const begin = () => void actions.run(async () => setAttempt(await startGoogle()))

  if (!attempt) {
    return (
      <div>
        <Button disabled={actions.busy} onClick={begin}>
          {label}
        </Button>
      </div>
    )
  }

  async function connect(state: string) {
    const connected = await actions.run(() => finishGoogle(state, pasted.trim()))
    if (!connected) return
    setAttempt(undefined)
    setPasted("")
  }

  return (
    <ol aria-label={label} className="flex flex-col gap-[var(--space-4)]">
      <li className="flex flex-col items-start gap-[var(--space-2)]">
        <h3 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">1. Allow access</h3>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          Sign in to Google and allow access. If Google says the app is unverified, choose Advanced, then continue: it is
          {ownApp ? " your own app." : " this instance's app, set up by its owner."}
        </p>
        <Button asChild variant="secondary">
          <a href={attempt.authUrl} target="_blank" rel="noopener noreferrer">Open Google</a>
        </Button>
      </li>
      <PasteBack pasted={pasted} onPaste={setPasted} busy={actions.busy} onConnect={() => void connect(attempt.state)} />
      <li className="list-none">
        {/* An attempt lasts ten minutes, and only the newest one counts: this gets a fresh link. */}
        <Button variant="link" size="xs" disabled={actions.busy} onClick={begin} className="max-md:!h-10">Start again</Button>
      </li>
    </ol>
  )
}

function PasteBack({ pasted, onPaste, busy, onConnect }: { pasted: string; onPaste: (value: string) => void; busy: boolean; onConnect: () => void }) {
  return (
    <li className="flex flex-col gap-[var(--space-2)]">
      <h3 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">2. Paste the address back</h3>
      <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Google then opens a page that does not load. That is expected. Copy the whole address from the browser bar and
        paste it here.
      </p>
      <form
        className="flex flex-col gap-[var(--space-2)] sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault()
          onConnect()
        }}
      >
        <Input
          aria-label="Address from the browser bar"
          placeholder="http://127.0.0.1:…"
          value={pasted}
          onChange={(event) => onPaste(event.target.value)}
          className={cn(FIELD_CLASS, "min-w-0 flex-1 font-mono")}
        />
        <Button type="submit" disabled={busy || !pasted.trim()}>Connect</Button>
      </form>
    </li>
  )
}
