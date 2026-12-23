import type { PlannerWire } from "@/lib/calendar-api"
import type { CalendarConfigWire, PlanChange, PlanSettings } from "@/lib/calendar-config-api"
import { engineDisplayName } from "@/lib/engine-names"
import { useModelRegistry } from "@/hooks/use-model-registry"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { FieldBlock, Section } from "../../shared"
import { PlannerRow } from "./planner-row"
import { NameRow, NumberRow, SwitchRow } from "./rows"

/* The form over the config file's settings. `locked` while the file has problems or is being edited as text. */

interface Props {
  settings: PlanSettings
  locked: boolean
  onChange: (change: PlanChange) => void
}

const BUFFERS = [0, 5, 10, 15, 30, 45, 60]
const days = (count: number): string => `${count} ${count === 1 ? "day" : "days"}`
const beforeDays = (count: number): string => (count === 0 ? "Only once it is late" : `${days(count)} before`)

function Breaks({ settings, onChange }: Omit<Props, "locked">) {
  const { breakAfterMin, breakMin } = settings
  return (
    <>
      <NumberRow
        label="Break after"
        hint="Working this long without one"
        value={breakAfterMin ?? 0}
        choices={[0, 60, 90, 120, 180, 240]}
        say={(minutes) => (minutes === 0 ? "No breaks" : formatMinutes(minutes))}
        onChange={(value) => onChange({ breakAfterMin: value || null, ...(value && breakMin === null ? { breakMin: 10 } : {}) })}
      />
      {breakAfterMin !== null && (
        <NumberRow label="Break length" value={breakMin ?? 10} choices={[5, 10, 15, 20, 30, 60]} onChange={(value) => onChange({ breakMin: value })} />
      )}
    </>
  )
}

/** How work is cut up and spaced out. */
export function PlanningRules({ settings, locked, onChange }: Props) {
  return (
    <Section title="Planning">
      <fieldset disabled={locked} className="contents">
        <NumberRow label="Default estimate" hint="Shown as suggested on Todos without one" value={settings.defaultEstimateMin} choices={[15, 30, 45, 60, 90, 120, 240]} onChange={(value) => onChange({ defaultEstimateMin: value })} />
        <NumberRow label="Default minimum chunk" hint="Work is never cut shorter than this" value={settings.defaultMinChunkMin} choices={[15, 30, 45, 60, 90, 120]} onChange={(value) => onChange({ defaultMinChunkMin: value })} />
        <NumberRow label="Buffer before meetings" value={settings.bufferBeforeMeetingMin} choices={BUFFERS} onChange={(value) => onChange({ bufferBeforeMeetingMin: value })} />
        <NumberRow label="Buffer after meetings" value={settings.bufferAfterMeetingMin} choices={BUFFERS} onChange={(value) => onChange({ bufferAfterMeetingMin: value })} />
        <NumberRow label="Buffer between blocks" value={settings.bufferBetweenBlocksMin} choices={BUFFERS} onChange={(value) => onChange({ bufferBetweenBlocksMin: value })} />
        <Breaks settings={settings} onChange={onChange} />
        <NumberRow label="Freeze window" hint="A scheduler run leaves blocks starting sooner" value={settings.freezeWindowMin} choices={[0, 15, 30, 60, 120, 240, 480, 1440]} onChange={(value) => onChange({ freezeWindowMin: value })} />
        <NumberRow label="Plan ahead" value={settings.horizonDays} choices={[7, 14, 21, 28, 42, 60]} say={days} onChange={(value) => onChange({ horizonDays: value })} />
        <NumberRow label="Warn on soft deadlines" hint="Counted in working days" value={settings.warnMarginDays.soft} choices={[0, 1, 2, 3, 5]} say={beforeDays} onChange={(value) => onChange({ warnMarginDays: { soft: value } })} />
        <NumberRow label="Warn on hard deadlines" hint="Counted in working days" value={settings.warnMarginDays.hard} choices={[0, 1, 2, 3, 5]} say={beforeDays} onChange={(value) => onChange({ warnMarginDays: { hard: value } })} />
        <NumberRow label="Mark a day as full" hint="Planned work against the day's free time" value={settings.dayLoadWarnPercent} choices={[70, 80, 85, 90, 100]} say={(value) => `At ${value}%`} onChange={(value) => onChange({ dayLoadWarnPercent: value })} />
        <NumberRow label="Repeats that may pile up" hint="For a new repeating Todo that must be done" value={settings.stackLimit} choices={[1, 2, 3, 5, 10]} say={String} onChange={(value) => onChange({ stackLimit: value })} />
        <SwitchRow label="Schedule new personal Todos" hint="Todos you add to your personal board are placed for you" checked={settings.autoScheduleNewPersonalTodos} disabled={locked} onChange={(value) => onChange({ autoScheduleNewPersonalTodos: value })} />
      </fieldset>
    </Section>
  )
}

/** Off until asked for (FR-037). */
export function Notifications({ settings, locked, onChange, operator }: Props & { operator: boolean }) {
  const { blockStart, leadMin, dailyPlan } = settings.notify
  return (
    <Section title="Notifications">
      <fieldset disabled={locked} className="contents">
        <SwitchRow
          label="Before work starts"
          hint={operator ? "In the app, and through your message connector" : "In the app"}
          checked={blockStart}
          disabled={locked}
          onChange={(value) => onChange({ notify: { blockStart: value } })}
        />
        {blockStart && (
          <NumberRow label="How long before" value={leadMin} choices={[0, 5, 10, 15, 30, 60]} say={(value) => (value === 0 ? "As it starts" : `${formatMinutes(value)} before`)} onChange={(value) => onChange({ notify: { leadMin: value } })} />
        )}
        <SwitchRow label="Today's plan" hint="Once a day, when your working day starts" checked={dailyPlan} disabled={locked} onChange={(value) => onChange({ notify: { dailyPlan: value } })} />
      </fieldset>
    </Section>
  )
}

function Runner({ settings, allowed, onChange }: { settings: PlanSettings; allowed: NonNullable<CalendarConfigWire["allowed"]>; onChange: Props["onChange"] }) {
  const { data: registry } = useModelRegistry()
  const models = Object.values(registry?.engines ?? {}).flatMap((engine) => engine.models)
  const efforts = [...new Set(models.filter((model) => settings.model === null || model.id === settings.model).flatMap((model) => model.effortLevels))]
  return (
    <>
      <NameRow
        label="Engine"
        hint="Lists what calendar.runs.allowed in config.yaml permits"
        none="The instance's default"
        value={settings.engine}
        names={allowed.engines}
        say={engineDisplayName}
        // A model belongs to its engine, so it goes back to the default with it.
        onChange={(engine) => onChange({ engine, model: null })}
      />
      <NameRow label="Model" none="The engine's default" value={settings.model} names={allowed.models} say={(id) => models.find((model) => model.id === id)?.label ?? id} onChange={(model) => onChange({ model })} />
      <NameRow label="Effort" none="The model's default" value={settings.effort} names={efforts} onChange={(effort) => onChange({ effort })} />
      <NameRow
        label="Agent"
        hint="Who runs the scheduler. None: a plain session. Other agents are offered once calendar.runs.allowed.employees lists them"
        none="None"
        value={settings.employee}
        names={allowed.employees}
        onChange={(employee) => onChange({ employee })}
      />
      {allowed.employees.length === 0 && (
        <FieldBlock>
          <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            {settings.employee === null
              ? "No agent is allowed to run the scheduler, so runs are plain sessions. To allow one, "
              : "No other agent is allowed to run the scheduler than the one named above. To allow one, "}
            add their name under calendar.runs.allowed.employees in config.yaml; it then appears in the list above.
          </p>
        </FieldBlock>
      )}
    </>
  )
}

/** What runs, and when. A member is not shown what the operator allows: their file may name it, and says if it may not. */
export function Scheduler({ settings, locked, onChange, allowed, planner }: Props & { allowed: CalendarConfigWire["allowed"]; planner?: PlannerWire }) {
  return (
    <Section title="Scheduler">
      <PlannerRow planner={planner} settings={settings} locked={locked} onChange={onChange} />
      <fieldset disabled={locked} className="contents">
        <SwitchRow
          label="AI runs"
          hint="Off stops every scheduler run, so nothing is spent. Your calendar keeps placing work by your settings"
          checked={settings.runs.enabled}
          disabled={locked}
          onChange={(enabled) => onChange({ runs: { enabled } })}
        />
        <SwitchRow
          label="Run every hour"
          hint={settings.runs.enabled ? "Only when something has changed. Days off and blocked time start a run either way" : "Has no effect while AI runs are off"}
          checked={settings.runs.hourly}
          disabled={locked || !settings.runs.enabled}
          onChange={(hourly) => onChange({ runs: { hourly } })}
        />
        {allowed ? <Runner settings={settings} allowed={allowed} onChange={onChange} /> : (
          <FieldBlock>
            <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
              {planner?.member?.allowance === "on" && !locked && settings.employee !== null && planner.member.notUsed === null
                ? "Runs use the engine and model of the agent you chose, and count against your monthly limit."
                : "Runs use the engine and model your operator has set. If they have agreed another with you, name it in the config file below."}
            </p>
          </FieldBlock>
        )}
      </fieldset>
    </Section>
  )
}
