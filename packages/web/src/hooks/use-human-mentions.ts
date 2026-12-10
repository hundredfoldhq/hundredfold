import { useMemo } from "react"
import { useMember } from "@/hooks/use-principal"
import { useOperatorSelf } from "@/hooks/use-operator-self"
import { usePersonChoices } from "@/hooks/use-person-choices"
import type { HumanMentions } from "@/components/markdown-mentions"

/**
 * What `@operator` and `@usr_<id>` in a comment read as to this viewer. The operator reads as "You" to an operator view
 * that is the owner (or the legacy, account-less one), as the owner's name to one that is not, and as "Operator" to a
 * board member. Members are named from the people the viewer may see, the same lists the person pickers read, so the
 * operator and a member views both resolve them; an id nobody on those lists has is left as text.
 */
export function useHumanMentions(): HumanMentions {
  const member = useMember() !== null
  const self = useOperatorSelf()
  const { people } = usePersonChoices(null, true)
  const operatorLabel = member ? "Operator" : self.mode === "legacy" && self.ready ? "You" : self.you ? "You" : self.label
  return useMemo(
    () => ({ operatorLabel, people: new Map(people.map((person) => [person.id.toLowerCase(), person.displayName])) }),
    [operatorLabel, people],
  )
}
