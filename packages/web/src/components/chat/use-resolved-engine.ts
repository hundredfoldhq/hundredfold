import { useEffect } from 'react'
import type { EnginesResponse } from '@/lib/api'
import { defaultEffort, effortLevelsFor, engineList } from '@/hooks/use-model-registry'
import type { SelectorValue } from './model-selector-row'

/**
 * The engine to display. Keep the chosen/default one, unless it's an uninstalled engine on a NEW
 * chat — then fall back to the first installed one. Existing chats stay pinned to their
 * (possibly hidden) engine. A NEW chat whose selection resolved to a different (installed) engine
 * because the chosen one is unavailable syncs that back, so the created session is valid.
 */
export function useResolvedEngine(registry: EnginesResponse | undefined, mode: 'new' | 'existing', value: SelectorValue, onChange: (next: SelectorValue) => void): string {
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
