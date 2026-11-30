import type { FallbackChainsResponse } from '@hundredfold/fallback-chain-wire'
import { pickEngine } from '@/lib/account-pick-format'

export interface NewSessionSelectorValue {
  engine?: string
  model?: string
  effortLevel?: string
  /** Declared Claude account the new chat starts on; kept beside the bare engine, never inside it. */
  profile?: string
}

/**
 * The profile value that means "this employee's own login, never balanced". It rides beside the declared account names, so the one
 * composer below sends it as `claude:@own`; an account name starts with a letter or a digit, so it never collides with one.
 */
export const OWN_LOGIN_PROFILE = '@own'

/**
 * Whether a session record says "own login, unbalanced": a local Claude session on no declared profile that the balancer never
 * pinned (every balanced start records `transportMeta.accountPick`, even when the pick is the own login). Whether that is a choice
 * at all is the chain's to say (a home group, else the plain login is all there is), so the caller asks that separately.
 */
export function sessionRunsUnbalanced(session: { engine?: unknown; claudeProfile?: unknown; transportMeta?: unknown } | null | undefined): boolean {
  if (!session || session.engine !== 'claude' || session.claudeProfile) return false
  const meta = session.transportMeta
  return !(meta && typeof meta === 'object' && 'accountPick' in meta && (meta as { accountPick?: unknown }).accountPick)
}

/** The one place the primary profile is composed into the engine string the gateway takes: `claude:<name>`. */
export function composeSessionEngine(engine?: string | null, profile?: string | null): string | undefined {
  if (!engine) return undefined
  return engine === 'claude' && profile ? `claude:${profile}` : engine
}

/**
 * The profile that may actually be sent for a remembered/chosen name: only one
 * confirmed declared (the chains read has loaded and lists it) and only for a
 * local employee. Derived at render and send time — the stored choice itself is
 * never rewritten by this, so browsing a remote employee does not erase it.
 */
export function effectivePrimaryProfile(opts: {
  profile?: string | null
  declared?: readonly string[] | null
  employeeRemote?: boolean
  /** The chat's default option is a balanced split: only then is "own login" a choice beside it. */
  balanced?: boolean
}): string | undefined {
  if (opts.profile === OWN_LOGIN_PROFILE) return opts.balanced && !opts.employeeRemote ? OWN_LOGIN_PROFILE : undefined
  if (!opts.profile || opts.employeeRemote || !opts.declared) return undefined
  return opts.declared.includes(opts.profile) ? opts.profile : undefined
}

/**
 * The declared accounts a new chat may start on: the local ones. The chains read also lists accounts declared on
 * another host, which only a remote employee's fallback can use; the gateway refuses them as a primary.
 */
export function startableProfileNames(chains: Pick<FallbackChainsResponse, 'profiles'> | null | undefined): string[] | undefined {
  return chains?.profiles?.filter((p) => !p.remote).map((p) => p.name)
}

export interface NewSessionEmployeeDefaults {
  name: string
  engine?: string | null
  model?: string | null
  effortLevel?: string | null
}

function cleanSelector(value: NewSessionSelectorValue | undefined): NewSessionSelectorValue {
  const clean = (v: string | null | undefined) => {
    const t = typeof v === 'string' ? v.trim() : ''
    return t ? t : undefined
  }
  const engine = clean(value?.engine)
  return {
    engine,
    model: clean(value?.model),
    effortLevel: clean(value?.effortLevel),
    // A profile only means anything on claude; moving off it clears the choice.
    profile: engine === 'claude' ? clean(value?.profile) : undefined,
  }
}

/**
 * Resolve the selector shown/sent for a new chat.
 *
 * Employee config is the default only while the operator has not manually picked
 * a model/effort in the current composer. Once they do, that explicit choice
 * wins even if they later choose a non-COO employee.
 */
export function resolveNewSessionSelector(opts: {
  selectedEmployee?: NewSessionEmployeeDefaults | null
  storedSelector?: NewSessionSelectorValue
  currentSelector?: NewSessionSelectorValue
  manuallyChanged: boolean
}): NewSessionSelectorValue {
  if (opts.manuallyChanged) return cleanSelector(opts.currentSelector)
  if (opts.selectedEmployee) {
    return cleanSelector({
      engine: opts.selectedEmployee.engine ?? undefined,
      model: opts.selectedEmployee.model ?? undefined,
      effortLevel: opts.selectedEmployee.effortLevel ?? undefined,
    })
  }
  return cleanSelector(opts.storedSelector)
}

export function shouldPersistNewSessionSelector(opts: {
  selectedEmployee?: string | null
  manuallyChanged: boolean
}): boolean {
  return !opts.selectedEmployee || opts.manuallyChanged
}

/**
 * Build the params object for creating a new session via POST /api/sessions.
 * When an employee is selected, include the employee field.
 * When COO is selected (null), omit the employee field entirely.
 */
export function buildNewSessionParams(opts: {
  message: string
  selectedEmployee: string | null
  attachmentIds?: string[]
  /** Engine for the new session (new-chat only). Omit to use the employee/global default. */
  engine?: string | null
  /** Declared Claude account to start on; composed into the engine string here, nowhere else. */
  profile?: string | null
  /** Model id for the new session. */
  model?: string | null
  /** Effort level for the new session (only sent for effort-capable models). */
  effortLevel?: string | null
  /** True when the first message contains speech-to-text-derived content. */
  speech?: boolean
}): Record<string, unknown> {
  const params: Record<string, unknown> = {
    source: 'web',
    prompt: opts.message,
  }

  if (opts.speech) params.speech = true

  if (opts.selectedEmployee) {
    params.employee = opts.selectedEmployee
  }

  if (opts.attachmentIds && opts.attachmentIds.length > 0) {
    params.attachments = opts.attachmentIds
  }

  const engine = composeSessionEngine(opts.engine, opts.profile)
  if (engine) params.engine = engine
  if (opts.model) params.model = opts.model
  if (opts.effortLevel) params.effortLevel = opts.effortLevel

  return params
}

/** Create params for a fresh continuation chat: it inherits the previous
 *  session's primary profile, except for a remote employee, whom the gateway
 *  would refuse it for. */
export function buildFreshChatParams(opts: {
  message: string
  previous: { employee?: string; engine?: string; model?: string; effortLevel?: string; profile?: string }
  employeeRemote?: boolean
}): Record<string, unknown> {
  return buildNewSessionParams({
    message: opts.message,
    selectedEmployee: opts.previous.employee ?? null,
    engine: opts.previous.engine,
    profile: opts.employeeRemote ? undefined : opts.previous.profile,
    model: opts.previous.model,
    effortLevel: opts.previous.effortLevel,
  })
}

/** The label an existing chat shows for a profile its config no longer declares (the record has a key but no name). */
export const UNKNOWN_SESSION_PROFILE = 'Unknown profile'

/** The profile a session record runs on, as a selector value: its name, the unknown label, or undefined for own login. */
export function sessionProfileValue(claudeProfile: { name?: string | null } | null | undefined): string | undefined {
  if (!claudeProfile) return undefined
  return claudeProfile.name ?? UNKNOWN_SESSION_PROFILE
}

/** The pick a new session of the chat's subject (its employee, else the engine) would make now, when its chain opens with a group that holds its own account. */
function startPickOf(chains: FallbackChainsResponse | undefined, employee: string | undefined, engine: 'claude' | 'opencode') {
  const [kind, id] = employee ? ['employee', employee] : ['engine', engine]
  return chains?.subjects?.find((s) => s.kind === kind && s.id === id)?.startPick
}

/** Whether the chat's subject (its employee, else the Claude engine) has a chain opening with a group of Claude accounts that holds its own. An opencode group is the opencode rows' to say. */
export function hasHomeGroup(chains: FallbackChainsResponse | undefined, employee: string | undefined): boolean {
  const pick = startPickOf(chains, employee, 'claude')
  return pick !== undefined && pickEngine(pick) === 'claude'
}

/**
 * The profile a continuation chat starts on: the previous session's declared account, if it is still declared; else, for a session on
 * its own login that the balancer never pinned, the own login again when its chain has a home group (without one the bare engine
 * already is the own login). A balanced session (it has a pick) continues bare, and is balanced again.
 */
export function continuationProfile(
  previous: { profile?: string; ownLogin?: boolean; employee?: string },
  chains: FallbackChainsResponse | undefined,
): string | undefined {
  if (previous.profile) return effectivePrimaryProfile({ profile: previous.profile, declared: startableProfileNames(chains) })
  return previous.ownLogin && hasHomeGroup(chains, previous.employee) ? OWN_LOGIN_PROFILE : undefined
}
