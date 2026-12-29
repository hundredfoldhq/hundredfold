import { useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react"
import { KeyRound, LoaderCircle, PlugZap, RefreshCw, Trash2 } from "@/components/ui/icon"
import type { NativeGatewayProfile, NativeGatewayProfilesSnapshot } from "@/lib/native-gateway-profiles"
import {
  nativeGatewayProfiles,
  pairAndInstallNativeGateway,
  pairNativeGatewayProfile,
} from "@/lib/native-gateway-bootstrap"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { BrandMark } from "@/components/brand-mark-image"
import { PRODUCT_NAME } from "@/lib/brand"
import { gatewayAddressCandidates } from "@/lib/gateway-address"
import { nativeErrorMessage } from "@/lib/native-error"
import { useCredentialStorageNotice } from "@/lib/native-credential-storage"
import { detectRuntime } from "@/platform/runtime"

const INPUT_SHELL =
  "flex h-11 w-full items-center gap-2 rounded-[var(--radius-md)] bg-surface px-3 shadow-[inset_0_0_0_1px_var(--separator)] transition-[box-shadow] duration-150 [transition-timing-function:var(--ease-smooth)] focus-within:shadow-[inset_0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-fill)]"
const INPUT =
  "min-w-0 flex-1 bg-transparent text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
const LABEL = "text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]"
const PANEL = "rounded-[var(--radius-lg)] bg-surface-secondary p-[var(--space-4)]"
const ACCENT_BUTTON =
  "inline-flex h-11 items-center justify-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent)] px-[var(--space-4)] text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--accent-contrast)] transition-[transform,filter,opacity] duration-150 [transition-timing-function:var(--ease-snappy)] hover:brightness-[1.04] active:scale-[0.96] disabled:opacity-55 disabled:hover:brightness-100 disabled:active:scale-100"
const QUIET_BUTTON =
  "inline-flex min-h-11 items-center justify-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-3)] text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)] transition-[transform,background-color] duration-150 [transition-timing-function:var(--ease-snappy)] hover:bg-[var(--accent-fill)] active:scale-[0.96] disabled:opacity-45"
const ICON_BUTTON =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-tertiary)] transition-[transform,background-color,color] duration-150 [transition-timing-function:var(--ease-snappy)] hover:bg-surface-tertiary hover:text-[var(--system-red)] active:scale-[0.96] disabled:opacity-45"

const LOOPBACK_ORIGIN = "http://127.0.0.1:7779"
const REMOTE_ORIGIN_EXAMPLE = "https://gateway.example.com"

/** A phone's loopback is the phone itself, so only the desktop shell has a gateway to prefill. */
function isMobileShell(): boolean {
  const { os } = detectRuntime()
  return os === "ios" || os === "android"
}

const initialOrigin = () => (isMobileShell() ? "" : LOOPBACK_ORIGIN)

interface FieldsProps { origin: string; code: string; onOrigin: (value: string) => void; onCode: (value: string) => void }

function PairingField({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      <label className={LABEL} htmlFor={id}>{label}</label>
      <div className={INPUT_SHELL}>{children}</div>
    </div>
  )
}

function PairingFields({ origin, code, onOrigin, onCode }: FieldsProps) {
  return (
    <div className="flex flex-col gap-[var(--space-3)]">
      <PairingField id="native-gateway-origin" label="Gateway origin">
        <PlugZap size={16} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden />
        <input
          id="native-gateway-origin" className={INPUT} inputMode="url" spellCheck={false} required
          value={origin} onChange={(event) => onOrigin(event.target.value)} placeholder={isMobileShell() ? REMOTE_ORIGIN_EXAMPLE : LOOPBACK_ORIGIN}
        />
      </PairingField>
      <PairingField id="native-pair-code" label="Pair code">
        <KeyRound size={16} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden />
        <input
          id="native-pair-code" className={`${INPUT} font-[var(--font-code)] uppercase tracking-[0.06em]`} required
          value={code} onChange={(event) => onCode(event.target.value)} autoComplete="one-time-code" placeholder="ABCD-EFGH-JKLM"
        />
      </PairingField>
    </div>
  )
}

function ErrorNote({ message }: { message?: string }) {
  if (!message) return null
  return (
    <p
      role="alert"
      className="rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-footnote)] text-danger-soft-foreground"
    >
      {message}
    </p>
  )
}

/** Where this pairing will be kept, when that is something the person should know. */
function CredentialStorageNote() {
  const notice = useCredentialStorageNotice()
  if (!notice) return null
  return (
    <p role="note" data-testid="credential-storage-notice" className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      {notice}
    </p>
  )
}

export function NativePairingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [origin, setOrigin] = useState(initialOrigin)
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      gatewayAddressCandidates(origin)
      await pairNativeGatewayProfile(origin.trim(), code.trim())
      onOpenChange(false)
      setCode("")
    } catch (reason) {
      setError(nativeErrorMessage(reason, "Pairing failed"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent className="w-[min(420px,calc(100vw-24px))] gap-0 rounded-[var(--radius-xl)] p-2">
        <form onSubmit={(event) => void submit(event)}>
          <div className="p-5">
            <DialogHeader className="gap-2 text-left">
              <DialogTitle>Add gateway</DialogTitle>
              <DialogDescription>Pair another {PRODUCT_NAME} gateway. It stays inactive until you choose it.</DialogDescription>
            </DialogHeader>
            <div className="mt-[var(--space-5)] flex flex-col gap-[var(--space-3)]">
              <PairingFields origin={origin} code={code} onOrigin={setOrigin} onCode={setCode} />
              <CredentialStorageNote />
              <ErrorNote message={error} />
            </div>
          </div>
          <DialogFooter className="rounded-[var(--radius-lg)] bg-surface-secondary p-3 sm:items-center">
            <button type="button" disabled={busy} onClick={() => onOpenChange(false)} className="min-h-11 rounded-[var(--radius-md)] px-4 text-subheadline text-[var(--text-secondary)]">Cancel</button>
            <button type="submit" disabled={busy || !origin.trim() || !code.trim()} className={`${ACCENT_BUTTON} min-w-[132px]`}>
              {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
              {busy ? "Pairing..." : "Pair gateway"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function GatewayRow({ profile, isActive, busy, disabled, onUse, onRemove }: {
  profile: NativeGatewayProfile
  isActive: boolean
  busy: boolean
  disabled: boolean
  onUse: () => void
  onRemove: () => void
}) {
  const host = new URL(profile.origin).host
  return (
    <div className="flex min-h-12 items-center gap-[var(--space-3)] rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] py-[var(--space-2)]">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{profile.name}</div>
        <div className="truncate text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{isActive ? `${host} · last opened` : host}</div>
      </div>
      {busy && <LoaderCircle size={16} role="img" aria-label={`Connecting to ${profile.name}`} className="shrink-0 animate-spin text-[var(--text-tertiary)]" />}
      {!busy && (
        <div className="flex shrink-0 items-center gap-[var(--space-1)]">
          <button type="button" className={QUIET_BUTTON} disabled={disabled} onClick={onUse}>
            {isActive && <RefreshCw size={13} aria-hidden />}
            {isActive ? "Retry" : "Use"}
          </button>
          <button type="button" aria-label={`Remove ${profile.name}`} className={ICON_BUTTON} disabled={disabled} onClick={onRemove}>
            <Trash2 size={15} aria-hidden />
          </button>
        </div>
      )}
    </div>
  )
}

function PairedGateways({ profiles, activeId, busy, onUse, onRemove }: {
  profiles: NativeGatewayProfile[]; activeId?: string; busy?: string; onUse: (id: string) => void; onRemove: (id: string) => void
}) {
  if (profiles.length === 0) return null
  return (
    <div className={`mb-[var(--space-5)] ${PANEL}`}>
      <div className={LABEL}>Paired gateways</div>
      <div className="mt-[var(--space-3)] flex flex-col gap-[var(--space-2)]">
        {profiles.map((profile) => (
          <GatewayRow
            key={profile.id}
            profile={profile}
            isActive={profile.id === activeId}
            busy={busy === profile.id || busy === `remove:${profile.id}`}
            disabled={Boolean(busy)}
            onUse={() => onUse(profile.id)}
            onRemove={() => onRemove(profile.id)}
          />
        ))}
      </div>
    </div>
  )
}

function ScreenHeader({ unreachableName }: { unreachableName?: string }) {
  return (
    <div className="mb-[var(--space-5)] flex items-center gap-[var(--space-3)] px-[var(--space-2)]">
      <BrandMark size={44} className="shrink-0" />
      <div className="min-w-0">
        <h1 className="brand-wordmark text-balance text-[length:var(--text-title3)]">
          {unreachableName ? `Cannot reach ${unreachableName}` : `Connect ${PRODUCT_NAME}`}
        </h1>
        <p className="mt-1 text-pretty text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          {unreachableName
            ? "The gateway is not answering. Start it again, choose another paired gateway, or pair a new one."
            : isMobileShell()
              ? "Enter the HTTPS address of your gateway and the pair code it shows."
              : "Add the gateway running on this computer. HTTP is accepted only for loopback; other gateways require HTTPS."}
        </p>
      </div>
    </div>
  )
}

function PairForm({ titled, busy, error, onSubmit, ...fields }: FieldsProps & {
  titled: boolean; busy?: string; error?: string; onSubmit: (event: FormEvent) => void
}) {
  const pairing = busy === "pair"
  return (
    <form onSubmit={onSubmit} className={`flex flex-col gap-[var(--space-3)] ${PANEL}`}>
      {titled && <div className={LABEL}>Pair another gateway</div>}
      <PairingFields {...fields} />
      <CredentialStorageNote />
      <ErrorNote message={error} />
      <button type="submit" disabled={Boolean(busy) || !fields.origin.trim() || !fields.code.trim()} className={`mt-[var(--space-1)] ${ACCENT_BUTTON}`}>
        {pairing && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
        {pairing ? "Pairing..." : "Pair gateway"}
      </button>
    </form>
  )
}

function ConnectingScreen({ name, starting = false, children }: { name: string; starting?: boolean; children?: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-[var(--space-3)] bg-background p-[var(--space-6)] text-[var(--text-tertiary)]">
      <LoaderCircle size={20} className="animate-spin" aria-hidden />
      <p role="status" className="text-center text-[length:var(--text-footnote)]">
        {starting ? `Starting ${name} on this computer...` : `Connecting to ${name}...`}
      </p>
      {children}
    </main>
  )
}

/** Why the gateway on this computer was not started, and the way to try again. */
function StartFailure({ reason, busy, onRetry }: { reason?: string; busy: boolean; onRetry: () => void }) {
  if (!reason) return null
  return (
    <div role="alert" data-testid="gateway-start-failure" className={`mb-[var(--space-5)] flex flex-col items-start gap-[var(--space-2)] ${PANEL}`}>
      <div className={LABEL}>The gateway was not started</div>
      <p className="max-h-40 w-full overflow-y-auto whitespace-pre-line break-words text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{reason}</p>
      <button type="button" className={QUIET_BUTTON} disabled={busy} onClick={onRetry}>
        <RefreshCw size={13} aria-hidden />
        Try again
      </button>
    </div>
  )
}

const EMPTY_SNAPSHOT: NativeGatewayProfilesSnapshot = { profiles: [], generation: 0, status: "ready", activeReachable: false }
const readEmpty = () => EMPTY_SNAPSHOT
const neverChanges = () => () => {}

/** Everything this screen reads about the paired gateways, in one place. */
function useGatewayScreen() {
  const manager = nativeGatewayProfiles()
  const read = manager?.snapshot ?? readEmpty
  const { profiles, activeId, status, activeReachable, error, startError, notice } = useSyncExternalStore(manager?.subscribe ?? neverChanges, read, read)
  const active = profiles.find((profile) => profile.id === activeId)
  // The ACTIVE gateway failing is what this screen exists for, and activeReachable
  // is what answers that: failedProfileId names the latest failure of any kind.
  const unreachable = activeReachable ? undefined : active
  const starting = status === "starting"
  return { manager, profiles, activeId, active, unreachable, checking: status === "checking" || starting, starting, gatewayError: error, startError, notice }
}

/** Shown from the moment a switch commits until the page starts again on the gateway switched to. */
export function NativeSwitchingScreen() {
  const { active } = useGatewayScreen()
  return <ConnectingScreen name={active?.name ?? "the gateway"} />
}

/** The wait for the active gateway. A start can take a while, so the other paired gateways stay within reach. */
function CheckingScreen({ name, starting, others, busy, onUse, onRemove }: {
  name: string; starting: boolean; others: NativeGatewayProfile[]; busy?: string; onUse: (id: string) => void; onRemove: (id: string) => void
}) {
  return (
    <ConnectingScreen name={name} starting={starting}>
      {starting && others.length > 0 && (
        <div className="mt-[var(--space-5)] w-full max-w-[420px] text-[var(--text-primary)]">
          <PairedGateways profiles={others} busy={busy} onUse={onUse} onRemove={onRemove} />
        </div>
      )}
    </ConnectingScreen>
  )
}

/** Busy key plus error, shared by every action this screen can start. An action begun during another takes both over. */
function useGatewayAction() {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const latest = useRef(0)
  async function run(key: string, action: () => Promise<unknown>) {
    const turn = ++latest.current
    setBusy(key)
    setError(undefined)
    try {
      await action()
    } catch (reason) {
      if (turn === latest.current) setError(nativeErrorMessage(reason, "The gateway did not answer"))
    } finally {
      if (turn === latest.current) setBusy(undefined)
    }
  }
  return { busy, error, run }
}

/**
 * The native window's own gateway surface: shown when the app has no gateway to
 * open yet AND when the remembered one stops answering. The browser's pairing
 * screen belongs to a gateway that replied, so without this a native window that
 * cannot reach its gateway is told to pair with the thing it just failed to talk
 * to, with no way to reach the others it already paired.
 */
export function NativePairingScreen({ onPaired }: { onPaired?: (origin: string) => void }) {
  const { manager, profiles, activeId, active, unreachable, checking, starting, gatewayError, startError, notice } = useGatewayScreen()
  const [origin, setOrigin] = useState(initialOrigin)
  const [code, setCode] = useState("")
  const { busy, error, run } = useGatewayAction()

  function submit(event: FormEvent) {
    event.preventDefault()
    void run("pair", async () => {
      gatewayAddressCandidates(origin)
      const gateway = await pairAndInstallNativeGateway(origin.trim(), code.trim())
      setCode("")
      onPaired?.(gateway)
    })
  }

  if (checking) {
    // A retry of the active gateway is the wait itself, and must not hold the others back.
    return (
      <CheckingScreen
        name={active?.name ?? "the gateway"} starting={starting} others={profiles.filter((profile) => profile.id !== activeId)}
        busy={busy === activeId ? undefined : busy} onUse={(id) => void run(id, () => manager!.select(id))} onRemove={(id) => void run(`remove:${id}`, () => manager!.remove(id))}
      />
    )
  }

  return (
    <main className="h-dvh overflow-y-auto bg-background text-[var(--text-primary)] flex items-start justify-center px-[var(--space-4)] py-[max(var(--safe-top),var(--space-8))]">
      <section className="w-full max-w-[560px] sm:my-auto rounded-[var(--radius-xl)] bg-surface p-[var(--space-6)] shadow-surface">
        <ScreenHeader unreachableName={unreachable?.name} />
        {notice ? <p role="status" data-testid="workspace-notice" className={`mb-[var(--space-5)] text-[length:var(--text-footnote)] text-[var(--text-secondary)] ${PANEL}`}>{notice}</p> : null}
        <StartFailure reason={unreachable ? startError : undefined} busy={Boolean(busy)} onRetry={() => void run(activeId!, () => manager!.retry())} />
        <PairedGateways
          profiles={profiles}
          activeId={activeId}
          busy={busy}
          onUse={(id) => void run(id, () => (id === activeId ? manager!.retry() : manager!.select(id)))}
          onRemove={(id) => void run(`remove:${id}`, () => manager!.remove(id))}
        />
        <PairForm
          titled={profiles.length > 0} origin={origin} code={code} onOrigin={setOrigin} onCode={setCode}
          busy={busy} error={error ?? (unreachable ? gatewayError : undefined)} onSubmit={submit}
        />
      </section>
    </main>
  )
}
