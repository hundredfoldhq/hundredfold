import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { AppsApiError, appsApi } from '@/apps/api'
import type { AppSettings, SecretState, SettingSpec } from '@/apps/types'
import { FieldRow, SettingsInput, ToggleSwitch } from '../shared'
import { useAroundAppsWrite } from './config-write'

/**
 * The settings form of one app, drawn from the schema it declares (FR-036). A secret is shown as set or not and is
 * never filled in: the gateway does not send it, and a secret left empty is kept as it is.
 */
type Draft = Record<string, string | boolean>

function isSecretState(value: unknown): value is SecretState {
  return typeof value === 'object' && value !== null && typeof (value as SecretState).set === 'boolean'
}

/** A stored value that names an environment variable, as the gateway reads one. Any type of setting may hold it. */
const isReference = (value: unknown): value is string => typeof value === 'string' && /^\$\{[A-Za-z_]\w*\}$/.test(value)

type Spec<T extends SettingSpec['type']> = Extract<SettingSpec, { type: T | 'text' | 'url' }>

const textDraft = (spec: Spec<'text'>, stored: unknown): string => (typeof stored === 'string' ? stored : spec.default ?? '')

const DRAFTS: { [T in SettingSpec['type']]: (spec: never, stored: unknown) => string | boolean } = {
  secret: () => '',
  boolean: (spec: Extract<SettingSpec, { type: 'boolean' }>, stored) => (typeof stored === 'boolean' ? stored : spec.default ?? false),
  number: (spec: Extract<SettingSpec, { type: 'number' }>, stored) => {
    if (stored !== undefined && stored !== null) return String(stored)
    return spec.default === undefined ? '' : String(spec.default)
  },
  text: textDraft,
  url: textDraft,
}

function draftValue(spec: SettingSpec, stored: unknown): string | boolean {
  if (spec.type !== 'secret' && isReference(stored)) return stored
  return (DRAFTS[spec.type] as (spec: SettingSpec, stored: unknown) => string | boolean)(spec, stored)
}

/** What each field starts as: the stored value, else the spec's default. Secrets start empty. */
export function draftOf(settings: AppSettings): Draft {
  return Object.fromEntries(Object.entries(settings.schema).map(([key, spec]) => [key, draftValue(spec, settings.values[key])]))
}

/** What one field sends, or `undefined` to leave it out: an empty secret is kept, an empty number or URL cleared. */
function sentValue(spec: SettingSpec, entry: string | boolean | undefined): unknown {
  if (isReference(entry)) return entry
  if (spec.type === 'boolean') return entry === true
  const text = typeof entry === 'string' ? entry : ''
  if (spec.type === 'text') return text
  if (text.trim() === '') return undefined
  if (spec.type !== 'number') return text
  // Text that is no number goes as it is, for the gateway to refuse: NaN would arrive as null, which removes the setting.
  return Number.isFinite(Number(text)) ? Number(text) : text
}

/** The body of the PUT. */
export function valuesOf(schema: Record<string, SettingSpec>, draft: Draft): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, spec]) => {
      const value = sentValue(spec, draft[key])
      return value === undefined ? [] : [[key, value]]
    }),
  )
}

function secretHint(spec: SettingSpec, state: unknown): string {
  const base = spec.help ? `${spec.help} ` : ''
  if (!isSecretState(state) || !state.set) return `${base}Not set.`
  return `${base}${state.envRef ? `Set, from ${state.envRef}.` : 'Set. Leave empty to keep it.'}`
}

function hintOf(spec: SettingSpec, stored: unknown, draft: string | boolean): string | undefined {
  if (spec.type === 'secret') return secretHint(spec, stored)
  if (spec.type !== 'boolean' || !isReference(draft)) return spec.help
  return `${spec.help ? `${spec.help} ` : ''}Set from ${draft}. Using the switch replaces that.`
}

const INPUT_TYPES = { secret: 'password', number: 'number', url: 'url', text: 'text' } as const

function FieldControl({ spec, draft, stored, onChange }: { spec: SettingSpec; draft: string | boolean; stored: unknown; onChange: (value: string | boolean) => void }) {
  if (spec.type === 'boolean') return <ToggleSwitch checked={draft === true} onChange={onChange} ariaLabel={spec.label} />
  const placeholder = spec.type === 'secret' && isSecretState(stored) && stored.set ? '••••••••' : undefined
  return (
    <SettingsInput
      // A number field cannot show the name of a variable.
      type={spec.type === 'number' && isReference(stored) ? 'text' : INPUT_TYPES[spec.type]}
      value={typeof draft === 'string' ? draft : ''}
      onChange={onChange}
      placeholder={placeholder}
      min={spec.type === 'number' ? spec.min : undefined}
    />
  )
}

function Field({ name, spec, draft, stored, invalid, onChange }: {
  name: string
  spec: SettingSpec
  draft: string | boolean
  stored: unknown
  invalid: string | null
  onChange: (value: string | boolean) => void
}) {
  const hint = hintOf(spec, stored, draft)
  return (
    <div data-setting={name} data-invalid={invalid ? '' : undefined}>
      <FieldRow label={spec.label} hint={hint}>
        <FieldControl spec={spec} draft={draft} stored={stored} onChange={onChange} />
      </FieldRow>
      {invalid ? (
        <p role="alert" className="pb-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">
          {name}: {invalid}
        </p>
      ) : null}
    </div>
  )
}

type Refusal = { key?: string; message: string }

function refusalOf(error: unknown): Refusal {
  if (error instanceof AppsApiError) return { key: error.key, message: error.message }
  return { message: error instanceof Error ? error.message : String(error) }
}

/** Saving one app's settings: what the form shows of it, and the save itself. */
function useSettingsSave(appId: string, settings: AppSettings, draft: Draft, onSaved: (next: AppSettings) => void) {
  const aroundWrite = useAroundAppsWrite()
  const [busy, setBusy] = useState(false)
  // The gateway refuses a whole save for one key; it is named, beside its field and above the form.
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [saved, setSaved] = useState(false)
  const save = async () => {
    setBusy(true)
    setRefusal(null)
    setSaved(false)
    try {
      const next = await aroundWrite(() => appsApi.saveSettings(appId, valuesOf(settings.schema, draft)))
      onSaved(next)
      setSaved(true)
    } catch (error) {
      setRefusal(refusalOf(error))
    } finally {
      setBusy(false)
    }
  }
  return { busy, refusal, saved, save, clearSaved: () => setSaved(false) }
}

function RefusalBanner({ appId, refusal }: { appId: string; refusal: Refusal }) {
  return (
    <div role="alert" data-testid={`app-settings-refusal-${appId}`} className="my-[var(--space-2)] rounded-[var(--radius-md)] bg-danger-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
      {refusal.key ? <><strong>{refusal.key}</strong>: </> : null}
      {refusal.message}
    </div>
  )
}

export function AppSettingsForm({ appId, settings, onSaved }: { appId: string; settings: AppSettings; onSaved: (next: AppSettings) => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(settings))
  // When the stored values change the fields start again from them; the form itself stays, and so does what it says.
  const stored = JSON.stringify(settings.values)
  const [drawnFrom, setDrawnFrom] = useState(stored)
  if (stored !== drawnFrom) {
    setDrawnFrom(stored)
    setDraft(draftOf(settings))
  }
  const { busy, refusal, saved, save, clearSaved } = useSettingsSave(appId, settings, draft, (next) => {
    onSaved(next)
    // Also when nothing stored changed (a replaced secret reads the same), so what was typed does not linger.
    setDraft(draftOf(next))
  })

  return (
    <form
      // The gateway checks every value by its declared type and names the key it refuses; the browser's own check would
      // answer first and in other words, and leave that refusal unseen.
      noValidate
      data-testid={`app-settings-${appId}`}
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {refusal ? <RefusalBanner appId={appId} refusal={refusal} /> : null}
      {Object.entries(settings.schema).map(([name, spec]) => (
        <Field
          key={name}
          name={name}
          spec={spec}
          draft={draft[name] ?? ''}
          stored={settings.values[name]}
          invalid={refusal?.key === name ? refusal.message : null}
          onChange={(value) => {
            clearSaved()
            setDraft((current) => ({ ...current, [name]: value }))
          }}
        />
      ))}
      <div className="flex items-center justify-end gap-3 py-[var(--space-3)]">
        {saved ? <span role="status" className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Saved</span> : null}
        <Button type="submit" variant="secondary" disabled={busy}>Save settings</Button>
      </div>
    </form>
  )
}
