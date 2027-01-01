import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CheckIcon, ChevronLeftIcon } from "@/components/ui/icon"
import { accountBadgeText, accountOfModel, useAccountLabels, useAccountProviders } from '@/hooks/account-labels'
import { providerOf, providerLabel } from '@/hooks/use-model-registry'
import type { EngineRegistryEntry, ModelInfo } from '@/lib/api'
import { engineDisplayName } from '@/lib/engine-names'
import type { ModelList } from './use-model-list'
import type { OpencodeAccountChoice } from './opencode-accounts'
import { OWN_LOGIN_PROFILE } from './new-chat-helpers'

const SECTION_LABEL = 'px-2 pt-0.5 pb-1 text-[length:var(--text-caption2)] font-[var(--weight-bold)] uppercase tracking-[0.4px] text-[var(--text-quaternary)]'
const ROW_BASE = 'flex w-full cursor-pointer items-center rounded-[var(--radius-sm)] border-none text-left outline-none hover:bg-[var(--fill-secondary)] focus-visible:bg-[var(--fill-secondary)]'

/** A divider between the picker's groups. */
export function PickerSeparator() {
  return <div role="separator" className="-mx-1.5 my-1 h-px bg-[var(--separator)]" />
}

/** A line of text in the picker (a heading, a note); not a row. */
export function PickerText({ className, children, ...rest }: { className?: string; children?: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return <div className={className} {...rest}>{children}</div>
}

/** A row that does something: the picker's buttons (Back, Switch engine, Refresh, Show more). */
export function PickerButton({ onClick, className, children }: { onClick: () => void; className: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`${ROW_BASE} bg-transparent ${className}`}>
      {children}
    </button>
  )
}

/** The panel's "Back" row. */
export function BackRow({ onBack }: { onBack: () => void }) {
  return (
    <PickerButton onClick={onBack} className="gap-1 py-1.5 pl-1.5 pr-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      <ChevronLeftIcon aria-hidden className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
      <span className="flex-1">Back</span>
    </PickerButton>
  )
}

/** A finger opens the picker without the keyboard coming up over it: only a fine pointer puts the cursor in the field. */
export const focusFieldOnOpen = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches

/** The index the arrow keys start from: the selected model when it is listed, else the first row. */
function startIndex(models: ModelInfo[], modelId: string): number {
  return Math.max(0, models.findIndex((m) => m.id === modelId))
}

/** One model option: label, provider badge, accent check on the selected. */
function ModelOption({ id, model, selected, active, onPick, onActivate }: { id: string; model: ModelInfo; selected: boolean; active: boolean; onPick: () => void; onActivate: () => void }) {
  const provider = providerOf(model.id)
  // An account model reads as its account, not as the alias provider id it is staged under.
  const labels = useAccountLabels()
  const account = accountOfModel(model, provider, useAccountProviders())
  const badge = account ? accountBadgeText(account, labels) : provider ? providerLabel(provider) : ''
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-active={active ? '' : undefined}
      onPointerMove={active ? undefined : onActivate}
      // Focus stays in the field: a press must not move it onto the row.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      className={`${ROW_BASE} justify-between gap-2 py-1.5 pl-2 pr-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)] ${active ? 'bg-[var(--fill-secondary)]' : ''} ${selected ? 'font-[var(--weight-semibold)] text-[var(--text-primary)]' : ''}`}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate">{model.label}</span>
        {badge && (
          <span
            data-account-badge={account}
            className="shrink-0 rounded bg-[var(--fill-tertiary)] px-1 py-0.5 text-[length:var(--text-caption2)] text-[var(--text-tertiary)]"
          >
            {badge}
          </span>
        )}
      </span>
      {selected && <CheckIcon aria-hidden className="size-3.5 shrink-0 text-[var(--accent)]" />}
    </div>
  )
}

/** The active option of the list and what moves it: the arrows, and Enter to pick it. */
function useActiveOption(list: ModelList, modelId: string, onPickModel: (model: string) => void) {
  const models = list.visibleModels
  const [cursor, setCursor] = useState<{ query: string; index: number }>({ query: list.query, index: startIndex(models, modelId) })
  // A new search starts again from its first match.
  const index = Math.min(cursor.query === list.query ? cursor.index : 0, Math.max(0, models.length - 1))
  const move = (to: number) => setCursor({ query: list.query, index: Math.max(0, Math.min(models.length - 1, to)) })
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (models.length === 0) return
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(index + 1),
      ArrowUp: () => move(index - 1),
      Enter: () => onPickModel(models[index].id),
      ...(e.ctrlKey ? { Home: () => move(0), End: () => move(models.length - 1) } : {}),
    }
    if (!keys[e.key]) return
    e.preventDefault()
    keys[e.key]()
  }
  return { models, index, move, onKeyDown }
}

/**
 * The search field and the models it filters, as an ARIA 1.2 combobox over a listbox: the field is the
 * `combobox` and keeps focus; ArrowUp/Down (and Home/End) move the active option, which the field names with
 * `aria-activedescendant`; Enter picks it. Escape is not handled here, so it reaches the popover, which closes
 * and returns focus to its trigger. With no model to offer the listbox is not rendered and the field reports
 * itself collapsed.
 */
function ModelCombobox({ list, modelId, onPickModel }: { list: ModelList; modelId: string; onPickModel: (model: string) => void }) {
  const baseId = useId()
  const listId = `${baseId}-models`
  const { models, index, move, onKeyDown } = useActiveOption(list, modelId, onPickModel)
  const has = models.length > 0
  const optionId = (i: number) => `${baseId}-option-${i}`
  const activeModel = models[index]?.id

  // Only when the active row moves: on every render, a reader who has scrolled down to "Switch engine" is pulled back.
  useEffect(() => {
    if (has) document.getElementById(optionId(index))?.scrollIntoView?.({ block: 'nearest' })
  }, [has, index, activeModel, list.query])

  return (
    <>
      <div className="px-1 pb-1 pt-0">
        <input
          type="text"
          role="combobox"
          aria-label="Search models"
          aria-autocomplete="list"
          aria-expanded={has}
          aria-controls={has ? listId : undefined}
          aria-activedescendant={has ? optionId(index) : undefined}
          autoComplete="off"
          spellCheck={false}
          data-model-search
          autoFocus={focusFieldOnOpen()}
          value={list.query}
          onChange={(e) => list.setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search models…"
          className="w-full rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-2 py-1.5 text-[length:var(--text-footnote)] text-[var(--text-primary)] placeholder:text-[var(--text-quaternary)] outline-none focus:bg-[var(--fill-secondary)]"
        />
      </div>
      {has ? (
        <div id={listId} role="listbox" aria-label="Models">
          {models.map((m, i) => (
            <ModelOption key={m.id} id={optionId(i)} model={m} selected={m.id === modelId} active={i === index} onPick={() => onPickModel(m.id)} onActivate={() => move(i)} />
          ))}
        </div>
      ) : (
        <PickerText role="status" className="px-2 py-1.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
          No models match “{list.trimmedQuery}”.
        </PickerText>
      )}
    </>
  )
}

/** The model search and short list of one engine, under an engine header. */
export function ModelListPanel({ engine, accountLabel, modelId, list, onPickModel }: {
  engine: string
  /** The opencode account whose models these are, when accounts are declared. */
  accountLabel?: string
  modelId: string
  list: ModelList
  onPickModel: (model: string) => void
}) {
  return (
    <>
      <PickerText className={`${SECTION_LABEL} pt-1 pb-1.5`}>
        Engine · {engineDisplayName(engine)}{accountLabel ? ` · ${accountLabel}` : ''}
      </PickerText>
      {list.models.length === 0 ? (
        <PickerText className="px-2 py-1.5 text-[length:var(--text-caption1)] leading-snug text-[var(--text-secondary)]">
          No models discovered yet.
        </PickerText>
      ) : (
        <>
          <ModelCombobox list={list} modelId={modelId} onPickModel={onPickModel} />
          {list.showExpandToggle && (
            <PickerButton onClick={list.toggleExpanded} className="px-2 py-1.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
              {list.expandLabel}
            </PickerButton>
          )}
        </>
      )}
    </>
  )
}

/** One engine row in the engine panel: a toggle button that says whether it is the engine shown. */
function EngineRow({ label, on, onPick }: { label: string; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={on}
      className={`${ROW_BASE} bg-transparent justify-between py-1.5 pl-2 pr-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]`}
    >
      <span className={on ? 'font-[var(--weight-semibold)] text-[var(--text-primary)]' : undefined}>
        {label}
      </span>
      {on && <CheckIcon aria-hidden className="size-3.5 shrink-0 text-[var(--accent)]" />}
    </button>
  )
}

/** What an opencode account's row says when new sessions of the chat's subject are balanced from it. */
export const OPENCODE_BALANCED_LABEL = 'balanced by headroom'

type OpencodeRows = { accounts: OpencodeAccountChoice[]; shown: string | undefined; hasOther: boolean; /** The account new sessions are balanced from: its row says so. */ balanced?: string; onChoose: (account: string | undefined) => void }

/** opencode, listed once per declared account (and once for the models no account serves, if there are any). */
function opencodeRowsOf(opencode: OpencodeRows, engine: string) {
  const name = engineDisplayName('opencode')
  const on = engine === 'opencode'
  return [
    ...(opencode.hasOther ? [<EngineRow key="opencode" label={`${name} · Other providers`} on={on && opencode.shown === undefined} onPick={() => opencode.onChoose(undefined)} />] : []),
    ...opencode.accounts.map((a) => (
      <EngineRow key={`opencode:${a.name}`} label={`${name} · ${a.label}${opencode.balanced === a.name ? ` · ${OPENCODE_BALANCED_LABEL}` : ''}`} on={on && opencode.shown === a.name} onPick={() => opencode.onChoose(a.name)} />
    )),
  ]
}

/** The plain Claude row's name: the own login, or the balanced split when the subject's chain opens with a group holding it. */
export const OWN_LOGIN_LABEL = 'Own login'
export const MAIN_LOGIN_LABEL = 'Main login'
export const BALANCED_LABEL = 'Balanced (by headroom)'

/** Claude, listed once per profile; the plain row is the employee's/gateway's own login, named as such, or "Balanced" when a group spreads new sessions by headroom (it sends no profile either way). */
function claudeRowsOf(profiles: string[], profile: string | undefined, engine: string, split: { balanced?: boolean; ownLoginLabel?: string }, onChooseProfile: (profile: string | undefined) => void) {
  const { balanced, ownLoginLabel } = split
  const name = engineDisplayName('claude')
  return [
    <EngineRow key="claude" label={`${name} · ${balanced ? BALANCED_LABEL : OWN_LOGIN_LABEL}`} on={engine === 'claude' && !profile} onPick={() => onChooseProfile(undefined)} />,
    // Beside the balanced split, the own login alone: with no group the plain row above already is that.
    ...(balanced ? [<EngineRow key="claude:@own" label={`${name} · ${ownLoginLabel ?? MAIN_LOGIN_LABEL}`} on={engine === 'claude' && profile === OWN_LOGIN_PROFILE} onPick={() => onChooseProfile(OWN_LOGIN_PROFILE)} />] : []),
    ...profiles.map((p) => (
      <EngineRow key={`claude:${p}`} label={`${name} · ${p}`} on={engine === 'claude' && profile === p} onPick={() => onChooseProfile(p)} />
    )),
  ]
}

/** The engine list: pick one to browse its models. With declared Claude accounts, Claude is listed once per profile;
 *  with declared opencode accounts, opencode is listed once per account. */
export function EnginePanel({ engines, engine, onBack, onChoose, onRefresh, profiles, profile, balanced, ownLoginLabel, onChooseProfile, opencode }: {
  engines: EngineRegistryEntry[]
  engine: string
  onBack: () => void
  onChoose: (engine: string) => void
  onRefresh: () => void
  /** Declared Claude account names; empty/absent leaves the panel exactly as before. */
  profiles?: string[]
  profile?: string
  /** The plain Claude row is the balanced split, not the own login. */
  balanced?: boolean
  /** What the own-login row beside the balanced split is called: "Main login", or "Own login" when the employee's own login is a named profile. */
  ownLoginLabel?: string
  onChooseProfile?: (profile: string | undefined) => void
  /** Declared opencode accounts; absent or empty leaves opencode as one row. */
  opencode?: OpencodeRows
}) {
  const rowsOf = (e: EngineRegistryEntry) => {
    if (e.name === 'opencode' && opencode?.accounts.length) return opencodeRowsOf(opencode, engine)
    if (e.name === 'claude' && profiles?.length && onChooseProfile) return claudeRowsOf(profiles, profile, engine, { balanced, ownLoginLabel }, onChooseProfile)
    return [<EngineRow key={e.name} label={engineDisplayName(e.name)} on={e.name === engine} onPick={() => onChoose(e.name)} />]
  }
  return (
    <>
      <BackRow onBack={onBack} />
      <PickerText className={SECTION_LABEL}>Switch engine</PickerText>
      <div role="group" aria-label="Engines">{engines.flatMap(rowsOf)}</div>
      <PickerSeparator />
      <PickerButton onClick={onRefresh} className="px-2 py-1.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        ↻ Refresh models
      </PickerButton>
    </>
  )
}
