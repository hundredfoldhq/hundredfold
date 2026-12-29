import { useEffect, useState, type FormEvent } from "react"
import { AccountPageFrame, passwordProblem, PasswordFields } from "@/components/auth/account-page-parts"
import { LINK_UNUSABLE, submitClass } from "@/components/auth/account-form-parts"
import { AuthStateIcon, AuthStateLabel } from "@/components/auth/auth-motion"
import { useLinkFlow } from "@/components/auth/use-link-flow"
import { SignedInGate } from "@/components/auth/signed-in-notice"
import { Check } from "@/components/ui/icon"
import { gatewayTransport } from "@/lib/gateway-transport"
import { accountsApi, forgetFragmentToken, takeFragmentToken, type ResetInspectWire } from "@/lib/accounts-api"
import { Banner } from "@/components/ui/banner"

export default function ResetPage() {
  // Read and cleared from the address bar at once, before the gate asks who is signed in; kept for the flow.
  const [token] = useState(takeFragmentToken)
  useEffect(() => forgetFragmentToken, [])
  return <SignedInGate><ResetFlow token={token} /></SignedInGate>
}

function ResetFlow({ token }: { token: string | null }) {
  const flow = useLinkFlow(accountsApi.inspectReset, token)
  const { phase } = flow

  if (phase.kind === "loading") {
    return (
      <AccountPageFrame title="Checking your link">
        <p role="status" className="px-[var(--space-4)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">Checking this link...</p>
      </AccountPageFrame>
    )
  }
  if (phase.kind === "unusable") {
    return (
      <AccountPageFrame title="Reset password">
        <Banner level="error" aria-live="polite" className="animate-auth-reveal">{LINK_UNUSABLE}</Banner>
      </AccountPageFrame>
    )
  }
  if (phase.kind === "failed") {
    return (
      <AccountPageFrame title="Reset password">
        <div className="flex flex-col gap-[var(--space-3)]">
          <Banner level="error" aria-live="polite" className="animate-auth-reveal">{flow.failedText}</Banner>
          <button type="button" onClick={() => void flow.retry()} disabled={flow.retryBlocked} className={submitClass}>
            Try again
          </button>
        </div>
      </AccountPageFrame>
    )
  }
  return <ResetForm info={phase.info} submit={flow.submit} />
}

function ResetForm({ info, submit }: { info: ResetInspectWire; submit: (run: (token: string) => Promise<unknown>) => Promise<string | null> }) {
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const problem = passwordProblem(password, confirm)
  const message = failure ?? (attempted ? problem : null)

  async function complete(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setAttempted(true)
    if (problem) return
    setBusy(true)
    setFailure(null)
    const error = await submit((token) => accountsApi.completeReset(token, password))
    if (error) {
      setFailure(error)
      setBusy(false)
      return
    }
    gatewayTransport().navigate(gatewayTransport().httpUrl("/"))
  }

  return (
    <AccountPageFrame title="Choose a new password" subtitle={info.email}>
      <form onSubmit={complete} aria-label="Reset password" noValidate className="flex flex-col gap-[var(--space-3)] rounded-[var(--radius-lg)] bg-surface-secondary p-[var(--space-4)]">
        <PasswordFields
          idPrefix="hundredfold-reset"
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
          disabled={busy}
          invalid={Boolean(message)}
          describedBy={message ? "hundredfold-reset-error" : undefined}
        />
        {message && <Banner level="error" id="hundredfold-reset-error" aria-live="polite" className="animate-auth-reveal">{message}</Banner>}
        <button type="submit" disabled={busy} aria-label={busy ? "Saving your password" : "Set password"} className={submitClass}>
          <AuthStateIcon busy={busy} idleIcon={Check} size={16} />
          <AuthStateLabel busy={busy} idle="Set password" busyText="Saving..." className="min-w-[7rem]" />
        </button>
      </form>
    </AccountPageFrame>
  )
}
