import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight, Search } from "@/components/ui/icon"
import { api } from "@/lib/api"
import { filterSkills, type SkillSummary } from "@/lib/skills"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"

/* Skills as a calm grouped-inset list (the Todos idiom): ONE surface-secondary
 * well on the tab's panel, flat hoverable rows inside it divided by hairlines.
 * The card-tile grid is retired — a skill opens as a full page (view + edit)
 * instead of a modal. */

function SkillRow({ skill, onOpen }: { skill: SkillSummary; onOpen: (name: string) => void }) {
  return (
    <button
      type="button"
      data-testid={`skill-row-${skill.name}`}
      onClick={() => onOpen(skill.name)}
      className="focus-outline flex min-h-[52px] w-full items-center gap-3 border-t border-[var(--separator)] py-2 pl-4 pr-3 text-left transition-colors duration-150 ease-[var(--ease-smooth)] first:border-t-0 hover:bg-surface-tertiary focus-visible:outline-offset-[-2px]"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--text-subheadline)] font-semibold leading-[1.35] text-[var(--text-primary)]">
          {skill.name}
        </span>
        <span className="mt-1 block truncate text-[length:var(--text-footnote)] leading-[1.4] text-[var(--text-tertiary)]">
          {skill.description || "No description"}
        </span>
      </span>
      <ChevronRight size={14} className="flex-none text-[var(--text-tertiary)]" aria-hidden />
    </button>
  )
}

function ListSkeleton() {
  const widths = ["34%", "46%", "28%", "40%"]
  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary" data-testid="skills-skeleton" aria-hidden>
      {widths.map((w, i) => (
        <div key={i} className="flex min-h-[52px] flex-col justify-center gap-2 border-t border-[var(--separator)] py-2 pl-4 pr-3 first:border-t-0">
          <span
            className="h-3 rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
            style={{ width: w, animationDelay: `${i * 200}ms` }}
          />
          <span
            className="h-3 rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
            style={{ width: "62%", animationDelay: `${i * 200}ms` }}
          />
        </div>
      ))}
    </div>
  )
}

export default function SkillsPage() {
  const navigate = useNavigate()
  const [query, setQuery] = useState("")

  const skillsQuery = useQuery({
    queryKey: ["skills"],
    queryFn: api.getSkills,
    staleTime: 30_000,
  })

  const skills: SkillSummary[] = useMemo(
    () =>
      (skillsQuery.data ?? [])
        .map((s) => ({ name: s.name, description: s.description ?? "" }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [skillsQuery.data],
  )
  const shown = useMemo(() => filterSkills(skills, query), [skills, query])

  const onOpen = (name: string) => navigate(`/skills/${encodeURIComponent(name)}`)

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="840px"
        header={
          <LargeTitleHeader
            title="Skills"
            subtitle={
              skillsQuery.isSuccess
                ? `${skills.length} ${skills.length === 1 ? "skill" : "skills"} · playbooks your employees load on demand`
                : "Playbooks your employees load on demand"
            }
            trailing={
              <label className="relative inline-flex w-[220px] items-center max-[500px]:w-full">
                <Search size={12} className="pointer-events-none absolute left-3 text-[var(--text-tertiary)]" aria-hidden />
                <Input
                  data-testid="skills-search"
                  aria-label="Search skills"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search skills"
                  className="rounded-full pl-8"
                />
              </label>
            }
          />
        }
      >
        <div>

          {skillsQuery.isLoading ? (
            <ListSkeleton />
          ) : skillsQuery.isError ? (
            <div className="rounded-[var(--radius-lg)] bg-danger-soft p-4 text-[length:var(--text-subheadline)] text-[var(--danger-soft-foreground)]">
              {skillsQuery.error instanceof Error ? skillsQuery.error.message : "Failed to load skills"}
            </div>
          ) : skills.length === 0 ? (
            <div className="rounded-[var(--radius-xl)] bg-surface-secondary" data-testid="skills-empty">
              <div className="px-6 py-12 text-center">
                <h3 className="text-[length:var(--text-title3)] font-bold tracking-[var(--tracking-tight)] text-[var(--text-primary)]">
                  No skills yet
                </h3>
                <p className="mx-auto mt-2 max-w-[320px] text-[length:var(--text-subheadline)] leading-relaxed text-[var(--text-tertiary)]">
                  Teach one in chat — new skills land here the moment they're saved.
                </p>
              </div>
            </div>
          ) : shown.length === 0 ? (
            <div className="px-6 py-12 text-center" data-testid="skills-no-match">
              <p className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">No skills match.</p>
              <Button variant="link" className="mt-2" onClick={() => setQuery("")}>
                Clear search
              </Button>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary" data-testid="skills-list">
              {shown.map((skill) => (
                <SkillRow key={skill.name} skill={skill} onOpen={onOpen} />
              ))}
            </div>
          )}
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
