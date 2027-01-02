// The words of the line under a note's title (contracts/screens.md, "A human note"), from what the gateway tells of who
// can open it. Nothing is decided here: it is only said.
import type { Audience } from "./api"

/** "a", "a and b", "a, b and c". */
function all(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/** Two by name, and then a number. */
const some = (names: string[]): string[] => (names.length > 2 ? [...names.slice(0, 2), `${names.length - 2} ${names.length === 3 ? "other" : "others"}`] : names)

/** The agents of the closed departments the note is opened to, named where the reader is told their names. */
function departments({ departments }: Audience): string[] {
  if (!departments) return []
  if (departments.names) return departments.names.map((name) => `the ${name} department’s agents`)
  return [departments.count === 1 ? "another department’s agents" : `${departments.count} other departments’ agents`]
}

const companyAnd = (audience: Audience): string[] => ["the company’s agents", ...departments(audience)]

const accountsOf = (audience: Audience): string[] => (audience.accounts ?? []).map((name) => `${name}’s account`)

/** Whether others may have an owner's hand on it, so that nothing is said to be the reader's alone. */
const mayBeMore = ({ operators, accounts, noAccount }: Audience): boolean => Boolean(operators || accounts || noAccount)

/** Who else gets in with no account, as the list names them and as the line says it. */
const unsigned = ({ signInOff }: Audience) => signInOff
  ? { who: "Anyone at the computer this runs on", line: "Sign-in is off, so anyone at the computer this runs on can open it too" }
  : { who: "A browser paired without an account", line: "A browser paired without an account can open it too" }

const oneOf = (count: number): string => (count === 1 ? "you" : count === 2 ? "either of you" : "any of you")

function ownersLine(audience: Audience, locked: boolean): string {
  const readers = audience.people.filter((one) => one.role === "read").map((one) => one.name)
  const editors = ["you", ...some([...accountsOf(audience), ...audience.operators ?? [], ...audience.people.filter((one) => one.role === "edit").map((one) => one.name)])]
  const theirs = audience.agents === "theirs"
  const yours = oneOf(editors.length)
  /** The people and the agents that work for them, as one list. */
  const withTheirs = editors.length === 1 ? `you and agents working for you` : `${editors.join(", ")} and agents working for ${yours}`
  const alsoRead = (quiet: boolean): string[] => {
    if (!readers.length) return []
    const named = all(some(readers))
    return [theirs && !quiet ? `${named} can read it, and so can agents working for ${readers.length === 1 ? named : "them"}` : `${named} can read it`]
  }

  // A lock keeps agents to reading, and people still edit.
  if (locked) {
    // Whoever can only read has agents that read it too.
    const agents = theirs ? `Agents working for ${oneOf(editors.length + some(readers).length)}` : capital(all(companyAnd(audience)))
    const edit = mayBeMore(audience) ? capital(all(editors)) : `Only ${all(editors)}`
    return [`${edit} can edit this`, ...alsoRead(true), `${agents} can read it`].join(". ")
  }
  // "Only" would not be true of a note that somebody else can read.
  const only = readers.length || mayBeMore(audience) ? "" : "only "
  const who = `${only}${theirs ? withTheirs : all([...editors, ...companyAnd(audience)])}`
  return [`${capital(who)} can read and edit this`, ...alsoRead(false)].join(". ")
}

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** Before the operator's account is confirmed, a reader who is none of the instance owners is told each of them. */
function whoseNote({ owner, operators }: Audience): string {
  if (operators) return `${all(some([...owner ? [owner.name] : [], ...operators]))} can read and edit this`
  return owner ? `${owner.name}’s note` : "A note shared with you"
}

/** For somebody who is not its owner: whose it is, what they may do, and what the agents may. */
function sharedLine(audience: Audience, mayEdit: boolean, locked: boolean): string {
  const whose = whoseNote(audience)
  const you = `You can ${mayEdit ? "read and edit" : "read"} it`
  const may = audience.agents === "read" ? "read" : "read and edit"
  const agents = audience.agents === "theirs"
    ? [`Agents working for you can ${mayEdit && !locked ? "too" : "read it"}`]
    : [`${capital(all(companyAnd(audience)))} can ${may} it`]
  return [whose, you, ...agents].join(". ")
}

export function readersLine(audience: Audience, note: { mayEdit: boolean; locked: boolean }): string {
  const line = audience.owner?.you ? ownersLine(audience, note.locked) : sharedLine(audience, note.mayEdit, note.locked)
  return audience.noAccount ? `${line}. ${unsigned(audience).line}` : line
}

export interface Reader { who: string; may: string }

const MAY = { edit: "Can read and edit", read: "Can read" } as const

/** Everyone who can open the note, and what each may do. */
export function everyReader(audience: Audience, locked: boolean): Reader[] {
  const person = (one: { name: string; you?: true }) => (one.you ? "You" : one.name)
  const agents = audience.agents
  return [
    ...(audience.owner ? [{ who: person(audience.owner), may: MAY.edit }] : []),
    ...[...accountsOf(audience), ...audience.operators ?? []].map((name) => ({ who: name, may: MAY.edit })),
    ...(audience.noAccount ? [{ who: unsigned(audience).who, may: MAY[audience.noAccount] }] : []),
    ...audience.people.map((one) => ({ who: person(one), may: MAY[one.role] })),
    ...(agents === "theirs"
      ? [{ who: "Agents working for one of these people", may: locked ? MAY.read : "Can do what that person can" }]
      : companyAnd(audience).map((who) => ({ who: capital(who), may: MAY[agents] }))),
  ]
}

/** What none of the above stops (FR-035). */
export const NOT_STOPPED = [
  "An agent that can read this note can repeat it elsewhere.",
  "What it reads can trick it into that: a web page, a file, another Todo, an old message in a connected app, or its own instructions, skills and notes, which other owners here can edit.",
  "A custom app that is turned on can do whatever the person using it can, and can follow every chat they can open.",
]
