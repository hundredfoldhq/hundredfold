
import { useCallback, useEffect, useRef, useState } from "react"
import { RotateCcw, Trash2, Check, Loader2, Plus, EyeOff } from "@/components/ui/icon"
import { useLocation } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"
import { InTab } from "@/components/shell/in-tab"
import type { SettingsSectionId } from "@/components/shell/tabs/app-tabs"
import { useSettings } from "@/routes/settings-provider"
import { api, type ApiError } from "@/lib/api"
import { engineDisplayName } from "@/lib/engine-names"
import { authFetch } from "@/lib/auth"
import { useModelRegistry } from "@/hooks/use-model-registry"
import { useFeatures } from "@/hooks/use-features"
import { engineChoices } from "@/lib/engine-registry"
import { useOnboarding } from "@/hooks/use-onboarding"
import { cn } from "@/lib/utils"
import { resolveTodoIdPrefix } from "@/lib/todo-id"
import { hexToContrastText } from "@/lib/settings"
import {
  addModelOverride,
  hideModelOverride,
  removeModelOverride,
  resetEngineModelOverrides,
  showModelOverride,
} from "@/lib/model-config"
import { ACCENT_PRESETS, ThemePicker, TextSizePicker } from "./appearance-pickers"
import { OperatorEmojiRow, PortalEmojiRow } from "./emoji-rows"
import { ConfigConflictNotice } from "./config-conflict-notice"
import { ConfigSaveStatus } from "./config-save-status"
import { AppsWriteProvider } from "./apps/config-write"
import AppsSettingsPage from "./apps/page"
import { DEFAULT_SETTINGS_SECTION, SettingsFrame, settingsSectionOf } from "./settings-frame"
import { PluginsRemovedNotice } from "./plugins-removed-notice"
import { EnginesSection } from "./engines/entry"
import type { Config } from "./config-shape"
import { configSaveBlocker } from "./engines/model-map-model"
import { refreshFallbackChains } from "@/hooks/use-fallback-chains"
import { NavigationSection } from "./navigation-section"
import { VoiceSection } from "./voice-section"
import { VoiceModeSection } from "./voice-mode-section"
import { VoiceStyleSection } from "./voice-style-section"
import { PairingSection } from "./pairing-section"
import { PeopleEntry } from "./people/entry"
import { ShortcutsSection } from "./shortcuts-section"
import { ResetSection } from "./reset-section"
import { CalendarSettingsSection } from "./calendar/calendar-section"
import { instanceLimits } from "./calendar/plan/instance-limits"
import { PlanSettings } from "./calendar/plan/plan-settings"
import { useConfigCommit } from "./use-config-commit"
import {
  FIELD_CLASS,
  FieldBlock,
  FieldRow,
  Section,
  SettingsInput,
  SettingsSelect,
  ToggleSwitch,
  WellHint,
  WellSubheading,
} from "./shared"
import { PRODUCT_NAME } from "@/lib/brand"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const LANGUAGES = [
  "English", "Spanish", "French", "German", "Portuguese", "Italian", "Dutch",
  "Russian", "Chinese", "Japanese", "Korean", "Arabic", "Hindi", "Bulgarian",
]


// ---------------------------------------------------------------------------
// Main settings page
// ---------------------------------------------------------------------------

/** The sections drawn from the gateway's config, which wait for it to load. */
const CONFIG_SECTIONS: readonly SettingsSectionId[] = ["navigation", "calendar", "gateway", "engines", "sessions", "connectors", "cron", "logging", "voice"]

export default function SettingsPage() {
  // The section is the address's (and so the tab's): /settings/<section>.
  const section = settingsSectionOf(useLocation().pathname)
  const showing = section ?? DEFAULT_SETTINGS_SECTION
  const shown = (id: SettingsSectionId) => showing === id
  const {
    settings,
    setAccentColor,
    setCompanyName,
    setPortalName,
    setPortalSubtitle,
    setOperatorName,
    setLanguage,
    resetAll,
  } = useSettings()

  // Local branding inputs
  const [companyNameValue, setCompanyNameValue] = useState(settings.companyName ?? "")
  const [companyPrefixValue, setCompanyPrefixValue] = useState("")
  const { data: onboarding } = useOnboarding()
  const { data: features } = useFeatures()
  const companyPrefixFrozen = onboarding?.todoPrefixFrozen === true
  const companyPrefixPreview = companyPrefixFrozen
    ? onboarding?.todoPrefix ?? null
    : resolveTodoIdPrefix(companyNameValue, companyPrefixValue || undefined)
  const [nameValue, setNameValue] = useState(settings.portalName ?? "")
  const [subtitleValue, setSubtitleValue] = useState(settings.portalSubtitle ?? "")
  const [operatorNameValue, setOperatorNameValue] = useState(settings.operatorName ?? "")
  const [languageValue, setLanguageValue] = useState(settings.language ?? "English")
  const [customHex, setCustomHex] = useState(settings.accentColor ?? "")
  const [claudeModelId, setClaudeModelId] = useState("")
  const [claudeModelLabel, setClaudeModelLabel] = useState("")

  // Model/capability registry — drives the model + effort dropdowns (no hardcoded lists).
  const { data: modelRegistry } = useModelRegistry()
  const modelOptions = (engine: string, fallback: Array<{ value: string; label: string }>) => {
    const models = modelRegistry?.engines?.[engine]?.models ?? []
    return models.length ? models.map((m) => ({ value: m.id, label: m.label })) : fallback
  }
  const effortOptions = (engine: string, fallback: Array<{ value: string; label: string }>) => {
    const levels = Array.from(new Set((modelRegistry?.engines?.[engine]?.models ?? []).flatMap((m) => m.effortLevels)))
    return levels.length
      ? [{ value: "default", label: "Default" }, ...levels.map((l) => ({ value: l, label: l.charAt(0).toUpperCase() + l.slice(1) }))]
      : fallback
  }

  // Gateway config state
  const [config, setConfig] = useState<Config>({})
  /** The document the next write is built from. Held beside the state because two
   *  edits in one tick both have to reach the writer, not just the last render. */
  const configRef = useRef<Config>({})
  const loadedEnginesRef = useRef<Config["engines"]>(undefined)
  const [configLoading, setConfigLoading] = useState(true)
  const [configError, setConfigError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<{ message: string; remedy?: string } | null>(null)
  const { saveState, commit, adoptRevision, aroundWrite } = useConfigCommit({
    blocker: (next) => configSaveBlocker(next.engines, modelRegistry?.engines, loadedEnginesRef.current),
    onSaved: () => { refreshFallbackChains() },
    onConflict: setConflict,
    onSectionWritten: (merge) => {
      configRef.current = merge(configRef.current)
      setConfig(configRef.current)
    },
  })
  const aroundAppsWrite = useCallback(<T,>(write: () => Promise<T>) => aroundWrite("apps", write), [aroundWrite])

  /** The Branding fields write through their own route; a refusal shows like a config save's. */
  function saveBranding(data: Parameters<typeof api.completeOnboarding>[0]) {
    api.completeOnboarding(data).catch((err: ApiError) => {
      if (err.code === "CONFIG_CONFLICT") setConflict({ message: err.message, remedy: err.remedy })
    })
  }

  // WhatsApp QR code state
  const [waQr, setWaQr] = useState<string | null>(null)
  const [waStatus, setWaStatus] = useState<string>("unknown")

  // Employees list for instance binding
  const [employees, setEmployees] = useState<Array<{name: string, displayName: string}>>([])

  useEffect(() => {
    api.getOrg().then((org: any) => {
      if (org?.employees) {
        setEmployees(org.employees.map((e: any) => typeof e === 'string' ? { name: e, displayName: e } : { name: e.name, displayName: e.displayName || e.name }))
      }
    }).catch(() => {})
  }, [])

  // Sync local values when settings change externally (e.g., reset)
  useEffect(() => {
    setCompanyNameValue(settings.companyName ?? "")
    setNameValue(settings.portalName ?? "")
    setSubtitleValue(settings.portalSubtitle ?? "")
    setOperatorNameValue(settings.operatorName ?? "")
    setLanguageValue(settings.language ?? "English")
    setCustomHex(settings.accentColor ?? "")
  }, [
    settings.companyName,
    settings.portalName,
    settings.portalSubtitle,
    settings.operatorName,
    settings.language,
    settings.accentColor,
  ])

  // Load gateway config
  function loadConfig() {
    setConfigLoading(true)
    api
      .getConfig()
      .then(({ config: loaded, revision }) => {
        configRef.current = loaded as Config
        loadedEnginesRef.current = (loaded as Config).engines
        setConfig(loaded as Config)
        adoptRevision(revision)
        // Reloading is the way out of a conflict, so it is also what clears it.
        setConflict(null)
        setCompanyPrefixValue((loaded as Config).portal?.companyPrefix ?? "")
        setConfigError(null)
      })
      .catch((err) => setConfigError(err.message))
      .finally(() => setConfigLoading(false))
  }

  useEffect(() => {
    loadConfig()
  }, [])

  // Poll for WhatsApp QR code when WhatsApp connector is configured
  useEffect(() => {
    if (!config.connectors?.whatsapp) return
    let cancelled = false

    async function checkQr() {
      try {
        const statusRes = await authFetch("/api/status")
        const status = await statusRes.json()
        const connStatus = status?.connectors?.whatsapp?.status
        if (!cancelled) setWaStatus(connStatus ?? "unknown")

        if (connStatus === "qr_pending") {
          const qrRes = await authFetch("/api/connectors/whatsapp/qr")
          const data = await qrRes.json()
          if (!cancelled) setWaQr(data.qr)
        } else {
          if (!cancelled) setWaQr(null)
        }
      } catch {
        // non-fatal
      }
    }

    void checkQr()
    const interval = setInterval(() => { void checkQr() }, 10000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [config.connectors?.whatsapp])

  /** Editing and saving are one action now that there is no Save button. */
  function applyModelConfig(updater: (cfg: Config) => Config) {
    const next = updater(configRef.current)
    configRef.current = next
    setConfig(next)
    commit(next)
  }

  function updateConfig(path: string[], value: unknown) {
    applyModelConfig((prev) => {
      const next = structuredClone(prev)
      let obj: Record<string, unknown> = next
      for (let i = 0; i < path.length - 1; i++) {
        if (!obj[path[i]] || typeof obj[path[i]] !== "object") {
          obj[path[i]] = {}
        }
        obj = obj[path[i]] as Record<string, unknown>
      }
      obj[path[path.length - 1]] = value
      return next
    })
  }

  const claudeRegistryModels = modelRegistry?.engines?.claude?.models ?? []
  const hiddenClaudeIds = config.models?.claude?.hidden ?? []
  const registryClaudeIds = new Set(claudeRegistryModels.map((m) => m.id))
  const customClaudeModels = (config.models?.claude?.models ?? []).filter((m) => !registryClaudeIds.has(m.id))
  const claudeEffortDefaults = Array.from(new Set(claudeRegistryModels.flatMap((m) => m.effortLevels)))
  const visibleClaudeModels = claudeRegistryModels.filter((m) => !hiddenClaudeIds.includes(m.id))
  const hiddenClaudeModels = hiddenClaudeIds.map((id) => claudeRegistryModels.find((m) => m.id === id) ?? { id, label: id })
  const staleChatEnabled = config.sessions?.staleChat?.enabled ?? true

  function addClaudeModel() {
    if (!claudeModelId.trim()) return
    applyModelConfig((prev) => addModelOverride(prev, "claude", {
      id: claudeModelId,
      label: claudeModelLabel,
      effortLevels: claudeEffortDefaults,
    }))
    setClaudeModelId("")
    setClaudeModelLabel("")
  }

  return (
    <PageLayout>
      <SettingsFrame
        section={section}
        hidden={features?.calendarEnabled ? [] : ["calendar"]}
        notice={<PluginsRemovedNotice />}
        status={
          <>
            {conflict && (
              <ConfigConflictNotice
                message={conflict.message}
                remedy={conflict.remedy}
                onReload={() => loadConfig()}
              />
            )}
            <ConfigSaveStatus state={saveState} />
          </>
        }
      >
          {/* -- Section 1: Appearance -- */}
          {shown("appearance") && <Section title="Appearance">
            <ThemePicker />
            <TextSizePicker />

            {/* Accent color */}
            <FieldBlock>
            <div
              className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"
            >
              Accent Color
            </div>
            <div
              className="flex flex-wrap gap-[var(--space-2)]"
            >
              {ACCENT_PRESETS.map((preset) => {
                const isActive = (settings.accentColor ?? null) === preset.value
                const swatch = preset.value ?? "var(--accent)"
                return (
                  <button
                    key={preset.value ?? "default"}
                    onClick={() => setAccentColor(preset.value)}
                    aria-label={preset.label}
                    aria-pressed={isActive}
                    title={preset.label}
                    className="focus-outline flex h-[40px] w-[40px] md:h-[30px] md:w-[30px] cursor-pointer items-center justify-center rounded-full border-none transition-transform duration-100 ease-[var(--ease-smooth)] hover:scale-105"
                    style={{
                      background: swatch,
                      // Selection ring floats off the swatch on a bg-colored gap —
                      // a control affordance, not a resting hairline.
                      boxShadow: isActive
                        ? `0 0 0 2px var(--surface-secondary), 0 0 0 4px ${swatch}`
                        : "none",
                    }}
                  >
                    {isActive && (
                      <Check size={14} color={preset.value ? hexToContrastText(preset.value) : "var(--accent-contrast)"} />
                    )}
                  </button>
                )
              })}
            </div>

            {/* Custom hex input */}
            <div
              className="flex items-center gap-[var(--space-3)]"
            >
              <label
                className="flex items-center gap-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-secondary)] cursor-pointer"
              >
                Custom:
                <input
                  type="color"
                  value={settings.accentColor ?? "#3B82F6"}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="w-[40px] h-[40px] md:w-[28px] md:h-[28px] border-none rounded-full cursor-pointer bg-transparent p-0"
                />
              </label>
              <Input
                type="text"
                aria-label="Custom accent hex color"
                placeholder="#3B82F6"
                value={customHex}
                onChange={(e) => {
                  setCustomHex(e.target.value)
                  if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) {
                    setAccentColor(e.target.value)
                  }
                }}
                className={cn(FIELD_CLASS, "w-[96px] font-mono text-[length:var(--text-caption1)]")}
              />
              {settings.accentColor && (
                <Button variant="link" size="xs" onClick={() => setAccentColor(null)}>
                  <RotateCcw size={12} />
                  Reset
                </Button>
              )}
            </div>
            </FieldBlock>
          </Section>}

          {/* -- Section 2: Branding -- */}
          {shown("branding") && <Section title="Branding">
            <div>
              <FieldBlock>
                <label
                  className="block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"
                >
                  Company Name
                </label>
                <Input
                  type="text"
                  className={FIELD_CLASS}
                  placeholder="Acme Labs"
                  value={companyNameValue}
                  onChange={(e) => setCompanyNameValue(e.target.value)}
                  onBlur={() => {
                    if (!companyPrefixPreview) return
                    setCompanyName(companyNameValue)
                    saveBranding({
                      companyName: companyNameValue,
                      ...(!companyPrefixFrozen && { companyPrefix: companyPrefixValue || null }),
                    })
                  }}
                />
                <label className="mt-[var(--space-2)] block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
                  Todo Prefix Override
                </label>
                <Input
                  type="text"
                  maxLength={3}
                  className={cn(FIELD_CLASS, "uppercase")}
                  placeholder="Optional, e.g. MRD"
                  value={companyPrefixFrozen ? onboarding?.todoPrefix ?? "" : companyPrefixValue}
                  disabled={companyPrefixFrozen}
                  onChange={(e) => setCompanyPrefixValue(e.target.value.toUpperCase())}
                  onBlur={() => {
                    if (!companyPrefixPreview || companyPrefixFrozen) return
                    saveBranding({
                      companyName: companyNameValue,
                      companyPrefix: companyPrefixValue || null,
                    })
                  }}
                />
                <p className={`text-[length:var(--text-caption1)] ${companyPrefixPreview ? "text-[var(--text-tertiary)]" : "text-[var(--danger-soft-foreground)]"}`}>
                  {companyPrefixPreview
                    ? companyPrefixFrozen
                      ? `Todo IDs use ${companyPrefixPreview}-1, ${companyPrefixPreview}-2, ... This prefix was frozen by the first Todo and cannot be changed.`
                      : `"${companyNameValue}" produces ${companyPrefixPreview}-1, ${companyPrefixPreview}-2, ... It cannot be changed after the first Todo.`
                    : companyPrefixValue
                      ? "The override must be exactly three uppercase Latin letters."
                      : "Enter a company name with at least three Latin letters."}
                </p>
              </FieldBlock>

              <FieldBlock>
                <label
                  className="block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"
                >
                  Portal Name
                </label>
                <Input
                  type="text"
                  className={FIELD_CLASS}
                  placeholder={PRODUCT_NAME}
                  value={nameValue}
                  onChange={(e) => setNameValue(e.target.value)}
                  onBlur={() => {
                    setPortalName(nameValue || null)
                    saveBranding({ portalName: nameValue || undefined })
                  }}
                />
              </FieldBlock>

              <FieldBlock>
                <label
                  className="block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"
                >
                  Portal Subtitle
                </label>
                <Input
                  type="text"
                  className={FIELD_CLASS}
                  placeholder="Command Centre"
                  value={subtitleValue}
                  onChange={(e) => setSubtitleValue(e.target.value)}
                  onBlur={() => setPortalSubtitle(subtitleValue || null)}
                />
              </FieldBlock>

              <FieldBlock>
                <label
                  className="block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"
                >
                  Operator Name
                </label>
                <Input
                  type="text"
                  className={FIELD_CLASS}
                  placeholder="Your Name"
                  value={operatorNameValue}
                  onChange={(e) => setOperatorNameValue(e.target.value)}
                  onBlur={() => {
                    setOperatorName(operatorNameValue || null)
                    saveBranding({ operatorName: operatorNameValue || undefined })
                  }}
                />
              </FieldBlock>

              <OperatorEmojiRow />

              <PortalEmojiRow />

              <FieldBlock>
                <label
                  className="block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"
                >
                  Language
                </label>
                <SettingsSelect
                  ariaLabel="Language"
                  value={languageValue}
                  onChange={setLanguageValue}
                  onBlur={() => {
                    setLanguage(languageValue || "English")
                    saveBranding({ language: languageValue || undefined })
                  }}
                  options={LANGUAGES.map((name) => ({ value: name, label: name }))}
                />
              </FieldBlock>
            </div>
          </Section>}

          {shown("pairing") && <PairingSection />}

          {shown("people") && <PeopleEntry />}

          {shown("shortcuts") && <ShortcutsSection />}

          {CONFIG_SECTIONS.includes(showing) && (configLoading ? (
            <div
              className="text-center p-[var(--space-8)] text-[var(--text-tertiary)] text-[length:var(--text-footnote)]"
            >
              <Loader2
                size={20}
                className="mx-auto mb-[var(--space-2)] animate-spin"
              />
              Loading gateway config...
            </div>
          ) : configError ? (
            <div
              className="mb-[var(--space-6)] rounded-[var(--radius-lg)] bg-danger-soft px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]"
            >
              Failed to load config: {configError}
            </div>
          ) : (
            <>
              {shown("calendar") && features && (features.calendarEnabled ? (
                <CalendarSettingsSection
                  client={config.calendar?.google ?? {}}
                  onSaveClient={(google) => updateConfig(["calendar", "google"], { ...config.calendar?.google, ...google })}
                  savedKey={saveState.phase === "saved"}
                >
                  <PlanSettings refreshKey={saveState.phase === "saved"} limits={instanceLimits(config, updateConfig)} />
                </CalendarSettingsSection>
              ) : (
                <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
                  The calendar is switched off on this gateway.
                </p>
              ))}

              {/* -- Navigation: the order of the rail, the phone's bar and More -- */}
              {shown("navigation") && <NavigationSection navigation={config.navigation} onChange={updateConfig} />}

              {/* -- Section 3: Gateway Configuration -- */}
              {shown("gateway") && <Section title="Gateway Configuration">
                <FieldRow label="Port">
                  <SettingsInput
                    type="number"
                    value={String(config.gateway?.port ?? "")}
                    onChange={(v) =>
                      updateConfig(["gateway", "port"], Number(v) || 0)
                    }
                    placeholder="7777"
                  />
                </FieldRow>
                <FieldRow label="Host">
                  <SettingsInput
                    value={config.gateway?.host ?? ""}
                    onChange={(v) => updateConfig(["gateway", "host"], v)}
                    placeholder="127.0.0.1"
                  />
                </FieldRow>
                <FieldRow label="Default Engine">
                  <SettingsSelect
                    ariaLabel="Default Engine"
                    value={config.engines?.default ?? "claude"}
                    onChange={(v) => updateConfig(["engines", "default"], v)}
                    options={engineChoices(modelRegistry, config.engines?.default ?? "claude").map((e) => ({ value: e.name, label: engineDisplayName(e.name), disabled: !e.available }))}
                  />
                </FieldRow>
              </Section>}

              {/* -- Section 4: Engine Configuration -- */}
              {shown("engines") && <><Section title="Engine Configuration">
                <WellSubheading>Claude</WellSubheading>
                <FieldRow label="Binary Path">
                  <SettingsInput
                    value={config.engines?.claude?.bin ?? ""}
                    onChange={(v) =>
                      updateConfig(["engines", "claude", "bin"], v)
                    }
                    placeholder="claude"
                  />
                </FieldRow>
                <FieldRow label="Model">
                  <SettingsSelect
                    ariaLabel="Claude model"
                    value={config.engines?.claude?.model ?? "opus"}
                    onChange={(v) =>
                      updateConfig(["engines", "claude", "model"], v)
                    }
                    options={modelOptions("claude", [
                      { value: "claude-fable-5", label: "Fable 5" },
                      { value: "opus", label: "Opus" },
                      { value: "sonnet", label: "Sonnet" },
                      { value: "haiku", label: "Haiku" },
                    ])}
                  />
                </FieldRow>
                <FieldRow label="Effort Level">
                  <SettingsSelect
                    ariaLabel="Claude effort level"
                    value={config.engines?.claude?.effortLevel ?? "default"}
                    onChange={(v) =>
                      updateConfig(["engines", "claude", "effortLevel"], v)
                    }
                    options={effortOptions("claude", [
                      { value: "default", label: "Default" },
                      { value: "low", label: "Low" },
                      { value: "medium", label: "Medium" },
                      { value: "high", label: "High" },
                    ])}
                  />
                </FieldRow>

                <WellSubheading
                  action={
                    <Button variant="secondary" size="xs" onClick={() => applyModelConfig((prev) => resetEngineModelOverrides(prev, "claude"))}>
                      <RotateCcw size={12} />
                      Reset
                    </Button>
                  }
                >
                  Claude Models
                </WellSubheading>
                <FieldBlock>

                  <div className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-[1fr_1fr_auto]">
                    <SettingsInput
                      value={claudeModelId}
                      onChange={setClaudeModelId}
                      placeholder="claude-sonnet-4-6"
                    />
                    <SettingsInput
                      value={claudeModelLabel}
                      onChange={setClaudeModelLabel}
                      placeholder="Sonnet 4.6"
                    />
                    <Button onClick={addClaudeModel} disabled={!claudeModelId.trim()}>
                      <Plus size={14} />
                      Add
                    </Button>
                  </div>

                  {visibleClaudeModels.length > 0 && (
                    <div className="space-y-[var(--space-1)]">
                      {visibleClaudeModels.map((m) => (
                        <div key={m.id} className="flex items-center gap-[var(--space-2)] rounded-[var(--radius-md)] bg-surface px-[var(--space-3)] py-[var(--space-2)]">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-primary)]">{m.label}</div>
                            <div className="truncate font-[family-name:var(--font-mono)] text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">{m.id}</div>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => applyModelConfig((prev) => hideModelOverride(prev, "claude", m.id))}
                            aria-label={`Hide ${m.label}`}
                          >
                            <EyeOff size={14} />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}

                  {hiddenClaudeModels.length > 0 && (
                    <div className="flex flex-wrap gap-[var(--space-2)]">
                      {hiddenClaudeModels.map((m) => (
                        <Button
                          key={m.id}
                          variant="secondary"
                          size="xs"
                          onClick={() => applyModelConfig((prev) => showModelOverride(prev, "claude", m.id))}
                        >
                          Restore {m.label}
                        </Button>
                      ))}
                    </div>
                  )}

                  {customClaudeModels.length > 0 && (
                    <div className="flex flex-wrap gap-[var(--space-2)]">
                      {customClaudeModels.map((m) => (
                        <Button
                          key={m.id}
                          variant="secondary"
                          size="xs"
                          onClick={() => applyModelConfig((prev) => removeModelOverride(prev, "claude", m.id))}
                        >
                          <Trash2 size={12} />
                          {m.label || m.id}
                        </Button>
                      ))}
                    </div>
                  )}
                </FieldBlock>

                <WellSubheading>Codex</WellSubheading>
                <FieldRow label="Binary Path">
                  <SettingsInput
                    value={config.engines?.codex?.bin ?? ""}
                    onChange={(v) =>
                      updateConfig(["engines", "codex", "bin"], v)
                    }
                    placeholder="codex"
                  />
                </FieldRow>
                <FieldRow label="Model">
                  <SettingsSelect
                    ariaLabel="Codex model"
                    value={config.engines?.codex?.model ?? "gpt-5.5"}
                    onChange={(v) =>
                      updateConfig(["engines", "codex", "model"], v)
                    }
                    options={modelOptions("codex", [
                      { value: "gpt-5.5", label: "GPT-5.5" },
                      { value: "gpt-5.4", label: "GPT-5.4" },
                      { value: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
                      { value: "gpt-5.2-codex", label: "GPT-5.2 Codex" },
                      { value: "gpt-5.2", label: "GPT-5.2" },
                      { value: "gpt-5.1-codex-max", label: "GPT-5.1 Codex Max" },
                      { value: "gpt-5.1-codex-mini", label: "GPT-5.1 Codex Mini" },
                    ])}
                  />
                </FieldRow>
                <FieldRow label="Effort Level">
                  <SettingsSelect
                    ariaLabel="Codex effort level"
                    value={config.engines?.codex?.effortLevel ?? "default"}
                    onChange={(v) =>
                      updateConfig(["engines", "codex", "effortLevel"], v)
                    }
                    options={effortOptions("codex", [
                      { value: "default", label: "Default" },
                      { value: "low", label: "Low" },
                      { value: "medium", label: "Medium" },
                      { value: "high", label: "High" },
                      { value: "xhigh", label: "Extra High" },
                    ])}
                  />
                </FieldRow>

                <WellSubheading>Grok</WellSubheading>
                <FieldRow label="Binary Path">
                  <SettingsInput
                    value={config.engines?.grok?.bin ?? ""}
                    onChange={(v) =>
                      updateConfig(["engines", "grok", "bin"], v)
                    }
                    placeholder="grok"
                  />
                </FieldRow>
                <FieldRow label="Model">
                  <SettingsSelect
                    ariaLabel="Grok model"
                    value={config.engines?.grok?.model ?? "grok-build"}
                    onChange={(v) =>
                      updateConfig(["engines", "grok", "model"], v)
                    }
                    options={modelOptions("grok", [
                      { value: "grok-build", label: "Grok Build" },
                      { value: "grok-composer-2.5-fast", label: "Grok Composer 2.5 Fast" },
                    ])}
                  />
                </FieldRow>

              </Section>

              {/* -- Section 4b: Engine Fallbacks — health and fallback chains -- */}
              <EnginesSection
                engines={config.engines}
                sessions={config.sessions}
                onChange={updateConfig}
              /></>}

              {/* -- Section 5: Sessions -- */}
              {shown("sessions") && <Section title="Sessions">
                <FieldRow label="Suggest Fresh Chats">
                  <ToggleSwitch
                    checked={staleChatEnabled}
                    ariaLabel="Suggest fresh chats"
                    onChange={(v) =>
                      updateConfig(["sessions", "staleChat", "enabled"], v)
                    }
                  />
                </FieldRow>
                <FieldRow label="Context Token Threshold">
                  <SettingsInput
                    type="number"
                    min={1000}
                    ariaLabel="Context token threshold"
                    disabled={!staleChatEnabled}
                    value={String(config.sessions?.staleChat?.tokenThreshold ?? 300_000)}
                    onChange={(v) =>
                      updateConfig(["sessions", "staleChat", "tokenThreshold"], Number(v))
                    }
                  />
                </FieldRow>
                <FieldRow label="Idle Minutes">
                  <SettingsInput
                    type="number"
                    min={1}
                    ariaLabel="Idle minutes"
                    disabled={!staleChatEnabled}
                    value={String(config.sessions?.staleChat?.staleAfterMinutes ?? 60)}
                    onChange={(v) =>
                      updateConfig(["sessions", "staleChat", "staleAfterMinutes"], Number(v))
                    }
                  />
                </FieldRow>
                <WellHint>
                  Suggest a clean continuation when a chat is both over the context threshold and idle past the selected window.
                </WellHint>

                <FieldRow label="Interrupt on New Message">
                  <ToggleSwitch
                    checked={config.sessions?.interruptOnNewMessage ?? true}
                    ariaLabel="Interrupt on new message"
                    onChange={(v) =>
                      updateConfig(["sessions", "interruptOnNewMessage"], v)
                    }
                  />
                </FieldRow>
                <WellHint>
                  The default for clients that do not choose per message: when enabled,
                  a new message to a running session stops the current agent and starts
                  immediately; when disabled, messages are queued. The chat composer's
                  Queue / Send now choice (remembered per browser) overrides this.
                </WellHint>

                <FieldRow label="Archive Sessions When Done">
                  <ToggleSwitch
                    checked={config.sessions?.archiveOnDone ?? true}
                    ariaLabel="Archive sessions when a Todo is done"
                    onChange={(v) =>
                      updateConfig(["sessions", "archiveOnDone"], v)
                    }
                  />
                </FieldRow>
                <WellHint>
                  When a Todo is moved to Done, archive the sessions that worked on it (they stay
                  searchable and can be unarchived). Sessions still running are archived once their
                  turn ends. When disabled, nothing is archived automatically; the
                  "Archive Done Sessions" command (Todo category, command palette) still archives them on demand.
                </WellHint>

              </Section>}

              {/* -- Section 6: Connectors -- */}
              {shown("connectors") && <Section title="Connectors">
                <WellSubheading>Slack</WellSubheading>
                <FieldRow label="App Token">
                  <SettingsInput
                    type="password"
                    value={config.connectors?.slack?.appToken ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "slack", "appToken"], v)
                    }
                    placeholder="xapp-..."
                  />
                </FieldRow>
                <FieldRow label="Bot Token">
                  <SettingsInput
                    type="password"
                    value={config.connectors?.slack?.botToken ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "slack", "botToken"], v)
                    }
                    placeholder="xoxb-..."
                  />
                </FieldRow>
                <FieldRow label="Share Session in Channel">
                  <ToggleSwitch
                    checked={config.connectors?.slack?.shareSessionInChannel ?? false}
                    ariaLabel="Share Slack session in channel"
                    onChange={(v) =>
                      updateConfig(["connectors", "slack", "shareSessionInChannel"], v)
                    }
                  />
                </FieldRow>
                <FieldRow label="Allowed Users">
                  <SettingsInput
                    value={Array.isArray(config.connectors?.slack?.allowFrom)
                      ? config.connectors?.slack?.allowFrom?.join(", ")
                      : config.connectors?.slack?.allowFrom ?? ""}
                    onChange={(v) =>
                      updateConfig(
                        ["connectors", "slack", "allowFrom"],
                        v.trim() ? v.split(",").map((entry) => entry.trim()).filter(Boolean) : undefined,
                      )
                    }
                    placeholder="U123, U456"
                  />
                </FieldRow>
                <FieldRow label="Ignore Old Messages on Boot">
                  <ToggleSwitch
                    checked={config.connectors?.slack?.ignoreOldMessagesOnBoot ?? true}
                    ariaLabel="Ignore old Slack messages on boot"
                    onChange={(v) =>
                      updateConfig(["connectors", "slack", "ignoreOldMessagesOnBoot"], v)
                    }
                  />
                </FieldRow>

                <WellSubheading>Discord</WellSubheading>
                <FieldRow label="Bot Token">
                  <SettingsInput
                    type="password"
                    value={config.connectors?.discord?.botToken ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "discord", "botToken"], v)
                    }
                    placeholder="Bot token..."
                  />
                </FieldRow>
                <FieldRow label="Allow From">
                  <SettingsInput
                    value={Array.isArray(config.connectors?.discord?.allowFrom)
                      ? config.connectors?.discord?.allowFrom?.join(", ")
                      : config.connectors?.discord?.allowFrom ?? ""}
                    onChange={(v) =>
                      updateConfig(
                        ["connectors", "discord", "allowFrom"],
                        v.trim() ? v.split(",").map((entry) => entry.trim()).filter(Boolean) : undefined,
                      )
                    }
                    placeholder="User IDs, comma-separated (optional)"
                  />
                </FieldRow>
                <FieldRow label="Guild ID">
                  <SettingsInput
                    value={config.connectors?.discord?.guildId ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "discord", "guildId"], v.trim() || undefined)
                    }
                    placeholder="Server/Guild ID (optional)"
                  />
                </FieldRow>
                <FieldRow label="Channel ID">
                  <SettingsInput
                    value={config.connectors?.discord?.channelId ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "discord", "channelId"], v.trim() || undefined)
                    }
                    placeholder="Restrict to this channel (right-click → Copy Channel ID)"
                  />
                </FieldRow>

                {/* Telegram */}
                <WellSubheading>Telegram</WellSubheading>
                <FieldRow label="Bot Token">
                  <SettingsInput
                    type="password"
                    value={config.connectors?.telegram?.botToken ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "telegram", "botToken"], v)
                    }
                    placeholder="123456:ABC-DEF..."
                  />
                </FieldRow>
                <FieldRow label="Allow From (User IDs)">
                  <SettingsInput
                    value={Array.isArray(config.connectors?.telegram?.allowFrom)
                      ? config.connectors?.telegram?.allowFrom?.join(", ")
                      : ""}
                    onChange={(v) =>
                      updateConfig(
                        ["connectors", "telegram", "allowFrom"],
                        v.trim() ? v.split(",").map((entry) => Number(entry.trim())).filter((n) => !isNaN(n)) : undefined,
                      )
                    }
                    placeholder="Telegram user IDs, comma-separated (optional)"
                  />
                </FieldRow>
                <FieldRow label="Ignore Old Messages on Boot">
                  <ToggleSwitch
                    checked={config.connectors?.telegram?.ignoreOldMessagesOnBoot ?? true}
                    ariaLabel="Ignore old Telegram messages on boot"
                    onChange={(v) =>
                      updateConfig(["connectors", "telegram", "ignoreOldMessagesOnBoot"], v)
                    }
                  />
                </FieldRow>

                {/* WhatsApp */}
                <WellSubheading>WhatsApp</WellSubheading>
                <WellHint>
                  On first start, scan the QR code below with your WhatsApp app to connect. Credentials are cached for subsequent runs.
                </WellHint>
                <FieldRow label="Auth Directory">
                  <SettingsInput
                    value={config.connectors?.whatsapp?.authDir ?? ""}
                    onChange={(v) =>
                      updateConfig(["connectors", "whatsapp", "authDir"], v.trim() || undefined)
                    }
                    placeholder="Default: ~/.hundredfold/.whatsapp-auth"
                  />
                </FieldRow>
                <FieldRow label="Allow From">
                  <SettingsInput
                    value={Array.isArray(config.connectors?.whatsapp?.allowFrom)
                      ? config.connectors?.whatsapp?.allowFrom?.join(", ")
                      : ""}
                    onChange={(v) =>
                      updateConfig(
                        ["connectors", "whatsapp", "allowFrom"],
                        v.trim() ? v.split(",").map((entry) => entry.trim()).filter(Boolean) : undefined,
                      )
                    }
                    placeholder="447700900000@s.whatsapp.net, ... (optional)"
                  />
                </FieldRow>

                {waQr && (
                  <div
                    className="flex flex-col items-center gap-[var(--space-2)] border-t border-[var(--separator)] py-[var(--space-4)]"
                  >
                    <div
                      className="text-[length:var(--text-caption1)] font-semibold text-[var(--text-secondary)]"
                    >
                      Scan with WhatsApp to connect
                    </div>
                    <img
                      src={waQr}
                      alt="WhatsApp QR Code"
                      // A QR code scans dark on light, so its plate is the light theme's surface in either theme.
                      data-theme="light"
                      className="h-[200px] w-[200px] rounded-[var(--radius-md)] bg-surface p-[var(--space-2)] shadow-surface"
                    />
                    <div
                      className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)]"
                    >
                      Open WhatsApp → Linked Devices → Link a Device
                    </div>
                  </div>
                )}
                {config.connectors?.whatsapp && waStatus === "ok" && (
                  <div
                    className="flex items-center gap-[var(--space-1)] pb-[var(--space-3)] text-[length:var(--text-caption1)] font-semibold text-[var(--success-soft-foreground)]"
                  >
                    <Check size={14} aria-hidden />
                    Connected
                  </div>
                )}

                {/* Connector Instances */}
                <WellSubheading
                  action={
                  <div className="flex items-center gap-[var(--space-2)]">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={async () => {
                        try {
                          const result = await api.reloadConnectors()
                          const parts: string[] = []
                          if (result.stopped.length) parts.push(`Stopped: ${result.stopped.join(", ")}`)
                          if (result.started.length) parts.push(`Started: ${result.started.join(", ")}`)
                          if (result.errors.length) parts.push(`Errors: ${result.errors.join(", ")}`)
                          alert(parts.length ? parts.join("\n") : "No connector instances to reload")
                        } catch {
                          alert("Failed to reload connectors")
                        }
                      }}
                    >
                      <RotateCcw size={12} />
                      Reload
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        const instances = [...(config.connectors?.instances || [])]
                        const id = `discord-${instances.length + 1}`
                        instances.push({ id, type: "discord" })
                        updateConfig(["connectors", "instances"], instances)
                      }}
                    >
                      <Plus size={12} />
                      Add Instance
                    </Button>
                  </div>
                  }
                >
                  Connector Instances
                </WellSubheading>
                <WellHint>
                  Add multiple connector instances of the same type, each bound to a specific agent.
                </WellHint>
                {(config.connectors?.instances || []).map((instance: any, idx: number) => (
                  <div
                    key={instance.id || idx}
                    className="border-t border-[var(--separator)]"
                  >
                    <div className="flex min-h-[44px] items-center justify-between pt-[var(--space-2)]">
                      <div className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
                        {instance.id || `Instance ${idx + 1}`}
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Remove ${instance.id || `instance ${idx + 1}`}`}
                        className="text-[var(--danger-soft-foreground)]"
                        onClick={() => {
                          const instances = [...(config.connectors?.instances || [])]
                          instances.splice(idx, 1)
                          updateConfig(["connectors", "instances"], instances.length > 0 ? instances : undefined)
                        }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                    <FieldRow label="Instance ID">
                      <SettingsInput
                        value={instance.id ?? ""}
                        onChange={(v) => {
                          const instances = [...(config.connectors?.instances || [])]
                          instances[idx] = { ...instances[idx], id: v }
                          updateConfig(["connectors", "instances"], instances)
                        }}
                        placeholder="e.g. discord-vox"
                      />
                    </FieldRow>
                    <FieldRow label="Type">
                      <SettingsSelect
                        ariaLabel={`${instance.id || `Instance ${idx + 1}`} type`}
                        value={instance.type ?? "discord"}
                        onChange={(v) => {
                          const instances = [...(config.connectors?.instances || [])]
                          instances[idx] = { ...instances[idx], type: v as "discord" | "slack" | "whatsapp" }
                          updateConfig(["connectors", "instances"], instances)
                        }}
                        options={[
                          { value: "discord", label: "Discord" },
                          { value: "slack", label: "Slack" },
                          { value: "whatsapp", label: "WhatsApp" },
                        ]}
                      />
                    </FieldRow>
                    <FieldRow label="Agent">
                      <SettingsSelect
                        ariaLabel={`${instance.id || `Instance ${idx + 1}`} agent`}
                        value={instance.employee ?? ""}
                        onChange={(v) => {
                          const instances = [...(config.connectors?.instances || [])]
                          instances[idx] = { ...instances[idx], employee: v || undefined }
                          updateConfig(["connectors", "instances"], instances)
                        }}
                        options={[
                          { value: "", label: "Default (COO)" },
                          ...employees.map((e) => ({ value: e.name, label: e.displayName })),
                        ]}
                      />
                    </FieldRow>
                    {/* Type-specific fields */}
                    {(instance.type === "discord" || !instance.type) && (
                      <>
                        <FieldRow label="Bot Token">
                          <SettingsInput
                            type="password"
                            value={instance.botToken ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], botToken: v }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="Bot token..."
                          />
                        </FieldRow>
                        <FieldRow label="Guild ID">
                          <SettingsInput
                            value={instance.guildId ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], guildId: v.trim() || undefined }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="Server/Guild ID"
                          />
                        </FieldRow>
                        <FieldRow label="Channel ID">
                          <SettingsInput
                            value={instance.channelId ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], channelId: v.trim() || undefined }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="Restrict to channel (optional)"
                          />
                        </FieldRow>
                        <FieldRow label="Allow From">
                          <SettingsInput
                            value={Array.isArray(instance.allowFrom) ? instance.allowFrom.join(", ") : instance.allowFrom ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], allowFrom: v.trim() ? v.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="User IDs, comma-separated (optional)"
                          />
                        </FieldRow>
                      </>
                    )}
                    {instance.type === "slack" && (
                      <>
                        <FieldRow label="App Token">
                          <SettingsInput
                            type="password"
                            value={instance.appToken ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], appToken: v }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="xapp-..."
                          />
                        </FieldRow>
                        <FieldRow label="Bot Token">
                          <SettingsInput
                            type="password"
                            value={instance.botToken ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], botToken: v }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="xoxb-..."
                          />
                        </FieldRow>
                      </>
                    )}
                    {instance.type === "whatsapp" && (
                      <>
                        <FieldRow label="Auth Directory">
                          <SettingsInput
                            value={instance.authDir ?? ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], authDir: v.trim() || undefined }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="Default: ~/.hundredfold/.whatsapp-auth"
                          />
                        </FieldRow>
                        <FieldRow label="Allow From">
                          <SettingsInput
                            value={Array.isArray(instance.allowFrom) ? instance.allowFrom.join(", ") : ""}
                            onChange={(v) => {
                              const instances = [...(config.connectors?.instances || [])]
                              instances[idx] = { ...instances[idx], allowFrom: v.trim() ? v.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined }
                              updateConfig(["connectors", "instances"], instances)
                            }}
                            placeholder="Phone JIDs, comma-separated"
                          />
                        </FieldRow>
                      </>
                    )}
                  </div>
                ))}

                <WellSubheading>Web UI</WellSubheading>
                <WellHint>
                  Web conversations use queued one-shot resume flow for both engines.
                </WellHint>
              </Section>}

              {/* -- Section 6: Cron -- */}
              {shown("cron") && <Section title="Cron">
                <WellSubheading>Default Delivery</WellSubheading>
                <WellHint>
                  When a cron job has no delivery configured, results will be sent here.
                </WellHint>
                <FieldRow label="Connector">
                  <SettingsSelect
                    ariaLabel="Cron delivery connector"
                    value={config.cron?.defaultDelivery?.connector ?? ""}
                    onChange={(v) =>
                      updateConfig(["cron", "defaultDelivery", "connector"], v || undefined)
                    }
                    options={[
                      { value: "", label: "None (fire & forget)" },
                      { value: "web", label: "Web" },
                      { value: "slack", label: "Slack" },
                    ]}
                  />
                </FieldRow>
                {config.cron?.defaultDelivery?.connector && (
                  <FieldRow label="Channel">
                    <SettingsInput
                      value={config.cron?.defaultDelivery?.channel ?? ""}
                      onChange={(v) =>
                        updateConfig(["cron", "defaultDelivery", "channel"], v)
                      }
                      placeholder="#general"
                    />
                  </FieldRow>
                )}
              </Section>}

              {/* -- Section 7: Logging -- */}
              {shown("logging") && <Section title="Logging">
                <FieldRow label="Level">
                  <SettingsSelect
                    ariaLabel="Log level"
                    value={config.logging?.level ?? "info"}
                    onChange={(v) => updateConfig(["logging", "level"], v)}
                    options={[
                      { value: "debug", label: "Debug" },
                      { value: "info", label: "Info" },
                      { value: "warn", label: "Warn" },
                      { value: "error", label: "Error" },
                    ]}
                  />
                </FieldRow>
                <FieldRow label="Stdout">
                  <ToggleSwitch
                    checked={config.logging?.stdout ?? true}
                    ariaLabel="Log to stdout"
                    onChange={(v) => updateConfig(["logging", "stdout"], v)}
                  />
                </FieldRow>
                <FieldRow label="File Logging">
                  <ToggleSwitch
                    checked={config.logging?.file ?? false}
                    ariaLabel="Log to file"
                    onChange={(v) => updateConfig(["logging", "file"], v)}
                  />
                </FieldRow>
              </Section>}

              {/* -- Section 8: Voice (voice mode) -- */}
              {shown("voice") && <><VoiceSection
                onChange={updateConfig}
                spokenSpeed={config.voice?.tts?.speed}
                voiceModeOn={config.voice?.enabled === true}
              />

              {config.voice?.enabled === true && (
                <VoiceStyleSection value={config.voice.stylePrompt ?? ""} onChange={updateConfig} />
              )}
              {/* -- Voice mode: the sound cues -- */}
              <VoiceModeSection cues={config.voice?.cues} onChange={updateConfig} /></>}

              {/* Edits save themselves; reloading is how the operator throws one
                  away or picks up a hand edit. Quiet fill, in the shared grammar. */}
              <div
                className="mb-[var(--space-8)] flex justify-end"
              >
                <Button variant="secondary" onClick={() => loadConfig()}>
                  <RotateCcw size={15} />
                  Reload
                </Button>
              </div>
            </>
          ))}

          {/* The apps list is a page of its own, framed here as the section. */}
          {shown("apps") && <AppsWriteProvider value={aroundAppsWrite}><InTab><AppsSettingsPage /></InTab></AppsWriteProvider>}
          {shown("reset") && <ResetSection resetAll={resetAll} />}
      </SettingsFrame>
    </PageLayout>
  )
}
