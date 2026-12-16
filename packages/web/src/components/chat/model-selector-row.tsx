import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { useEffect, useState } from 'react'
import type { EnginesResponse } from '@/lib/api'
import { useModelRegistry, engineList, effortLevelsFor, findModel, defaultEffort, clampEffort, contextWindowFor } from '@/hooks/use-model-registry'
import { fmtK, formatContextUsage, type ContextUsage } from '@/lib/context-usage'
import { ModelPicker } from './model-picker'
import { usePrimaryProfiles } from './use-primary-profiles'
import { useOpencodeAccounts } from './use-opencode-accounts'
import { accountOfModelId, accountSelection, opencodeAvailable, type OpencodeAccountChoice } from './opencode-accounts'
import { engineDisplayName } from '@/lib/engine-names'
import { BALANCED_LABEL, MAIN_LOGIN_LABEL, OPENCODE_BALANCED_LABEL, OWN_LOGIN_LABEL, PickerSeparator, PickerText } from './model-picker-panels'
import { OWN_LOGIN_PROFILE } from './new-chat-helpers'

export interface SelectorValue {
  engine?: string
  model?: string
  effortLevel?: string
  /** Declared Claude account the chat runs on; beside the bare engine, never inside it. Absent = own login. */
  profile?: string
}

interface ModelSelectorRowProps {
  /** 'new' = pre-create selection; 'existing' = persisted to the active chat. */
  mode: 'new' | 'existing'
  value: SelectorValue
  onChange: (next: SelectorValue) => void
  /** Shown in 'existing' mode to hint the change applies on the next message. */
  pendingNote?: boolean
  /** Shown in 'existing' mode when a model/effort update is rejected. */
  errorNote?: string
  disabled?: boolean
  /** Put the engine and account on a line of their own: the inspector's column is too narrow for one line to name the model whole. */
  twoLine?: boolean
  /** Most recent turn's input-context token count (session.lastContextTokens),
   *  for the in-dropdown context meter. Omitted/0 → fresh chat (window-only). */
  contextTokens?: number | null
  /** Offer the declared Claude accounts as profiles, in new and existing chats. */
  allowProfiles?: boolean
  /** The chat's employee runs on a remote host, where the gateway refuses a profile: hide the rows. */
  employeeRemote?: boolean
  /** The chat's employee, whose chain says whether a new chat's default option is a balanced split, and what its own login is called. Absent: the Claude engine's own chain. */
  employee?: string
  /** An existing chat: its record says the operator chose the own login unbalanced (`sessionChoseOwnLogin`). With a home group on its chain that is Main login. */
  ownLoginChosen?: boolean
  /** Told the profile the new chat may actually start on: confirmed declared, employee local; undefined otherwise. */
  onEffectiveProfile?: (profile: string | undefined) => void
}

const effortLabelOf = (lvl: string) => lvl.charAt(0).toUpperCase() + lvl.slice(1)

/**
 * The engine to display. Keep the chosen/default one, unless it's an uninstalled engine on a NEW
 * chat — then fall back to the first installed one. Existing chats stay pinned to their
 * (possibly hidden) engine. A NEW chat whose selection resolved to a different (installed) engine
 * because the chosen one is unavailable syncs that back, so the created session is valid.
 */
function useResolvedEngine(registry: EnginesResponse | undefined, mode: 'new' | 'existing', value: SelectorValue, onChange: (next: SelectorValue) => void): string {
  const engines = engineList(registry)
  const preferred = value.engine ?? registry?.default
  const engine =
    mode === 'new' && engines.length > 0 && !engines.some((e) => e.name === preferred)
      ? engines[0].name
      : (preferred ?? '')

  useEffect(() => {
    if (mode !== 'new' || !registry) return
    const pref = value.engine ?? registry.default
    if (engines.length === 0 || engines.some((e) => e.name === pref)) return
    const ne = registry.engines[engine]
    if (!ne) return
    onChange({
      engine,
      model: ne.defaultModel,
      effortLevel: defaultEffort(effortLevelsFor(registry, engine, ne.defaultModel)),
      ...(engine === 'claude' && value.profile ? { profile: value.profile } : {}),
    })
    // `value` itself is a dependency: the pane's own prefill can put the same uninstalled engine back in
    // the same commit as this correction, and only a new selection object says that happened.
  }, [registry, mode, engine, value])
  return engine
}

/** The model the selector shows: the chosen one, else the engine's current/default. */
function shownModelId(registry: EnginesResponse, engine: string, value: SelectorValue): string {
  return value.model ?? findModel(registry, engine, value.model)?.id ?? registry.engines[engine]?.defaultModel ?? ''
}

/** What the selector shows for the current value: the model, its effort levels and its label. */
function describeSelection(registry: EnginesResponse, engine: string, value: SelectorValue) {
  const modelId = shownModelId(registry, engine, value)
  const efforts = effortLevelsFor(registry, engine, modelId)
  const label = registry.engines[engine]?.models.find((m) => m.id === modelId)?.label
  // Only a chosen level is a real selection. With none set the engine sends
  // nothing and runs its own default, so the chip says "Default" instead of
  // naming a tier (medium) the engine will not run.
  const effort = value.effortLevel
  const effortLabel = effort ? effortLabelOf(effort) : efforts.length > 0 ? 'Default' : undefined
  return { modelId, efforts, effort, effortLabel, modelLabel: label ?? modelId ?? 'Model' }
}

/** The chip: `✦ Model · Effort ▾`. */
interface TriggerProps { engineLabel?: string; profileLabel?: string; modelLabel: string; effortLabel: string | undefined; disabled?: boolean }

function triggerName({ engineLabel, profileLabel, modelLabel, effortLabel }: TriggerProps): string {
  return `Model and effort: ${[engineLabel, profileLabel, modelLabel].filter(Boolean).join(' · ')}${effortLabel ? ` · ${effortLabel}` : ''}`
}

/** The inspector's trigger: the model and effort on one line, the engine and account beneath, as the fallback chain below it writes each target. */
function TwoLineTrigger(props: TriggerProps) {
  const { engineLabel, profileLabel, modelLabel, effortLabel, disabled } = props
  return (
    <PopoverTrigger asChild disabled={disabled}>
      <button
        type="button"
        disabled={disabled}
        aria-label={triggerName(props)}
        className="group flex min-h-11 md:min-h-0 min-w-0 max-w-full items-baseline gap-1.5 rounded-[var(--radius-sm)] border-none bg-transparent px-1.5 py-1 text-left text-[length:var(--text-footnote)] transition-colors hover:bg-[var(--fill-secondary)] disabled:cursor-default disabled:opacity-60 cursor-pointer"
      >
        <span aria-hidden className="w-3 shrink-0 text-center text-[var(--accent)] text-[11px] leading-none">✦</span>
        <span className="flex min-w-0 flex-col">
          <span className="[overflow-wrap:anywhere] text-[var(--text-tertiary)]">
            <span className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{modelLabel}</span>
            {effortLabel && ` · ${effortLabel}`}
            <span aria-hidden className="ml-1.5 text-[8px] text-[var(--text-quaternary)] group-hover:text-[var(--text-tertiary)]">▾</span>
          </span>
          <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">{[engineLabel, profileLabel].filter(Boolean).join(' · ')}</span>
        </span>
      </button>
    </PopoverTrigger>
  )
}

function SelectorTrigger(props: TriggerProps) {
  const { engineLabel, profileLabel, modelLabel, effortLabel, disabled } = props
  return (
    <PopoverTrigger asChild disabled={disabled}>
      <button
        type="button"
        disabled={disabled}
        aria-label={triggerName(props)}
        className="group inline-flex min-h-11 md:min-h-0 min-w-0 max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] border-none bg-transparent px-1.5 py-1 text-[length:var(--text-footnote)] transition-colors hover:bg-[var(--fill-secondary)] disabled:cursor-default disabled:opacity-60 cursor-pointer"
      >
        <span aria-hidden className="shrink-0 text-[var(--accent)] text-[11px] leading-none">✦</span>
        {engineLabel && <span data-testid="chip-engine" className="min-w-0 shrink-[4] truncate text-[var(--text-tertiary)]">{engineLabel} ·</span>}
        {profileLabel && (
          // Second to drop on a narrow composer, after the effort level.
          <span data-testid="chip-profile" className="min-w-0 shrink-[8] truncate text-[var(--text-tertiary)] @max-[680px]/composer:hidden">{profileLabel} ·</span>
        )}
        <span className="min-w-0 truncate font-[var(--weight-semibold)] tracking-[-0.2px] text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] transition-colors">{modelLabel}</span>
        {effortLabel && (
          // First thing to drop on a narrow composer (the chip shares a slot with the fallback chip and the context ring, so it gets about a third of the row) — measured against the composer container, so a narrow PANE drops it too, not just a narrow viewport.
          <span className="shrink-0 text-[var(--text-tertiary)] @max-[760px]/composer:hidden">· {effortLabel}</span>
        )}
        <span aria-hidden className="shrink-0 text-[8px] leading-none text-[var(--text-quaternary)] group-hover:text-[var(--text-tertiary)]">▾</span>
      </button>
    </PopoverTrigger>
  )
}

/** Effort — pill row; hidden when the model has no effort levels. */
function EffortRow({ efforts, effort, onPick }: { efforts: string[]; effort: string | undefined; onPick: (level: string) => void }) {
  if (efforts.length === 0) return null
  return (
    <>
      <PickerSeparator />
      <PickerText className="px-2 pt-0.5 pb-1 text-[length:var(--text-caption2)] font-[var(--weight-bold)] uppercase tracking-[0.4px] text-[var(--text-quaternary)]">
        Effort
      </PickerText>
      <PickerText
        data-testid="effort-levels"
        className={`flex gap-1 px-1 pt-0 pb-1 font-normal ${efforts.length > 4 ? 'overflow-x-auto [-webkit-overflow-scrolling:touch]' : ''}`}
      >
        {efforts.map((lvl) => {
          const on = lvl === effort
          return (
            <button
              key={lvl}
              type="button"
              onClick={() => onPick(lvl)}
              aria-pressed={on}
              className={`${efforts.length > 4 ? 'min-w-[56px] shrink-0 px-2' : 'flex-1'} rounded-[var(--radius-sm)] py-1.5 text-center text-[length:var(--text-caption1)] capitalize transition-colors ${
                on
                  ? 'bg-[var(--accent-fill)] font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]'
                  : 'bg-[var(--fill-tertiary)] text-[var(--text-tertiary)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)]'
              }`}
            >
              {lvl}
            </button>
          )
        })}
      </PickerText>
    </>
  )
}

/** Context usage — how full the window is on the most recent turn. Fresh chat (no tokens yet) shows just the window size, no bar. */
function ContextFooter({ usage }: { usage: ContextUsage | null }) {
  if (!usage) return null
  return (
    <>
      <PickerSeparator />
      <PickerText className="px-2 pt-0.5 pb-1.5 font-normal">
        <div className="flex items-center justify-between text-[length:var(--text-caption1)]">
          <span className="text-[var(--text-tertiary)]">Context</span>
          {usage.tokens > 0 ? (
            <span
              className="font-[family-name:var(--font-mono)] tabular-nums text-[var(--text-secondary)]"
              style={usage.color ? { color: usage.color } : undefined}
              title={`${usage.tokens.toLocaleString()} / ${usage.window.toLocaleString()} tokens (${Math.round(usage.rawPct * 100)}%)`}
            >
              {usage.label}
            </span>
          ) : (
            <span className="font-[family-name:var(--font-mono)] tabular-nums text-[var(--text-quaternary)]">
              {fmtK(usage.window)} window
            </span>
          )}
        </div>
        {usage.tokens > 0 && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[var(--fill-tertiary)]">
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.max(usage.pct * 100, 2)}%`, background: usage.color ?? 'var(--accent)' }}
            />
          </div>
        )}
      </PickerText>
    </>
  )
}

/** The notes under the effort row of a persisted chat: a rejected update, or "applies to your next message". */
function SelectorNotes({ mode, errorNote, pendingNote }: Pick<ModelSelectorRowProps, 'mode' | 'errorNote' | 'pendingNote'>) {
  if (mode !== 'existing') return null
  if (errorNote) return <PickerText className="px-2 pt-0 pb-1 text-[length:var(--text-caption2)] font-normal text-[var(--system-red)]">{errorNote}</PickerText>
  if (!pendingNote) return null
  return <PickerText className="px-2 pt-0 pb-1 text-[length:var(--text-caption2)] font-normal italic text-[var(--text-quaternary)]">Applies to your next message</PickerText>
}

/** Keep the chosen profile when a pick stays on claude; drop it when it leaves. */
function withProfile(next: SelectorValue, profile?: string): SelectorValue {
  return next.engine === 'claude' && profile ? { ...next, profile } : next
}

/** The selection for picking a primary profile: claude and its model, with the profile beside it. */
function profileSelection(registry: EnginesResponse, engine: string, modelId: string, value: SelectorValue, profile: string | undefined): SelectorValue {
  if (engine === 'claude') return { engine, model: modelId, effortLevel: value.effortLevel, ...(profile ? { profile } : {}) }
  const ne = registry.engines.claude
  const nextModel = ne?.defaultModel ?? ne?.models[0]?.id
  return { engine: 'claude', model: nextModel, effortLevel: defaultEffort(effortLevelsFor(registry, 'claude', nextModel)), ...(profile ? { profile } : {}) }
}

/** An opencode model's account as the chip names it. */
function opencodeChipLabel(modelId: string, accounts: OpencodeAccountChoice[], balancedAccount: string | undefined): string | undefined {
  const account = accountOfModelId(modelId, accounts)
  // A new chat on the account its group balances from is split by headroom, not pinned to it.
  return account && balancedAccount === account.name ? `${account.label} · ${OPENCODE_BALANCED_LABEL}` : account?.label
}

/**
 * The chip's second segment. Claude has profiles, opencode accounts: another engine shows neither.
 * No profile on Claude is the own login, named. An existing chat shows the profile it runs on, declared or not;
 * a new chat only one it may start on. A remote employee runs on its host's Claude login, which has no name
 * here: no segment. With opencode accounts declared it names the account the model is served through.
 */
type ClaudeChip = { mode: 'new' | 'existing'; employeeRemote?: boolean; effective?: string; own?: string; balanced?: boolean; ownLoginLabel?: string; ownLoginChosen?: boolean }

/** The Claude chip text. No profile is the own login, named: a new chat is balanced when its chain has a group; an existing chat the operator chose it for, on such a chain, is on the Main login. */
function claudeChipLabel(c: ClaudeChip): string {
  const ownLogin = c.ownLoginLabel ?? MAIN_LOGIN_LABEL
  const pinned = c.mode === 'existing' && c.ownLoginChosen && c.balanced
  const plain = c.mode === 'new' && c.balanced ? BALANCED_LABEL : pinned ? ownLogin : OWN_LOGIN_LABEL
  const shown = c.mode === 'new' ? c.effective : c.own
  return (shown === OWN_LOGIN_PROFILE ? ownLogin : shown) ?? plain
}

function chipProfileLabel(o: { engine: string; modelId: string; accounts: OpencodeAccountChoice[]; balancedAccount?: string; claude: ClaudeChip }): string | undefined {
  if (o.engine === 'opencode') return opencodeChipLabel(o.modelId, o.accounts, o.balancedAccount)
  return o.engine === 'claude' && !o.claude.employeeRemote ? claudeChipLabel(o.claude) : undefined
}

/**
 * Engine / Model / Effort selector for the chat composer, rendered as a single
 * "chip" trigger (`✦ Opus 4.8 · High ▾`) that opens one consolidated dropdown:
 * engine header, model radio list, effort pill row, a context-usage footer, and
 * a "Switch engine" affordance. All options come from the live registry
 * (GET /api/engines); nothing is hardcoded.
 *  - Engine: editable in-place; existing chats persist the change for the next turn.
 *  - Model: editable always.
 *  - Effort: editable always; hidden entirely for models with no effort levels.
 * Cascading: changing engine resets model to that engine's default; changing model
 * clamps effort to a level valid for the new model.
 *
 * The model list, search and engine panel are the shared `ModelPicker`; this adds
 * the effort row, notes and context footer around it.
 */
export function ModelSelectorRow({ mode, value, onChange, pendingNote, errorNote, disabled, contextTokens, allowProfiles, employeeRemote, employee, ownLoginChosen, onEffectiveProfile, twoLine }: ModelSelectorRowProps) {
  const { data: registry, isLoading } = useModelRegistry()
  const [open, setOpen] = useState(false)
  const engine = useResolvedEngine(registry, mode, value, onChange)
  const profilesEnabled = Boolean(allowProfiles)
  const { profiles, effective: effectiveProfile, balanced, ownLoginLabel, balancedProvider } = usePrimaryProfiles(profilesEnabled, value.profile, employeeRemote, employee)
  const opencodeAccounts = useOpencodeAccounts(opencodeAvailable(registry))
  // Only a new chat starts a session the balancer picks for; an existing chat shows the account it is on.
  const balancedAccount = mode === 'new' ? opencodeAccounts.find((a) => a.provider === balancedProvider)?.name : undefined
  useEffect(() => { onEffectiveProfile?.(effectiveProfile) }, [onEffectiveProfile, effectiveProfile])
  if (isLoading || !registry) return null

  const { modelId, efforts, effort, effortLabel, modelLabel } = describeSelection(registry, engine, value)
  const pickEngine = (next: string) => {
    const ne = registry.engines[next]
    const nextModel = ne?.defaultModel ?? ne?.models[0]?.id
    onChange(withProfile({ engine: next, model: nextModel, effortLevel: defaultEffort(effortLevelsFor(registry, next, nextModel)) }, value.profile))
  }
  // An account pick is a model pick: the account is whichever provider the model is served through.
  const pickAccount = (account: string | undefined) => onChange(accountSelection(registry, opencodeAccounts, account, (m) => effortLevelsFor(registry, 'opencode', m), defaultEffort))
  const pickProfile = (profile: string | undefined) => onChange(profileSelection(registry, engine, modelId, value, profile))
  const pickModel = (next: string) => onChange(withProfile({ engine, model: next, effortLevel: clampEffort(effortLevelsFor(registry, engine, next), value.effortLevel) }, value.profile))

  const profileLabel = chipProfileLabel({ engine, modelId, accounts: opencodeAccounts, balancedAccount, claude: { mode, employeeRemote, effective: effectiveProfile, own: value.profile, balanced, ownLoginLabel, ownLoginChosen } })

  const Trigger = twoLine ? TwoLineTrigger : SelectorTrigger

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Trigger engineLabel={engineDisplayName(engine)} profileLabel={profileLabel} modelLabel={modelLabel} effortLabel={effortLabel} disabled={disabled} />
      <PopoverContent
        aria-label="Model and effort"
        side="top"
        align="start"
        sideOffset={8}
        className="max-h-[70vh] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[var(--radius-lg)] p-1.5"
      >
        <ModelPicker registry={registry} engine={engine} modelId={modelId} onPickEngine={pickEngine} onPickModel={(next) => { pickModel(next); setOpen(false) }} profiles={profilesEnabled ? profiles : undefined} profile={mode === 'existing' ? value.profile : effectiveProfile} balanced={mode === 'new' && balanced} ownLoginLabel={ownLoginLabel} onPickProfile={profilesEnabled ? pickProfile : undefined} accounts={opencodeAccounts} onPickAccount={pickAccount} balancedAccount={balancedAccount}>
          <EffortRow efforts={efforts} effort={effort} onPick={(level) => onChange(withProfile({ engine, model: modelId, effortLevel: level }, value.profile))} />
          <SelectorNotes mode={mode} errorNote={errorNote} pendingNote={pendingNote} />
          <ContextFooter usage={formatContextUsage(contextTokens, contextWindowFor(registry, engine, modelId))} />
        </ModelPicker>
      </PopoverContent>
    </Popover>
  )
}
