import { useState } from 'react'
import { PickerText } from './model-picker-panels'
import { useModelRegistry } from '@/hooks/use-model-registry'
import { ModelPicker } from './model-picker'
import { useOpencodeAccounts } from './use-opencode-accounts'
import { opencodeAvailable } from './opencode-accounts'
import type { FallbackTargetChoice, SessionFallbackView } from './fallback-mode-model'

/**
 * The fallback chip's model picker: the new-chat selector's own `ModelPicker`, used pick-only.
 * Browsing an engine changes nothing; a model row is the choice. Only the engines the session
 * may use are offered (`view.allowedEngines`), and the session's own target is the one marked.
 */
export function FallbackTargetPicker({ view, onChoose, onBack }: {
  view: SessionFallbackView
  onChoose: (choice: FallbackTargetChoice) => void
  onBack: () => void
}) {
  const { data: registry } = useModelRegistry()
  const own = view.targetSource === 'session' ? view.target : null
  const allowed = view.allowedEngines
  const isEngineAllowed = (name: string) => !allowed || allowed.includes(name)
  const [browsing, setBrowsing] = useState<string | undefined>(own?.engine)
  const accounts = useOpencodeAccounts(opencodeAvailable(registry))
  if (!registry) return <PickerText className="py-1.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Loading models…</PickerText>

  const installed = Object.values(registry.engines).filter((e) => e.available && isEngineAllowed(e.name))
  if (installed.length === 0) {
    return <PickerText className="py-1.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">No engine is available as a fallback for this session.</PickerText>
  }
  // The engine being browsed: the one just picked, else the session's own target, else the first allowed.
  const engine = installed.some((e) => e.name === browsing) ? browsing! : installed[0].name

  return (
    <ModelPicker
      registry={registry}
      engine={engine}
      // The session's own target model whichever engine is browsed: ids are engine-specific, so it marks a row only on its own engine, and
      // it stays the same while the operator moves between engines (which the picker's browsed opencode account is keyed to).
      modelId={own?.model ?? ''}
      onPickEngine={setBrowsing}
      onPickModel={(model) => onChoose({ engine, model })}
      isEngineAllowed={isEngineAllowed}
      onBack={onBack}
      accounts={accounts}
    />
  )
}
