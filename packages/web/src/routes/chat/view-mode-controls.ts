import { cliUnavailableTitle, viewSwitchLockedEngine, viewSwitchLockedTitle } from '@/components/chat/chat-pane-title-bar'
import type { EnginesResponse } from '@/lib/api'
import type { ViewMode } from '@/lib/view-mode'

/** What the Chat/CLI choice offers for the chat in front: its engine decides, and a running turn can hold it. */
export function viewModeControls({ engine, registry, running, viewMode }: {
  engine: string | undefined
  registry: EnginesResponse | undefined
  running: boolean
  viewMode: ViewMode
}) {
  const cliModeAvailable = !engine || registry?.engines?.[engine]?.supportsPty === true
  const viewSwitchLocked = viewSwitchLockedEngine(engine, registry) && running
  const cliTitle = viewSwitchLocked
    ? viewSwitchLockedTitle(engine)
    : cliModeAvailable ? undefined : cliUnavailableTitle(registry)
  return { cliModeAvailable, viewSwitchLocked, cliTitle, effectiveViewMode: (cliModeAvailable ? viewMode : 'chat') as ViewMode }
}
