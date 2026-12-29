import { useId } from "react"
import { Check, Workflow } from "@/components/ui/icon"
import type { StarterTeam } from "@/lib/api"
import { emojiForName } from "@/lib/emoji-pool"

interface OnboardingTeamStepProps {
  teams: StarterTeam[]
  /** The chosen team's id; undefined is the assistant on its own. */
  chosen: string | undefined
  onChoose: (id: string | undefined) => void
}

const HEADING = "text-[length:var(--text-title1)] font-[var(--weight-bold)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] mb-[var(--space-1)]"
const LEAD = "text-[length:var(--text-subheadline)] text-[var(--text-secondary)] mb-[var(--space-4)]"

function Members({ team }: { team: StarterTeam }) {
  return (
    <ul aria-label={`Who is in the ${team.name}`} className="mt-[var(--space-2)] flex flex-wrap gap-[var(--space-1)]">
      {team.agents.map((agent) => (
        <li key={agent.name} className="rounded-full bg-[var(--fill-tertiary)] px-2 py-0.5 text-[length:var(--text-caption1)] text-[var(--text-primary)]">
          <span aria-hidden>{emojiForName(agent.name)} </span>
          {agent.displayName}
        </li>
      ))}
    </ul>
  )
}

/** What starts without being asked and what that uses: to be read before the team is chosen, so it stands above the members, where a phone shows it. */
function HookNote({ id, text }: { id?: string; text: string }) {
  return (
    <p id={id} className="mt-[var(--space-2)] flex gap-[var(--space-1)] text-[length:var(--text-footnote)] text-[var(--text-primary)]">
      <Workflow aria-hidden size={14} className="mt-0.5 shrink-0" />
      <span>{text}</span>
    </p>
  )
}

function TeamCard({ name, summary, hookNote, active, onChoose, children }: { name: string; summary: string; hookNote?: string | null; active: boolean; onChoose: () => void; children?: React.ReactNode }) {
  const id = useId()
  return (
    <label
      className={`relative flex cursor-pointer gap-[var(--space-3)] rounded-[var(--radius-md)] border px-[var(--space-4)] py-[var(--space-3)] transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent)] ${active ? "border-[var(--accent)] bg-[var(--accent-fill)]" : "border-[var(--separator)] bg-surface-secondary hover:bg-surface-tertiary"}`}
    >
      <input type="radio" name="onboarding-team" className="sr-only" checked={active} onChange={onChoose} aria-labelledby={`${id}-name`} aria-describedby={hookNote ? `${id}-summary ${id}-hook` : `${id}-summary`} />
      <div className="min-w-0 flex-1">
        <div id={`${id}-name`} className={`text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] ${active ? "text-[var(--accent-soft-foreground)]" : "text-[var(--text-primary)]"}`}>{name}</div>
        <p id={`${id}-summary`} className="mt-0.5 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{summary}</p>
        {hookNote ? <HookNote id={`${id}-hook`} text={hookNote} /> : null}
        {children}
      </div>
      <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${active ? "bg-[var(--accent)]" : "border border-[var(--text-tertiary)]"}`}>
        {active ? <Check size={12} color="var(--accent-contrast)" /> : null}
      </span>
    </label>
  )
}

/** The wizard's team step: pick a ready-made team, or see the one that `hundredfold setup --team` already added. */
export function OnboardingTeamStep({ teams, chosen, onChoose }: OnboardingTeamStepProps) {
  const installed = teams.filter((team) => team.installed)
  if (installed.length > 0) {
    return (
      <div className="animate-fade-in">
        <h2 className={HEADING}>Your team is ready</h2>
        <p className={LEAD}>It was added when Hundredfold was set up. Your assistant will introduce you.</p>
        <div className="flex flex-col gap-[var(--space-3)]">
          {installed.map((team) => (
            <section key={team.id} aria-label={team.name} className="rounded-[var(--radius-md)] bg-surface-secondary px-[var(--space-4)] py-[var(--space-3)]">
              <h3 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{team.name}</h3>
              <p className="mt-0.5 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{team.summary}</p>
              {team.hookNote ? <HookNote text={team.hookNote} /> : null}
              <Members team={team} />
            </section>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="animate-fade-in">
      <h2 id="onboarding-team-heading" className={HEADING}>Who do you want to start with?</h2>
      <p className={LEAD}>You can add, change or remove agents later.</p>
      <div role="radiogroup" aria-labelledby="onboarding-team-heading" className="flex flex-col gap-[var(--space-2)]">
        <TeamCard name="Just the assistant" summary="One general agent. Add others when you need them." active={chosen === undefined} onChoose={() => onChoose(undefined)} />
        {teams.map((team) => (
          <TeamCard key={team.id} name={team.name} summary={team.summary} hookNote={team.hookNote} active={chosen === team.id} onChoose={() => onChoose(team.id)}>
            <Members team={team} />
          </TeamCard>
        ))}
      </div>
    </div>
  )
}
