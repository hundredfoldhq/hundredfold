import { useMemo, useState, type FormEvent, type ReactNode } from "react"
import { ChevronDown, KeyRound, Settings, Terminal, Wifi } from "@/components/ui/icon"
import type { AuthState } from "@/lib/auth"
import { AuthStateIcon, AuthStateLabel } from "./auth-motion"
import { BrandMark } from "@/components/brand-mark-image"
import { PRODUCT_NAME } from "@/lib/brand"
import { SignInForm } from "./sign-in-form"

type PairingMode = "code" | "token"
type PairingFlow = "cli" | "web" | null

interface PairingScreenProps {
  authState: Partial<AuthState> | null
  pairing: boolean
  error?: string | null
  onPair: (secret: string, mode: PairingMode) => void
  /** Present only when the instance has accounts: the email-and-password form is offered beside pairing. */
  onSignIn?: (email: string, password: string) => Promise<void>
}

export function PairingScreen({ authState, pairing, error, onPair, onSignIn }: PairingScreenProps) {
  const [code, setCode] = useState("")
  const [mode, setMode] = useState<PairingMode>("code")
  const [flow, setFlow] = useState<PairingFlow>("cli")
  const networkLabel = authState?.networkExposed ? "Private network" : "Local gateway"
  // The exact command that mints a code for THIS gateway. On a non-default
  // instance it carries `-i <instance>`, so a multi-instance operator doesn't
  // pair the wrong one — the single most common cause of "invalid code".
  const instance = authState?.instance
  const pairCommand = instance && instance !== "hundredfold" ? `hundredfold -i ${instance} pair` : "hundredfold pair"
  const visibleError = useMemo(() => {
    if (!error) return null
    if (/expired|invalid/i.test(error) && mode === "token") {
      return "Setup token was not accepted. Paste the current setup token or use a remote access code instead."
    }
    return /expired|invalid/i.test(error)
      ? `${error}. Codes only work on the instance that created them — create one on this instance with "${pairCommand}", then enter it within a few minutes.`
      : error
  }, [error, mode, pairCommand])
  const errorId = visibleError ? "hundredfold-pairing-error" : undefined

  function submit(e: FormEvent) {
    e.preventDefault()
    const trimmed = code.trim()
    if (!trimmed || pairing) return
    onPair(trimmed, mode)
  }

  function switchMode(nextMode: PairingMode) {
    setMode(nextMode)
    setCode("")
  }

  function toggleFlow(nextFlow: Exclude<PairingFlow, null>) {
    setFlow((current) => (current === nextFlow ? null : nextFlow))
  }

  return (
    <main data-auth-screen className="h-dvh overflow-y-auto bg-background text-[var(--text-primary)] flex items-start sm:items-center justify-center px-[var(--space-4)] py-[max(var(--safe-top),var(--space-8))]">
      <section className="w-full max-w-[560px] rounded-[var(--radius-xl)] bg-surface p-[var(--space-6)] shadow-surface">
        <div className="mb-[var(--space-5)] flex items-center gap-[var(--space-3)] px-[var(--space-4)]">
          <BrandMark size={44} className="shrink-0" />
          <div>
            <p className="brand-wordmark text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{PRODUCT_NAME}</p>
            <h1 className="text-balance text-[length:var(--text-title3)] font-[var(--weight-semibold)] tracking-[var(--tracking-normal)]">
              {onSignIn ? "Sign In" : "Pair This Browser"}
            </h1>
            <div className="mt-1 inline-flex items-center gap-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
              <Wifi size={13} aria-hidden />
              {networkLabel}
            </div>
          </div>
        </div>

        {onSignIn && (
          <div className="mb-[var(--space-5)]">
            <SignInForm onSignIn={onSignIn} />
            <p className="mt-[var(--space-5)] px-[var(--space-4)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">
              Or pair this browser
            </p>
          </div>
        )}

        <div className="mb-[var(--space-5)] rounded-[var(--radius-lg)] bg-surface-secondary p-[var(--space-4)]">
          <p className="text-pretty text-[length:var(--text-subheadline)] leading-[var(--leading-relaxed)] text-[var(--text-secondary)]">
            This browser is not paired yet. Choose one way to get a one-time code.
          </p>
          <div className="mt-[var(--space-3)] flex flex-col gap-2">
            <FlowButton
              active={flow === "cli"}
              icon={<Terminal size={16} />}
              title={`Pair with ${PRODUCT_NAME} CLI`}
              controls="hundredfold-pair-cli-flow"
              onClick={() => toggleFlow("cli")}
            />
            {flow === "cli" && (
              <div id="hundredfold-pair-cli-flow" className="animate-auth-reveal rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] py-[var(--space-3)] text-[length:var(--text-footnote)] leading-[var(--leading-relaxed)] text-[var(--text-secondary)]">
                <ol className="flex flex-col gap-[var(--space-2)] text-pretty">
                  <li>1. Run this on the computer where {PRODUCT_NAME} is running.</li>
                  <li>
                    2. <span className="font-[var(--font-code)] text-[var(--text-primary)]">{pairCommand}</span>
                  </li>
                  <li>3. Copy the code it prints and enter the code below.</li>
                </ol>
              </div>
            )}

            <FlowButton
              active={flow === "web"}
              icon={<Settings size={16} />}
              title="Pair from Web Settings"
              controls="hundredfold-pair-web-flow"
              onClick={() => toggleFlow("web")}
            />
            {flow === "web" && (
              <div id="hundredfold-pair-web-flow" className="animate-auth-reveal rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] py-[var(--space-3)] text-[length:var(--text-footnote)] leading-[var(--leading-relaxed)] text-[var(--text-secondary)]">
                <ol className="flex flex-col gap-[var(--space-2)] text-pretty">
                  <li>1. Open the already-paired local dashboard on the computer running {PRODUCT_NAME}.</li>
                  <li>2. Go to Settings &gt; Pairing and press Create pairing code.</li>
                  <li>3. Bring the code back here. Enter the code below.</li>
                </ol>
              </div>
            )}
          </div>
          <p className="mt-[var(--space-3)] text-pretty text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
            The code works once and expires in a few minutes.
          </p>
        </div>

        <form onSubmit={submit} className="flex flex-col gap-[var(--space-3)] rounded-[var(--radius-lg)] bg-surface-secondary p-[var(--space-4)]">
          <label className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]" htmlFor="hundredfold-pairing-code">
            {mode === "code" ? "Remote access code" : "Setup token"}
          </label>
          <div className="flex h-12 w-full items-center gap-2 rounded-[var(--radius-md)] bg-surface px-3 shadow-[inset_0_0_0_1px_var(--separator)] transition-[box-shadow] duration-150 [transition-timing-function:var(--ease-smooth)] focus-within:shadow-[inset_0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-fill)] sm:h-11">
            <KeyRound size={16} className="shrink-0 text-[var(--text-tertiary)]" />
            <input
              id="hundredfold-pairing-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              type={mode === "token" ? "password" : "text"}
              autoComplete="one-time-code"
              spellCheck={false}
              aria-invalid={Boolean(visibleError)}
              aria-describedby={errorId}
              className="min-w-0 flex-1 bg-transparent text-[length:var(--text-body)] font-[var(--font-code)] tracking-[0.06em] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
              placeholder={mode === "code" ? "ABCD-EFGH-JKLM" : "Paste setup token"}
              disabled={pairing}
            />
          </div>

          <button
            type="button"
            onClick={() => switchMode(mode === "code" ? "token" : "code")}
            className="min-h-11 self-start rounded-[var(--radius-sm)] px-[var(--space-2)] text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] transition-[transform,color,background-color] duration-150 [transition-timing-function:var(--ease-snappy)] hover:bg-[var(--accent-fill)] active:scale-[0.96]"
          >
            {mode === "code" ? "Use setup token instead" : "Use remote access code"}
          </button>

          {visibleError && (
            <div id={errorId} role="alert" aria-live="polite" className="animate-auth-reveal rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-footnote)] text-danger-soft-foreground">
              {visibleError}
            </div>
          )}

          <button
            type="submit"
            disabled={pairing || code.trim().length === 0}
            aria-label={pairing ? "Pairing browser" : "Pair Browser"}
            className="mt-[var(--space-2)] inline-flex h-11 items-center justify-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent)] px-[var(--space-4)] text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--accent-contrast)] transition-[transform,filter,opacity] duration-150 [transition-timing-function:var(--ease-snappy)] hover:brightness-[1.04] active:scale-[0.96] disabled:opacity-55 disabled:hover:brightness-100 disabled:active:scale-100"
          >
            <AuthStateIcon busy={pairing} idleIcon={KeyRound} size={16} />
            <AuthStateLabel busy={pairing} idle="Pair Browser" busyText="Pairing..." className="min-w-[6.75rem]" />
          </button>
        </form>
      </section>
    </main>
  )
}

function FlowButton({
  active,
  icon,
  title,
  controls,
  onClick,
}: {
  active: boolean
  icon: ReactNode
  title: string
  controls: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={active}
      aria-controls={controls}
      className="flex min-h-11 w-full items-center gap-[var(--space-3)] rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] text-left text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--separator)] transition-[transform,background-color,box-shadow] duration-150 [transition-timing-function:var(--ease-snappy)] hover:bg-surface-tertiary hover:shadow-[inset_0_0_0_1px_var(--separator),var(--shadow-subtle)] active:scale-[0.96]"
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]">
        {icon}
      </span>
      <span className="min-w-0 flex-1">{title}</span>
      <ChevronDown
        size={15}
        aria-hidden
        className={`shrink-0 text-[var(--text-tertiary)] transition-transform ${active ? "rotate-180" : ""}`}
      />
    </button>
  )
}
