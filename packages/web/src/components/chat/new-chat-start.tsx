import { useEffect } from 'react'
import { useModelRegistry } from '@/hooks/use-model-registry'
import type { SelectorValue } from './model-selector-row'
import { usePrimaryProfiles } from './use-primary-profiles'
import { useResolvedEngine } from './use-resolved-engine'

/**
 * Settles what a chat that is not started yet will be created with, from the selection and the employee picked: an
 * engine that is installed, and the Claude account only if it is declared and the employee is local. It draws nothing
 * and stays mounted for as long as the chat is new, because the chooser that shows the same selection comes and goes
 * with its section, its bar and a phone's sheet, and a send must not depend on which of those is open.
 */
export function NewChatStart({ value, onChange, employee, employeeRemote, onEffectiveProfile }: {
  value: SelectorValue
  onChange: (next: SelectorValue) => void
  employee?: string
  /** The employee runs on a remote host, where the gateway refuses a profile. */
  employeeRemote: boolean
  /** Told the profile the chat may actually start on; undefined when there is none. */
  onEffectiveProfile: (profile: string | undefined) => void
}) {
  const { data: registry } = useModelRegistry()
  useResolvedEngine(registry, 'new', value, onChange)
  const { effective } = usePrimaryProfiles(true, value.profile, employeeRemote, employee)
  useEffect(() => { onEffectiveProfile(effective) }, [onEffectiveProfile, effective])
  return null
}
