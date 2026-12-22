import { useMemo } from 'react'
import { useRegisterCommands, type CommandHandler, type CommandId } from '@/lib/commands'
import { runAppCommand } from './command-runner'
import { useApps } from './use-apps'

/**
 * Renders nothing. Every enabled app's `commands` in the palette, as "<App>: <title>", from the apps' rows: no app
 * code is loaded to list them.
 */
export function AppPaletteCommands() {
  const { apps } = useApps()
  const handlers = useMemo(() => {
    const registered: Partial<Record<CommandId, CommandHandler>> = {}
    for (const row of apps ?? []) {
      if (!row.enabled || row.status !== 'ok') continue
      for (const command of row.commands) {
        const id: CommandId = `app:${row.id}:${command.id}`
        registered[id] = {
          meta: { id, title: command.title, category: row.name || row.id, aliases: command.keywords },
          run: () => void runAppCommand(row, command),
        }
      }
    }
    return registered
  }, [apps])
  useRegisterCommands(handlers)
  return null
}
