/**
 * Words reported to their typist as put nowhere, which the typist has since removed themselves: a split, a join or a
 * change of kind that was already on its way takes them from where they were typed and writes them again. The report is
 * taken back, by the ids of the characters, so that they are not offered as lost while the note has them.
 *
 * Their ids are kept with the report and are for the gateway alone. One without them, as an older gateway made them, stays
 * until its typist dismisses it.
 */
import type { Span } from "./change-types.js"
import { addSpan } from "./change-values.js"
import { IdRanges } from "./id-ranges.js"
import type { Unplaced, Watched } from "./live-types.js"

/** What is left of a report: its row is to have this text, or to go if there is none. */
export interface Retracted {
  id: string
  /** Whose report it is. */
  person: string
  text: string
  units: Span[]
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

  /** Those the database has, from before the note was opened. */
  load(reports: readonly (Report & { id: string })[]): void {
    for (const { id, ...report } of reports) if (report.units.length) this.reports.set(id, report)
  }

  /** The characters of every report that stands, with what they are for those of `person`, or nothing if there is none. */
  watched(person?: string): Watched[] | undefined {
    if (!this.reports.size) return undefined
    return [...this.reports.values()].map(({ person: to, units, text }) => (to === person ? { units, text } : { units }))
  }

  /**
   * Of those, `removed` are what this person's update names as deleted, which takes back only what was reported to them,
   * and `found` what the note has again, by whatever way, which takes it back from anybody.
   */
  retract(person: string, removed: readonly Span[] = [], found: readonly Span[] = []): Retracted[] {
    if (!removed.length && !found.length) return []
    const back = new IdRanges()
    for (const [client, clock, length] of found) back.add([client, clock], length)
    const own = new IdRanges()
    for (const [client, clock, length] of [...found, ...removed]) own.add([client, clock], length)
    return [...this.reports].flatMap(([id, report]) => {
      const gone = report.person === person ? own : back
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
      if (text) this.reports.set(id, { ...report, units, text })
      else this.reports.delete(id)
      return [{ id, person: report.person, text, units }]
    })
  }
}
