import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { SETTINGS_SECTIONS, isSettingsSection, type SettingsSectionId } from "@/components/shell/tabs/app-tabs"
import { cn } from "@/lib/utils"
import { useHeaderHasBack } from "@/components/phone-stack/phone-screen"

/** What each section is called in the list (data-model "Settings sections"). */
export const SETTINGS_SECTION_TITLES: Record<SettingsSectionId, string> = {
  appearance: "Appearance",
  navigation: "Navigation",
  branding: "Branding",
  pairing: "Pairing",
  people: "People",
  shortcuts: "Shortcuts",
  calendar: "Calendar",
  work: "Work",
  gateway: "Gateway",
  engines: "Engines",
  sessions: "Sessions",
  connectors: "Connectors",
  cron: "Cron",
  logging: "Logging",
  voice: "Voice",
  apps: "Apps",
  reset: "Reset",
}

/** The section shown where there is room for the list beside it and the address names none. */
export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "appearance"

/** The section an address names (`/settings/<section>`), or null for `/settings` and a section there is none of. */
export function settingsSectionOf(pathname: string): SettingsSectionId | null {
  const match = /^\/settings\/([^/]+)\/?$/.exec(pathname)
  const section = match ? decodeURIComponent(match[1]!) : null
  return isSettingsSection(section) ? section : null
}

/**
 * Settings, one section at a time (plan T207). With room for both (a pane 640px wide or more) the section list sits
 * beside the section; with less (the phone, a narrow pane) the list is a screen of its own and a section is pushed
 * over it, with a way back. The address names the section, so it is the tab's state and Back walks the sections.
 * `status` (the save status and the config conflict notice) stays above whichever section is shown, and `notice` across
 * the whole of Settings, the section list included.
 */
export function SettingsFrame({ section, hidden, status, notice, children }: {
  section: SettingsSectionId | null
  /** Sections this gateway has switched off: not listed. */
  hidden?: readonly SettingsSectionId[]
  status?: ReactNode
  notice?: ReactNode
  children: ReactNode
}) {
  const shown = section ?? DEFAULT_SETTINGS_SECTION
  const headerBack = useHeaderHasBack()
  return (
    <div className="@container/settings flex h-full min-h-0 flex-col">
      {notice}
      <div className="flex min-h-0 flex-1">
        <SectionList section={section} shown={shown} hidden={hidden} />
        <div data-settings-section={shown} className={cn("min-h-0 min-w-0 flex-1 flex-col", section ? "flex" : "hidden @min-[640px]/settings:flex")}>
          {headerBack ? null : (
            <Link
              to="/settings"
              className="flex min-h-[44px] shrink-0 items-center gap-1 px-[var(--space-3)] text-[length:var(--text-subheadline)] text-[var(--accent-soft-foreground)] @min-[640px]/settings:hidden"
            >
              <ChevronLeft size={16} aria-hidden />
              Settings
            </Link>
          )}
          {/* Narrower than 640px the list, and its heading with it, is not shown beside a section. */}
          {section && shown !== "apps" && <h1 className="sr-only @min-[640px]/settings:hidden">{SETTINGS_SECTION_TITLES[shown]}</h1>}
          {shown === "apps" ? children : (
            // Forms read best narrow, so the column is 640px.
            <PageScaffold contentWidth="640px" scrollLabel={SETTINGS_SECTION_TITLES[shown]}>
              <div>
                {status}
                {children}
              </div>
            </PageScaffold>
          )}
        </div>
      </div>
    </div>
  )
}

/** The section list: beside the section with room for both, a screen of its own without. */
function SectionList({ section, shown, hidden = [] }: { section: SettingsSectionId | null; shown: SettingsSectionId; hidden?: readonly SettingsSectionId[] }) {
  // The Apps section is a page with a title of its own, so beside it this only names the list.
  const Title = shown === "apps" ? "h2" : "h1"
  return (
    <nav
      aria-label="Settings sections"
      className={cn(
        "h-full min-h-0 shrink-0 overflow-y-auto px-[var(--space-3)] pt-[var(--space-5)] @min-[640px]/settings:block @min-[640px]/settings:w-54 @min-[640px]/settings:border-r @min-[640px]/settings:border-[var(--separator)]",
        section ? "hidden" : "block w-full",
      )}
    >
      <Title className="mb-[var(--space-3)] px-[var(--space-2)] text-[length:var(--text-title2)] font-[var(--weight-bold)] text-[var(--text-primary)]">Settings</Title>
      <ul className="flex flex-col gap-px">
        {SETTINGS_SECTIONS.filter((id) => !hidden.includes(id)).map((id) => (
          <li key={id}>
            <Link
              to={`/settings/${id}`}
              aria-current={id === shown ? "page" : undefined}
              data-settings-section-link={id}
              className={cn(
                "flex min-h-[44px] items-center justify-between rounded-[var(--radius-md)] px-[var(--space-2)] text-[length:var(--text-subheadline)] transition-colors @min-[640px]/settings:min-h-[32px]",
                "hover:bg-[var(--fill-tertiary)] hover:text-[var(--text-primary)] aria-[current=page]:@min-[640px]/settings:bg-[var(--accent-fill)] aria-[current=page]:@min-[640px]/settings:font-[var(--weight-semibold)] aria-[current=page]:@min-[640px]/settings:text-[var(--accent-soft-foreground)]",
                "text-[var(--text-secondary)]",
              )}
            >
              {SETTINGS_SECTION_TITLES[id]}
              <ChevronRight size={14} aria-hidden className="text-[var(--text-tertiary)] @min-[640px]/settings:hidden" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
