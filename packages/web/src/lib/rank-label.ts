/**
 * A rank as a person reads it. The rank is stored and sent as `executive`, `manager`, `senior` or `employee`
 * (org YAML and the API keep those values), but the lowest one is shown as "Agent".
 */
export function rankLabel(rank: string): string {
  const word = rank === "employee" ? "agent" : rank
  return word.charAt(0).toUpperCase() + word.slice(1)
}
