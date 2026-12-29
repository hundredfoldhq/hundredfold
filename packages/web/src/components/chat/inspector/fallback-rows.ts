import type { FallbackChainOrigin, ResolvedFallbackLink, SessionFallbackChainView } from '@hundredfold/fallback-chain-wire'
import type { OpencodeAccountChoice } from '@/components/chat/opencode-accounts'
import { accountOfModelId } from '@/components/chat/opencode-accounts'
import { UNKNOWN_SESSION_PROFILE } from '@/components/chat/new-chat-helpers'
import { providerOf } from '@/hooks/use-model-registry'
import type { EnginesResponse } from '@/lib/api'
import { engineDisplayName } from '@/lib/engine-names'
import { healthText, skipText } from '@/lib/fallback-format'

/* What the inspector's Fallback block says of a session's chain, apart from how it is drawn. */

/** What the rows are named from: the model registry, and the declared opencode accounts. */
export interface ChainNames {
  registry: EnginesResponse | undefined
  accounts: readonly OpencodeAccountChoice[]
  /** The chat runs on a Claude profile no account declares, which the gateway's link leaves unnamed. */
  undeclaredProfile: boolean
}

export interface ChainRow {
  key: string
  /** The model, as a person reads it. */
  name: string
  /** The engine and the account or provider it runs through. */
  detail: string
  /** The ids behind both, for the row's tooltip. */
  title: string
  /** Its place in the chain; null for the chat's own model, which the chain starts from. */
  step: number | null
  /** The target the session is on now. */
  inUse: boolean
  /** The target the next limit would move it to. */
  next: boolean
  /** Why it is not available now, or null. */
  note: string | null
  /** It is out of play: it cannot serve this session at all. */
  muted: boolean
}

/** "xiaomi/mimo-v2.6-pro" and "opencode-go/mimo-v2.6-pro" both read "mimo-v2.6-pro": where it runs is the row's second line. */
function withoutProvider(label: string): string {
  return label.slice(label.lastIndexOf('/') + 1) || label
}

/** The model's label in the registry, else its id. A link naming no model runs its engine's default. */
function modelName(link: ResolvedFallbackLink, registry: EnginesResponse | undefined): string {
  const entry = registry?.engines[link.engine]
  const id = link.model ?? entry?.defaultModel
  if (!id) return 'Default model'
  return withoutProvider(entry?.models.find((model) => model.id === id)?.label ?? id)
}

/** The login or provider a link runs through: a Claude account, an opencode account or provider; nothing for the rest. */
function accountName(link: ResolvedFallbackLink, { accounts, undeclaredProfile }: ChainNames, own: boolean): string | undefined {
  if (link.engine === 'claude') return link.profile ?? (own && undeclaredProfile ? UNKNOWN_SESSION_PROFILE : 'own login')
  if (link.engine !== 'opencode' || !link.model) return undefined
  return accountOfModelId(link.model, accounts)?.label ?? (providerOf(link.model) || undefined)
}

/** The chain as rows: the chat's own model first, then each link in the order a limit walks them. */
export function chainRows(chain: SessionFallbackChainView, names: ChainNames): ChainRow[] {
  return chain.links.map((link, index) => ({
    key: link.key,
    name: modelName(link, names.registry),
    detail: [engineDisplayName(link.engine), accountName(link, names, index === 0), link.group && index > 0 && 'balanced'].filter(Boolean).join(' · '),
    title: link.label,
    step: index === 0 ? null : index,
    inUse: index === chain.position,
    next: index !== chain.position && link.key === chain.next,
    note: link.skip ? skipText(link.skip, link.skipDetail) : healthText(link.health),
    muted: link.skip !== undefined,
  }))
}

export interface ChainEditorLink {
  /** Whose chain it is: "Reviewer's chain", "the Claude default". */
  name: string
  /** The editor, opened at that chain. */
  to: string
}

interface ChainEmployee {
  name: string
  displayName: string
}

function employeeEditor({ name, displayName }: ChainEmployee): ChainEditorLink {
  return { name: `${displayName}'s chain`, to: `/org?employee=${encodeURIComponent(name)}&edit=fallback` }
}

/** `chain` names the card to show in Settings, spelled as config spells a chain: an engine, or `claude:<account>`. */
function settingsEditor(chain: string, label: string): ChainEditorLink {
  return { name: `the ${label} default`, to: `/settings/engines?chain=${encodeURIComponent(chain)}` }
}

function writtenEditor(source: FallbackChainOrigin['source'], id: string, employee: ChainEmployee | null): ChainEditorLink {
  if (source === 'account') return settingsEditor(`claude:${id}`, `${engineDisplayName('claude')} · ${id}`)
  if (source === 'engine') return settingsEditor(id, engineDisplayName(id))
  return employeeEditor(employee?.name === id ? employee : { name: id, displayName: id })
}

/**
 * The editor of the chain a session follows. A chat on a Claude profile that is not a declared account follows
 * none (an origin with no id): its employee can still be given one, and with no employee there is nothing to edit
 * until the account is declared. It never reads the Claude default, so that is not offered.
 */
export function chainEditorLink(origin: FallbackChainOrigin | undefined, employee: ChainEmployee | null): ChainEditorLink | null {
  if (!origin) return null
  if (origin.id) return writtenEditor(origin.source, origin.id, employee)
  return employee && employeeEditor(employee)
}
