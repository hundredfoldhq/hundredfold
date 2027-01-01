/**
 * Words reported to their typist as put nowhere, which the typist has since removed themselves: a split, a join or a
 * change of kind that was already on its way takes them from where they were typed and writes them again. The report is
 * taken back, by the ids of the characters, so that they are not offered as lost while the note has them.
 *
 * Kept in memory. A report that outlives it stays as it was, and its words may then be offered twice.
 */
import type { Span } from "./change-types.js"
import { addSpan } from "./change-values.js"
import { IdRanges } from "./id-ranges.js"
import type { Unplaced } from "./live-types.js"

/** What is left of a report: its row is to have this text, or to go if there is none. */
export interface Retracted {
  id: string
  text: string
}

interface Report {
  person: string
  /** Of the characters of `text`, in its order. */
  units: Span[]
  text: string
}

export class Reported {
  private readonly reports = new Map<string, Report>()

  add(items: readonly Unplaced[], nameOf: (by: Unplaced["by"]) => string): void {
    for (const { id, by, units, text } of items) {
      if (id && units?.length) this.reports.set(id, { person: nameOf(by), units, text })
    }
  }

  /** The characters of this person's reports, or nothing if they have none. */
  watched(person: string): Span[] | undefined {
    const units = [...this.reports.values()].filter((one) => one.person === person).flatMap((one) => one.units)
    return units.length ? units : undefined
  }

  /** `removed` are those of them the person's update names as deleted. */
  retract(person: string, removed: readonly Span[]): Retracted[] {
    if (!removed.length) return []
    const gone = new IdRanges()
    for (const [client, clock, length] of removed) gone.add([client, clock], length)
    return [...this.reports].flatMap(([id, report]) => {
      if (report.person !== person) return []
      const units: Span[] = []
      let text = ""
      let at = 0
      for (const [client, clock, length] of report.units) {
        for (const [from, to] of gone.without([client, clock], length)) {
          addSpan(units, [client, from], to - from)
          text += report.text.slice(at + from - clock, at + to - clock)
        }
        at += length
      }
      if (text === report.text) return []
      if (text) this.reports.set(id, { person, units, text })
      else this.reports.delete(id)
      return [{ id, text }]
    })
  }
}
