// Who else has the note open (FR-040): a small round picture each, and no names in the bar.
import type { NotePresence } from "@hundredfold/gateway-events"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

const SIZE = 26
const SHOWN = 3

type Who = NotePresence["who"]

function Picture({ who }: { who: Who }) {
  if (who.kind === "person") return <HumanAvatar name={who.name} size={SIZE} round />
  return <EmployeeAvatar name={who.name} size={SIZE} fontSize={15} className="ring-2 ring-inset ring-[var(--accent)]" />
}

/** An agent is said to be one: its picture alone would not tell a screen reader. */
const called = (who: Who): string => (who.kind === "agent" ? `${who.name} (agent)` : who.name)

/** The name is shown by pointing at the picture, by the keyboard reaching it and by a tap, and is the button's to a screen reader. */
function One({ who }: { who: Who }) {
  return (
    <li className="flex">
      <button type="button" aria-label={called(who)} className="group relative flex cursor-default rounded-full border-0 bg-transparent p-0">
        <span aria-hidden className="flex"><Picture who={who} /></span>
        <span aria-hidden data-note-who className="pointer-events-none absolute right-0 top-full z-20 mt-1 hidden whitespace-nowrap rounded-[var(--radius-sm)] border border-[var(--separator)] bg-[var(--bg)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-secondary)] shadow-[var(--shadow-overlay)] group-hover:block group-focus:block">
          {called(who)}
        </span>
      </button>
    </li>
  )
}

function Rest({ people }: { people: Who[] }) {
  return (
    <li className="flex">
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`${people.length} more here`} className="flex size-[26px] cursor-pointer items-center justify-center rounded-full border-0 bg-surface-secondary p-0 text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--text-secondary)]">
            +{people.length}
          </button>
        </PopoverTrigger>
        <PopoverContent aria-label="Also here" align="end" className="w-auto min-w-40 p-3">
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
            {people.map((who) => (
              <li key={who.id} className="flex items-center gap-2"><span aria-hidden className="flex"><Picture who={who} /></span>{called(who)}</li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </li>
  )
}

/** `you` is the reader's own id in `people`. Until it is known nobody is shown, so that they never are. */
export function NotePeople({ people, you }: { people: NotePresence[]; you: string | undefined }) {
  const others = you === undefined ? [] : [...new Map(people.filter(({ who }) => who.id !== you || who.kind !== "person").map(({ who }) => [`${who.kind}:${who.id}`, who])).values()]
  if (!others.length) return null
  return (
    <ul aria-label="Also here" data-note-presence className="m-0 flex shrink-0 list-none items-center gap-1 p-0">
      {others.slice(0, SHOWN).map((who) => <One key={`${who.kind}:${who.id}`} who={who} />)}
      {others.length > SHOWN && <Rest people={others.slice(SHOWN)} />}
    </ul>
  )
}
