import { OptionPills } from "@/components/ui/option-pills"
import { patchGoogle, type GoogleStatusWire } from "@/lib/google-calendar-api"
import { FieldBlock, Section, ToggleSwitch } from "../shared"
import type { GoogleCalendarActions } from "./use-google-calendar"

const OPTIONS = [
  { value: "read", label: "Read" },
  { value: "ignore", label: "Ignore" },
  { value: "off", label: "Off" },
]

/** How each of the account's calendars is used (FR-063, FR-069). */
export function CalendarChoices({ status, actions }: { status: GoogleStatusWire; actions: GoogleCalendarActions }) {
  const calendars = status.calendars
  const chosen = new Map(status.readCalendars.map((entry) => [entry.id, entry]))
  const useOf = (id: string) => {
    const entry = chosen.get(id)
    if (!entry) return "off"
    return entry.ignore ? "ignore" : "read"
  }

  function choose(id: string, use: string) {
    const next = (calendars ?? [])
      .map((calendar) => ({ id: calendar.id, use: calendar.id === id ? use : useOf(calendar.id) }))
      .filter((entry) => entry.use !== "off")
      .map((entry) => ({ id: entry.id, ...(entry.use === "ignore" ? { ignore: true } : {}) }))
    void actions.run(() => patchGoogle({ readCalendars: next }))
  }

  return (
    <Section title="Calendars">
      <FieldBlock>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          Read: events block work. Ignore: shown, but the time stays free for work. Off: not read.
        </p>
      </FieldBlock>
      {!calendars && (
        <FieldBlock>
          <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            Google cannot be asked for your calendars just now.
          </p>
        </FieldBlock>
      )}
      {calendars?.map((calendar) => (
        <FieldBlock key={calendar.id} className="sm:flex-row sm:items-center sm:justify-between">
          <span className="min-w-0 break-words text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
            {calendar.name}
          </span>
          <OptionPills
            label={`${calendar.name}: how to use this calendar`}
            options={OPTIONS}
            selected={useOf(calendar.id)}
            className="max-md:[&>button]:min-h-10"
            disabled={actions.busy}
            onSelect={(use) => choose(calendar.id, use)}
          />
        </FieldBlock>
      ))}
    </Section>
  )
}

export function PrivacyChoice({ status, actions }: { status: GoogleStatusWire; actions: GoogleCalendarActions }) {
  return (
    <Section title="Privacy">
      <FieldBlock>
        <div className="flex items-center justify-between gap-[var(--space-3)]">
          <span className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
            Hide Todo titles in Google
          </span>
          <ToggleSwitch
            ariaLabel="Hide Todo titles in Google"
            checked={status.hideTitles}
            disabled={actions.busy}
            onChange={(hideTitles) => void actions.run(() => patchGoogle({ hideTitles }))}
          />
        </div>
        <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          Events then read “Busy (Hundredfold)”. They are always private.
        </p>
      </FieldBlock>
    </Section>
  )
}
