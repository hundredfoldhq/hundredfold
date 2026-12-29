import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { announceFeaturesChanged } from "@/hooks/use-features"
import { externalLinkTarget } from "@/lib/app-shell"
import { queryKeys } from "@/lib/query-keys"
import { useWorkOverview } from "@/routes/work/use-work"
import type { WorkGrants } from "@/lib/api-work-grants"
import { engineDisplayName } from "@/lib/engine-names"
import { FieldRow, Section, ToggleSwitch, WellHint } from "../shared"
import { HeavyCommands } from "./heavy-commands"
import { HostCard } from "./host-card"
import type { HostConfig, WorkGrantsConfig } from "./values"

interface SectionProps {
  config: WorkGrantsConfig
  onChange: (path: string[], value: unknown) => void
  /** The page's last save has landed, so the gateway has the new settings. */
  saved: boolean
}

/** The machines to show: every one the gateway knows, and every one the file names. */
function machines(config: WorkGrantsConfig, known: { host: string; label: string }[]) {
  const named = Object.keys(config.hosts ?? {}).filter((host) => config.hosts![host] && !known.some((entry) => entry.host === host))
  return [...known, ...named.map((host) => ({ host, label: host }))]
}

const WRAPPING_DOCS_URL = "https://github.com/hundredfoldhq/hundredfold/blob/main/docs/work-grants.md#before-you-turn-it-on"

function WrapHint({ engines }: { engines: string }) {
  return (
    <>
      A recognised command is rewritten to run under a grant{engines ? `, on ${engines}` : ""}. Some commands stay as typed, for example where your own permission rules could apply.{" "}
      <a href={WRAPPING_DOCS_URL} target={externalLinkTarget()} rel="noreferrer" className="underline">See the docs</a>.
    </>
  )
}

function Switches({ config, wrapsOn, onChange }: { config: WorkGrantsConfig; wrapsOn: string[]; onChange: SectionProps["onChange"] }) {
  const engines = wrapsOn.map(engineDisplayName).join(" and ")
  return (
    <Section title="Work grants">
      <FieldRow label="Work grants" hint="Agents take turns for heavy work such as a test suite or a build. Sessions are never held back, only the heavy work is.">
        <ToggleSwitch ariaLabel="Work grants" checked={config.enabled === true} onChange={(value) => onChange(["workGrants", "enabled"], value)} />
      </FieldRow>
      {config.enabled ? (
        <FieldRow label="Wrap heavy commands" hint={<WrapHint engines={engines} />}>
          <ToggleSwitch ariaLabel="Wrap heavy commands" checked={config.wrap !== false} onChange={(value) => onChange(["workGrants", "wrap"], value)} />
        </FieldRow>
      ) : (
        <WellHint>Off, as it is by default. Agents are not told about grants and the Work page is not shown.</WellHint>
      )}
    </Section>
  )
}

/** The machines and the heavy-command list, which only mean something while the feature is on. */
function Details({ config, data, onChange }: { config: WorkGrantsConfig; data: WorkGrants | undefined; onChange: SectionProps["onChange"] }) {
  return (
    <>
      <section aria-label="Machines" className="mb-[var(--space-8)] flex flex-col gap-[var(--space-3)]">
        <h2 className="px-[var(--space-2)] text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Machines</h2>
        <p className="px-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">The machines your agents run on. Each one chooses how its heavy work runs.</p>
        {machines(config, data?.hosts ?? []).map(({ host, label }) => (
          <HostCard
            key={host}
            host={host}
            label={label}
            config={config.hosts?.[host] ?? {}}
            live={data?.hosts.find((entry) => entry.host === host)}
            onChange={(key: keyof HostConfig, value) => onChange(["workGrants", "hosts", host, key], value)}
          />
        ))}
      </section>
      <HeavyCommands
        defaults={data?.heavy.defaults ?? []}
        add={config.heavy?.add ?? []}
        remove={config.heavy?.remove ?? []}
        onAdd={(rules) => onChange(["workGrants", "heavy", "add"], rules)}
        onRemove={(matches) => onChange(["workGrants", "heavy", "remove"], matches)}
      />
    </>
  )
}

export function WorkSettingsSection({ config, onChange, saved }: SectionProps) {
  const overview = useWorkOverview()
  const client = useQueryClient()

  // What the page reads and where the sidebar points both follow a save.
  useEffect(() => {
    if (!saved) return
    void client.invalidateQueries({ queryKey: queryKeys.workGrants.all })
    announceFeaturesChanged()
  }, [saved, client])

  return (
    <>
      <Switches config={config} wrapsOn={overview.data?.wrapsOn ?? []} onChange={onChange} />
      {overview.error ? (
        <p role="alert" className="mb-[var(--space-6)] rounded-[var(--radius-lg)] bg-danger-soft px-4 py-3 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
          Couldn&rsquo;t read the machines: {overview.error.message}
        </p>
      ) : null}
      {config.enabled ? <Details config={config} data={overview.data} onChange={onChange} /> : null}
    </>
  )
}
