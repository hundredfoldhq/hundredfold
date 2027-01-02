/**
 * What one person, and one note, may ask of the helper: so much of its time in a minute, and for a person in ten, and so
 * many times of ending it.
 * It only counts and answers; the live notes close and turn away. It is all kept in memory: a restart forgets it.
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
  /**
   * A longer window beside it, so that somebody who stays just inside every minute does not have most of the helper for
   * hours on end. Past it they change nothing until it has room again, and can still read.
   */
  longWindowMs: 10 * 60_000,
  longBudgetMs: 120_000,
  /**
   * How long somebody who keeps ending the helper may change nothing, on any note: from the second time, longer each
   * time. They can still read.
   */
  barsMs: [60_000, 10 * 60_000, 60 * 60_000],
  /** Somebody who has not ended it for this long starts over. */
  forgetMs: 24 * 60 * 60_000,
  /** What having to start the helper again counts for, beside the time of the message. */
  restartMs: 2_000,
  /** The window in which deaths are counted. */
  deathWindowMs: 10 * 60_000,
  /** A note closes at this many in that window. */
  deaths: 3,
  /** How long a note stays closed, unless it is restored. */
  closedMs: 10 * 60_000,
  /** New writers one person may bring one note in the window of deaths. */
  writers: 64,
}

interface Death {
  at: number
  note: string
}

/** What to do about a death. */
export type Verdict =
  /** Counted, if it was anybody's doing, and no more. */
  | "counted"
  /** Whoever did it may change nothing for a while. */
  | "barred"
  /** The note is closed. Whoever did it may be barred besides. */
  | "closed"

const PERSON = "person:"
const NOTE = "note:"

export class Guard {
  private readonly spent = new Map<string, { at: number; ms: number; person?: string }[]>()
  private readonly away = new Map<string, number>()
  private readonly shut = new Map<string, number>()
  private readonly writers = new Map<string, { at: number; count: number }[]>()
  private deaths: Death[] = []
  /** By person: how many times they have ended the helper since they last started over, and when last. */
  private readonly ended = new Map<string, { count: number; at: number }>()
  private readonly barred = new Map<string, number>()
  /** By person: what they have spent in the longer window, a second's worth together. */
  private readonly long = new Map<string, { at: number; ms: number }[]>()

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

  /** Whether this person may change nothing, for having ended the helper. */
  isBarred(person: string): boolean {
    return this.isAway(person, this.barred)
  }

  /** Whether this person may change nothing just now, for what they have spent in the longer window. */
  private isWorn(person: string): boolean {
    const entries = this.since(this.long.get(person), GUARD.longWindowMs)
    this.long.set(person, entries)
    return entries.reduce((sum, entry) => sum + entry.ms, 0) > GUARD.longBudgetMs
  }

  /** Counts towards the longer window, and says whether this is what put them past it. */
  private wear(person: string, ms: number): boolean {
    const was = this.isWorn(person)
    const entries = this.long.get(person)!
    const last = entries.at(-1)
    if (last && Date.now() - last.at < 1_000) last.ms += ms
    else entries.push({ at: Date.now(), ms })
    return !was && this.isWorn(person)
  }

  /** Why nothing is to be done for this person on this note just now, if nothing is. `reading` changes nothing. */
  refusal(person: string | undefined, note: string, reading = false): "spent" | "closed" | undefined {
    if (this.isAway(note, this.shut)) return "closed"
    return this.isTurnedAway(person, note, reading) ? "spent" : undefined
  }

  /** Whether the note's time is spent, or this person is turned away, whether or not the note is closed. */
  isTurnedAway(person: string | undefined, note: string, reading = false): boolean {
    return this.isAway(NOTE + note) || (person !== undefined &&
      (this.isAway(PERSON + person) || (!reading && (this.isBarred(person) || this.isWorn(person)))))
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

  /** Counts time against `person` alone, and says whether that has just put them past their budget. */
  private had(person: string, note: string, ms: number): boolean {
    const minute = this.add(PERSON + person, ms)
    const longer = this.wear(person, ms)
    if (minute || longer) this.log(`${person} is past the time the notes helper gives one person; note ${note}`)
    return minute || longer
  }

  /**
   * The helper ended at what nobody is struck for and no note is closed for. It is said in the log, and the time it had
   * is still counted to whoever asked, so that asking over and over is held to what one person may have. Says whether
   * that has just put them past it.
   */
  unstruck(person: string | undefined, note: string): boolean {
    this.log(`The notes helper ended at note ${note}${person === undefined ? "" : `, at what ${person} asked`}`)
    return person !== undefined && this.had(person, note, CPU_ALLOWANCE_MS + GUARD.restartMs)
  }

  /** Counts the helper's time. Says who has just gone past the budget. */
  time(person: string | undefined, note: string, ms: number): { person: boolean; note: boolean } {
    const theirs = person !== undefined && this.had(person, note, ms)
    const past = { person: theirs, note: this.add(NOTE + note, ms, person) }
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
   * is closed already, so only who asked is counted, and closing it again would forget them. `changing`: it was sent to
   * change the note, so it counts against whoever sent it.
   */
  died(person: string | undefined, note: string, loading = false, shut = false, changing = true): Verdict {
    this.deaths = this.since(this.deaths, GUARD.deathWindowMs)
    this.deaths.push({ at: Date.now(), note })
    this.log(`The notes helper ended at note ${note}${person === undefined ? "" : `, at what ${person} asked`}`)
    const barred = person !== undefined && changing && this.count(person)
    if (!shut && this.tooMany(note, loading)) {
      this.close(note)
      return "closed"
    }
    return barred ? "barred" : "counted"
  }

  private tooMany(note: string, loading: boolean): boolean {
    const onNote = this.deaths.filter((death) => death.note === note)
    return onNote.length >= (loading ? GUARD.deaths - 1 : GUARD.deaths)
  }

  /** Counts one against `person`, and says whether they are barred for it. */
  private count(person: string): boolean {
    const now = Date.now()
    const before = this.ended.get(person)
    const count = before && now - before.at < GUARD.forgetMs ? before.count + 1 : 1
    this.ended.set(person, { count, at: now })
    if (count < 2) return false
    this.barred.set(person, now + GUARD.barsMs[Math.min(count - 2, GUARD.barsMs.length - 1)])
    this.log(`${person} has ended the notes helper ${count} times, and may change no note for a while`)
    return true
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
