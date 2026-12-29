import type { WorkItemLabelWire } from "@/lib/api"

/** What the gateway will store a typed name as (`normalizeLabelName` in its label store): lowercase kebab-case. The picker
 *  compares and shows this, so "Needs Design" and "needs-design" are one label before anything is sent. "" when nothing survives. */
export function normalizedLabelName(typed: string): string {
  return typed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

export interface LabelChoices {
  /** The labels the query leaves in the list. */
  shown: WorkItemLabelWire[]
  /** The label the query names in full, however it was typed. */
  exact: WorkItemLabelWire | undefined
  /** The name a label made from the query would have, "" when there is none to make. */
  name: string
  offerCreate: boolean
  /** Why there is nothing in the list, when there is nothing and no offer says so. */
  note: string | null
}

function emptyNote(query: string, name: string, none: boolean, canCreate: boolean): string | null {
  if (canCreate && query && !name) return "A label name needs a letter (a to z) or a number."
  if (canCreate) return none && !query ? "No labels yet. Type a name to create the first one." : null
  return none ? "No labels yet. The operator or a manager creates them." : `No label matches "${query}".`
}

/** What the picker lists and offers for what has been typed. `labels` is undefined until the registry has answered: nothing is
 *  offered before that, since a name it holds would be offered as a new one. */
export function labelChoices({ labels, query, canCreate }: {
  labels: readonly WorkItemLabelWire[] | undefined
  query: string
  canCreate: boolean
}): LabelChoices {
  const typed = query.trim()
  const name = normalizedLabelName(typed)
  if (!labels) return { shown: [], exact: undefined, name, offerCreate: false, note: null }
  const shown = labels.filter((label) => !typed || (name !== "" && label.name.includes(name)))
  const exact = labels.find((label) => label.name === name)
  return {
    shown,
    exact,
    name,
    offerCreate: canCreate && name !== "" && !exact,
    note: shown.length === 0 ? emptyNote(typed, name, labels.length === 0, canCreate) : null,
  }
}

/** The colors a new label is offered. Stored on the label as they are, so they are values, not theme tokens; each is only ever
 *  a dot beside the label's name. */
export const LABEL_COLORS: readonly { name: string; value: string | null }[] = [
  { name: "No color", value: null },
  { name: "Red", value: "#E5484D" },
  { name: "Orange", value: "#F76B15" },
  { name: "Yellow", value: "#E2A336" },
  { name: "Green", value: "#46A758" },
  { name: "Teal", value: "#12A594" },
  { name: "Blue", value: "#0090FF" },
  { name: "Purple", value: "#8E4EC6" },
]
