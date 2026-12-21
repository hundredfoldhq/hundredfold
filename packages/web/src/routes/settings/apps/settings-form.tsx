import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { AppsApiError, appsApi } from '@/apps/api'
import type { AppSettings, SecretState, SettingSpec } from '@/apps/types'
import { FieldRow, SettingsInput, ToggleSwitch } from '../shared'

/**
 * The settings form of one app, drawn from the schema it declares (FR-036). A secret is shown as set or not and is
 * never filled in: the gateway does not send it, and a secret left empty is kept as it is.
 */
type Draft = Record<string, string | boolean>

function isSecretState(value: unknown): value is SecretState {
  return typeof value === 'object' && value !== null && typeof (value as SecretState).set === 'boolean'
}

/** What each field starts as: the stored value, else the spec's default. Secrets start empty. */
export function draftOf(settings: AppSettings): Draft {
  const draft: Draft = {}
  for (const [key, spec] of Object.entries(settings.schema)) {
    const stored = settings.values[key]
    if (spec.type === 'secret') draft[key] = ''
    else if (spec.type === 'boolean') draft[key] = typeof stored === 'boolean' ? stored : spec.default ?? false
    else if (spec.type === 'number') draft[key] = stored === undefined || stored === null ? (spec.default === undefined ? '' : String(spec.default)) : String(stored)
    else draft[key] = typeof stored === 'string' ? stored : spec.default ?? ''
  }
  return draft
}

/** The body of the PUT: every field but a secret left empty, which the gateway keeps. A blank number is left out. */
export function valuesOf(schema: Record<string, SettingSpec>, draft: Draft): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(schema)) {
    const entry = draft[key]
    if (spec.type === 'secret') {
      if (typeof entry === 'string' && entry !== '') values[key] = entry
    } else if (spec.type === 'number') {
      if (typeof entry === 'string' && entry.trim() !== '') values[key] = Number(entry)
    } else if (spec.type === 'boolean') {
      values[key] = entry === true
    } else {
      values[key] = typeof entry === 'string' ? entry : ''
    }
  }
  return values
}

function secretHint(spec: SettingSpec, state: unknown): string {
  const base = spec.help ? `${spec.help} ` : ''
  if (!isSecretState(state) || !state.set) return `${base}Not set.`
  return `${base}${state.envRef ? `Set, from ${state.envRef}.` : 'Set. Leave empty to keep it.'}`
}

function Field({ name, spec, draft, stored, invalid, onChange }: {
  name: string
  spec: SettingSpec
  draft: string | boolean
  stored: unknown
  invalid: string | null
  onChange: (value: string | boolean) => void
}) {
  const hint = spec.type === 'secret' ? secretHint(spec, stored) : spec.help
  return (
    <div data-setting={name} data-invalid={invalid ? '' : undefined}>
      <FieldRow label={spec.label} hint={hint}>
        {spec.type === 'boolean' ? (
          <ToggleSwitch checked={draft === true} onChange={onChange} ariaLabel={spec.label} />
        ) : (
          <SettingsInput
            type={spec.type === 'secret' ? 'password' : spec.type === 'number' ? 'number' : spec.type === 'url' ? 'url' : 'text'}
            value={typeof draft === 'string' ? draft : ''}
            onChange={onChange}
            placeholder={spec.type === 'secret' ? (isSecretState(stored) && stored.set ? '••••••••' : '') : undefined}
            min={spec.type === 'number' ? spec.min : undefined}
          />
        )}
      </FieldRow>
      {invalid ? (
        <p role="alert" className="pb-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">
          {name}: {invalid}
        </p>
      ) : null}
    </div>
  )
}

export function AppSettingsForm({ appId, settings, onSaved }: { appId: string; settings: AppSettings; onSaved: (next: AppSettings) => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(settings))
  const [busy, setBusy] = useState(false)
  // The gateway refuses a whole save for one key; it is named, beside its field and above the form.
  const [refusal, setRefusal] = useState<{ key?: string; message: string } | null>(null)
  const [saved, setSaved] = useState(false)

  const save = async () => {
    setBusy(true)
    setRefusal(null)
    setSaved(false)
    try {
      const next = await appsApi.saveSettings(appId, valuesOf(settings.schema, draft))
      onSaved(next)
      setDraft(draftOf(next))
      setSaved(true)
    } catch (error) {
      setRefusal(error instanceof AppsApiError ? { key: error.key, message: error.message } : { message: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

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
      {refusal ? (
        <div role="alert" data-testid={`app-settings-refusal-${appId}`} className="my-[var(--space-2)] rounded-[var(--radius-md)] bg-danger-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
          {refusal.key ? <><strong>{refusal.key}</strong>: </> : null}
          {refusal.message}
        </div>
      ) : null}
      {Object.entries(settings.schema).map(([name, spec]) => (
        <Field
          key={name}
          name={name}
          spec={spec}
          draft={draft[name] ?? ''}
          stored={settings.values[name]}
          invalid={refusal?.key === name ? refusal.message : null}
          onChange={(value) => {
            setSaved(false)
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
