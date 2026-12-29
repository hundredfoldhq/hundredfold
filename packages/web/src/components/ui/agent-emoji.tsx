import { createContext, useCallback, useContext, useMemo } from "react"
import { useOrg } from "@/hooks/use-employees"
import { emojiForName } from "@/lib/emoji-pool"
import { useSettings } from "@/routes/settings-provider"

/* An agent's icon, the same everywhere it is drawn: what the operator picked in the app, else the `emoji` in the
 * agent's YAML, else one derived from the name. */

const YamlEmojiContext = createContext<ReadonlyMap<string, string>>(new Map())

/** Reads the `emoji` each agent's YAML sets, for everything below that draws an agent. */
export function AgentEmojiProvider({ children }: { children: React.ReactNode }) {
  const employees = useOrg().data?.employees
  const emojis = useMemo(
    () => new Map((employees ?? []).flatMap((employee) => (employee.emoji ? [[employee.name, employee.emoji] as const] : []))),
    [employees],
  )
  return <YamlEmojiContext.Provider value={emojis}>{children}</YamlEmojiContext.Provider>
}

/** What an agent shows until the operator picks something else: its YAML `emoji`, else one from its name. */
export function useDefaultAgentEmoji(): (name: string) => string {
  const emojis = useContext(YamlEmojiContext)
  return useCallback((name: string) => emojis.get(name) ?? emojiForName(name), [emojis])
}

/** The icon to draw for an agent. */
export function useAgentEmoji(): (name: string) => string {
  const picked = useSettings().settings.employeeOverrides
  const standard = useDefaultAgentEmoji()
  return useCallback((name: string) => picked[name]?.emoji || standard(name), [picked, standard])
}
