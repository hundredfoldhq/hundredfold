/**
 * What one person, and one note, may ask of the helper: so much of its time in a minute, and so many times of ending it
 * in ten. It only counts and answers; the live notes close and turn away.
 */
import { CPU_ALLOWANCE_MS } from "./helper-protocol.js"

export const GUARD = {
  /**
   * The window of the time budget, and what one person may spend in it. A note may take that much for each person
   * spending on it in the window, so that many writing together are not taken for one. It is what one change may cost at
   * the most, what applies it and what then closes its record each taking all one message may, and some over for the small
   * messages round them: so that no change that is accepted gets the next words of whoever made it refused.
   */
  windowMs: 60_000,
  budgetMs: 2 * CPU_ALLOWANCE_MS + 5_000,
  /** How long somebody, or a note, past it is turned away. */
  awayMs: 60_000,
  /** What having to start the helper again counts for, beside the time of the message. */
  restartMs: 2_000,
  /** The window in which deaths are counted. */
  deathWindowMs: 10 * 60_000,
  /** A note closes at this many in that window, and a person is turned away from all notes. */
  deaths: 3,
  /** How long a note stays closed, unless it is restored. */
  closedMs: 10 * 60_000,
  /** New writers one person may bring one note in the window of deaths. */
  writers: 64,
}

interface Death {
  at: number
  person?: string
  note: string
}

/** What to do about a death. */
export type Verdict =
  /** The first of this person's on this note. */
  | "first"
  /** The second: turned away from this note for a while. */
  | "again"
  /** The note is closed. */
  | "closed"
  /** The person is turned away from every note for a while. */
  | "all"

const PERSON = "person:"
const NOTE = "note:"

export class Guard {
  private readonly spent = new Map<string, { at: number; ms: number; person?: string }[]>()
  private readonly away = new Map<string, number>()
  private readonly shut = new Map<string, number>()
  private readonly writers = new Map<string, { at: number; count: number }[]>()
  private deaths: Death[] = []

  constructor(private readonly log: (message: string) => void) {}

  private since<T extends { at: number }>(entries: T[] | undefined, window: number): T[] {
    const from = Date.now() - window
    return (entries ?? []).filter((entry) => entry.at > from)
  }

  private isAway(key: string, map = this.away): boolean {
    const until = map.get(key)
    if (until === undefined) return false
    if (until > Date.now()) return true
    map.delete(key)
    return false
  }

  /** Why nothing is to be done for this person on this note just now, if nothing is. */
  refusal(person: string | undefined, note: string): "spent" | "closed" | undefined {
    if (this.isAway(note, this.shut)) return "closed"
    return this.isTurnedAway(person, note) ? "spent" : undefined
  }

  /** Whether the note's time is spent, or this person is turned away, whether or not the note is closed. */
  isTurnedAway(person: string | undefined, note: string): boolean {
    return this.isAway(NOTE + note) || (person !== undefined &&
      (this.isAway(PERSON + person) || this.isAway(`${PERSON}${person} ${NOTE}${note}`)))
  }

  private add(key: string, ms: number, person?: string): boolean {
    const entries = this.since(this.spent.get(key), GUARD.windowMs)
    entries.push({ at: Date.now(), ms, person })
    this.spent.set(key, entries)
    const people = new Set(entries.flatMap((entry) => entry.person ?? [])).size
    if (entries.reduce((sum, entry) => sum + entry.ms, 0) <= GUARD.budgetMs * Math.max(1, people)) return false
    this.spent.delete(key)
    this.away.set(key, Date.now() + GUARD.awayMs)
    return true
  }

  /** Counts the helper's time. Says who has just gone past the budget. */
  time(person: string | undefined, note: string, ms: number): { person: boolean; note: boolean } {
    const past = { person: person !== undefined && this.add(PERSON + person, ms), note: this.add(NOTE + note, ms, person) }
    if (past.person) this.log(`${person} is past the time the notes helper gives one person; note ${note}`)
    if (past.note) this.log(`Note ${note} is past the time the notes helper gives one note`)
    return past
  }

  close(note: string): void {
    this.shut.set(note, Date.now() + GUARD.closedMs)
    // These are the note's fault: they are not held against anybody elsewhere.
    this.deaths = this.deaths.filter((death) => death.note !== note)
    this.log(`Note ${note} is closed: it cannot be opened or worked on within the notes helper's limits`)
  }

  /** A restored note starts afresh. */
  reopen(note: string): void {
    this.shut.delete(note)
  }

  /**
   * The helper ended at this message. `loading`: it was loading the note, which closes at the second. `shut`: the note
   * is closed already, so only who asked is counted, and closing it again would forget them.
   */
  died(person: string | undefined, note: string, loading = false, shut = false): Verdict {
    this.deaths = this.since(this.deaths, GUARD.deathWindowMs)
    this.deaths.push({ at: Date.now(), person, note })
    const onNote = this.deaths.filter((death) => death.note === note)
    if (!shut && onNote.length >= (loading ? GUARD.deaths - 1 : GUARD.deaths)) {
      this.close(note)
      return "closed"
    }
    this.log(`The notes helper ended at note ${note}${person === undefined ? "" : `, at what ${person} asked`}`)
    return person === undefined ? "first" : this.ofPerson(person, note, onNote)
  }

  private ofPerson(person: string, note: string, onNote: Death[]): Verdict {
    const theirs = this.deaths.filter((death) => death.person === person)
    if (theirs.length >= GUARD.deaths) {
      this.away.set(PERSON + person, Date.now() + GUARD.awayMs)
      return "all"
    }
    if (onNote.filter((death) => death.person === person).length < 2) return "first"
    this.away.set(`${PERSON}${person} ${NOTE}${note}`, Date.now() + GUARD.awayMs)
    return "again"
  }

  /** How many more writers this person may bring the note. */
  room(person: string, note: string): number {
    const brought = this.since(this.writers.get(`${person} ${note}`), GUARD.deathWindowMs)
    return Math.max(0, GUARD.writers - brought.reduce((sum, entry) => sum + entry.count, 0))
  }

  brought(person: string, note: string, count: number): void {
    if (!count) return
    const key = `${person} ${note}`
    this.writers.set(key, [...this.since(this.writers.get(key), GUARD.deathWindowMs), { at: Date.now(), count }])
  }
}
