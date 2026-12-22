
import { useCallback, useEffect, useState } from "react"
import { useNavigate, useLocation } from "react-router-dom"
import {
  MessageSquare,
  Users,
  Clock,
  DollarSign,
  Activity,
  Check,
  ArrowLeft,
  ArrowRight,
  Rocket,
  X,
} from "@/components/ui/icon"
import { useQueryClient } from "@tanstack/react-query"
import { useSettings } from "@/routes/settings-provider"
import { useTheme } from "@/routes/providers"
import { THEMES } from "@/lib/themes"
import { engineDisplayName } from "@/lib/engine-names"
import { api, type EnginesResponse, type ModelInfo, type OnboardingStatus } from "@/lib/api"
import { queryKeys } from "@/lib/query-keys"
import { changedNames, choiceDiffers, savedNames, useRevertibleLook } from "@/components/onboarding-rerun"
import { useModelRegistry, engineList, effortLevelsFor, defaultEffort } from "@/hooks/use-model-registry"
import { buildNewSessionParams } from "@/components/chat/new-chat-helpers"
import { resolveTodoIdPrefix } from "@/lib/todo-id"
import { PRODUCT_NAME } from "@/lib/brand"
import { BrandMark } from "@/components/brand-mark"
import { OnboardingTeamStep } from "@/components/onboarding-team-step"
import { useOnboarding } from "@/hooks/use-onboarding"

/**
 * Opens the first chat. It names the skill because nothing else starts the guided tour: the gateway stops
 * its own onboarding prompt as soon as this wizard is saved, so that no later chat gets the tour again.
 */
function firstMessage(teams: string[]): string {
  const withTeam = teams.length > 0 ? ` with the ${teams.join(" and the ")}` : ""
  return `Hi! I just finished setup${withTeam}. Use your onboarding skill to help me get started. 👋`
}

interface EngineChoice {
  engine: string | undefined
  model: string | undefined
  /** None for a model that has no effort levels: the gateway refuses a chat that asks for one. */
  effortLevel: string | undefined
}

/** An engine on its default model, or undefined while the registry lists no model for it. */
function defaultChoiceFor(registry: EnginesResponse, engine: string): EngineChoice | undefined {
  const entry = registry.engines?.[engine]
  if (!entry?.models?.length) return undefined
  const model = entry.defaultModel ?? entry.models[0]?.id
  return { engine, model, effortLevel: defaultEffort(effortLevelsFor(registry, engine, model)) }
}

const LANGUAGES = [
  "English", "Spanish", "French", "German", "Portuguese", "Italian", "Dutch",
  "Russian", "Chinese", "Japanese", "Korean", "Arabic", "Hindi", "Bulgarian",
]

// ---------------------------------------------------------------------------
// Accent color presets
// ---------------------------------------------------------------------------

const ACCENT_PRESETS = [
  { label: "Red", value: "#EF4444" },
  { label: "Orange", value: "#F97316" },
  { label: "Amber", value: "#F59E0B" },
  { label: "Yellow", value: "#EAB308" },
  { label: "Lime", value: "#84CC16" },
  { label: "Green", value: "#22C55E" },
  { label: "Emerald", value: "#10B981" },
  { label: "Cyan", value: "#06B6D4" },
  { label: "Blue", value: "#3B82F6" },
  { label: "Indigo", value: "#6366F1" },
  { label: "Violet", value: "#8B5CF6" },
  { label: "Pink", value: "#EC4899" },
]

// ---------------------------------------------------------------------------
// Feature cards for overview step
// ---------------------------------------------------------------------------

const FEATURES = [
  { icon: MessageSquare, name: "Chat", desc: "Direct conversations with any agent" },
  { icon: Users, name: "Organization", desc: "Visual org chart of your AI team" },
  { icon: Clock, name: "Cron", desc: "Scheduled jobs with status monitoring" },
  { icon: DollarSign, name: "Engines", desc: "Token usage and rate-limit monitoring" },
  { icon: Activity, name: "Activity", desc: "Real-time logs and event stream" },
]

// ---------------------------------------------------------------------------
// Engine / model tiers — eyebrow labels for Claude only
// ---------------------------------------------------------------------------

/** Plain-language eyebrow labels shown only when the default engine is Claude
 *  and all three known model IDs are present in the registry. */
const CLAUDE_EYEBROW: Record<string, string> = {
  opus:                "Smartest",
  "claude-sonnet-4-6": "Balanced",
  "claude-haiku-4-5":  "Fastest",
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface OnboardingWizardProps {
  /** The saved setup, to run the wizard again on an instance that has one. */
  saved?: OnboardingStatus
  initialVisible?: boolean
  onClose?: () => void
}

/** A choice card in the wizard: a well, or the accent's soft fill and edge when chosen (its aria-pressed says so too). */
const OPTION = (active: boolean) =>
  active ? "bg-[var(--accent-fill)] border-[var(--accent)]" : "bg-surface-secondary border-[var(--separator)] hover:bg-surface-tertiary"

export function OnboardingWizard({ saved, initialVisible, onClose }: OnboardingWizardProps) {
  const {
    settings,
    setCompanyName,
    setPortalName,
    setOperatorName,
    setAccentColor,
    setLanguage,
  } = useSettings()
  const { theme, setTheme } = useTheme()
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const keepLook = useRevertibleLook(Boolean(saved), { theme, accentColor: settings.accentColor, setTheme, setAccentColor })
  // What was saved when the wizard opened: a later refetch must not change what counts as edited.
  const [before] = useState(() => (saved ? savedNames(saved) : undefined))

  const [visible, setVisible] = useState(Boolean(saved))
  /** True while the branded loading bridge is covering the chat-route mount. */
  const [launching, setLaunching] = useState(false)
  /**
   * The session ID created during onboarding — kept in state so the dismiss
   * effect below can compare it against location.search across renders.
   */
  const [launchingSessionId, setLaunchingSessionId] = useState<string | undefined>(undefined)
  const [step, setStep] = useState(0)
  const [, setDirection] = useState<"forward" | "back">("forward")

  // Local input values
  const [localCompany, setLocalCompany] = useState(before?.companyName ?? "")
  const [localCompanyPrefix, setLocalCompanyPrefix] = useState(before?.companyPrefix ?? "")
  const [localName, setLocalName] = useState(before?.portalName ?? "")
  const [localOperator, setLocalOperator] = useState(before?.operatorName ?? "")
  const [localLanguage, setLocalLanguage] = useState(before?.language ?? settings.language ?? "English")
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const { data: enginesData, isLoading: enginesLoading } = useModelRegistry()
  const [engineChoice, setEngineChoice] = useState<EngineChoice>({
    engine: undefined,
    model: undefined,
    effortLevel: undefined,
  })
  // How far the person's own pick goes; the rest follows the registry.
  const [picked, setPicked] = useState<"nothing" | "engine" | "model">("nothing")

  const { data: onboarding } = useOnboarding()
  const starterTeams = onboarding?.starterTeams ?? []
  const [chosenTeam, setChosenTeam] = useState<string | undefined>(undefined)
  const seed = firstMessage(starterTeams.filter((team) => team.installed || team.id === chosenTeam).map((team) => team.name))

  const TOTAL_STEPS = 6
  // A saved company name and prefix that are left alone are not validated again: they are not sent.
  const identityKept = before !== undefined && localCompany === before.companyName && localCompanyPrefix === before.companyPrefix
  const todoPrefixPreview = identityKept
    ? saved?.todoPrefix
    : resolveTodoIdPrefix(localCompany, localCompanyPrefix || undefined)

  // First-run detection — check server-side flag, not just localStorage
  useEffect(() => {
    if (saved) return
    if (initialVisible) {
      setLocalCompany(settings.companyName ?? "")
      setLocalName(settings.portalName ?? "")
      setLocalOperator(settings.operatorName ?? "")
      setVisible(true)
      return
    }
    // If localStorage says onboarded, trust it (fast path)
    if (typeof window !== "undefined" && localStorage.getItem("hundredfold-onboarded")) {
      return
    }
    // Otherwise check server — the onboarded flag persists across browsers
    api.getOnboarding().then((data) => {
      if (data.onboarded) {
        localStorage.setItem("hundredfold-onboarded", "true")
      } else if (data.needed) {
        setVisible(true)
      }
    }).catch(() => {
      // Fallback: show wizard if we can't reach the server and no localStorage flag
      if (!localStorage.getItem("hundredfold-onboarded")) {
        setVisible(true)
      }
    })
  }, [saved, initialVisible])

  // Whatever the person has not picked follows the registry's default: just after the gateway starts the
  // registry still holds placeholders, and what is chosen here is saved.
  useEffect(() => {
    if (picked === "model" || !enginesData) return
    // A default that is not installed is not offered below, so start on the first engine that is.
    const installed = engineList(enginesData)
    const defaultEng = installed.some((e) => e.name === enginesData.default) ? enginesData.default : (installed[0]?.name ?? enginesData.default)
    setEngineChoice((current) => {
      const engine = picked === "engine" && current.engine ? current.engine : defaultEng
      return defaultChoiceFor(enginesData, engine) ?? current
    })
  }, [picked, enginesData])

  // Dismiss the loading bridge once the ?session= navigation has landed.
  // ?session= is the PERSISTENT selection
  // (ChatPage derives the active session from the URL), so ChatPane mounts with
  // sessionId + the seed message in the same render the param appears — there
  // is no consume step to wait on any more.
  // One requestAnimationFrame lets the browser commit that paint before we drop
  // the overlay → no blank frame between the loading bridge and the seed message.
  useEffect(() => {
    if (!launching || !launchingSessionId) return
    const params = new URLSearchParams(location.search)
    if (params.get('session') !== launchingSessionId) return // not yet navigated
    const rafId = requestAnimationFrame(() => {
      setLaunching(false)
      setVisible(false)
      setLaunchingSessionId(undefined)
      onClose?.()
    })
    return () => cancelAnimationFrame(rafId)
  }, [launching, launchingSessionId, location.search, onClose])

  /** Keeps this browser's copy of the names in step with what is typed. */
  const commitNames = useCallback(() => {
    setCompanyName(localCompany || null)
    setPortalName(localName || null)
    setOperatorName(localOperator || null)
    setLanguage(localLanguage || "English")
  }, [localCompany, localName, localOperator, localLanguage, setCompanyName, setPortalName, setOperatorName, setLanguage])

  /** Saves the wizard. Run again on a set-up instance, only what changed is sent, and nothing if nothing did. */
  const save = useCallback(async () => {
    const chosen = { engine: engineChoice.engine, model: engineChoice.model, effortLevel: engineChoice.effortLevel }
    if (!before) {
      await api.completeOnboarding({
        companyName: localCompany || undefined,
        companyPrefix: localCompanyPrefix || undefined,
        portalName: localName || undefined,
        operatorName: localOperator || undefined,
        language: localLanguage || undefined,
        ...chosen,
        team: chosenTeam,
      })
      localStorage.setItem("hundredfold-onboarded", "true")
      return chosen
    }
    const engineChanged = picked !== "nothing" && choiceDiffers(enginesData, engineChoice)
    const changes = {
      ...changedNames(before, {
        companyName: localCompany,
        companyPrefix: localCompanyPrefix,
        portalName: localName,
        operatorName: localOperator,
        language: localLanguage,
      }),
      ...(engineChanged ? chosen : {}),
      team: chosenTeam,
    }
    if (!saved?.onboarded || Object.values(changes).some((value) => value !== undefined)) {
      await api.completeOnboarding(changes)
      commitNames()
      void queryClient.invalidateQueries({ queryKey: queryKeys.onboarding })
    }
    keepLook()
    // An unchanged engine is left to the gateway's own defaults, effort included.
    return engineChanged ? chosen : {}
  }, [before, saved?.onboarded, localCompany, localCompanyPrefix, localName, localOperator, localLanguage, engineChoice, picked, enginesData, chosenTeam, commitNames, queryClient, keepLook])

  const handleNext = useCallback(async () => {
    // Commit name/operator/language on step 0. Run again, nothing is kept until the end.
    if (step === 0 && !before) commitNames()

    if (step < TOTAL_STEPS - 1) {
      setDirection("forward")
      setStep(step + 1)
    } else {
      // Complete — persist to backend, then close ONLY on a confirmed save.
      // Setting the localStorage flag before the POST succeeds would hide the
      // wizard while the server still thinks onboarding is pending (it would
      // reappear on another device, and the name/language would be lost).
      setSubmitting(true)
      setSubmitError(null)
      try {
        const choice = await save()
        // Create the COO session, then show the branded loading bridge while
        // the chat route mounts (so there is never a blank screen).
        let launchSessionId: string | undefined
        try {
          const params = buildNewSessionParams({
            message: seed,
            selectedEmployee: null,
            ...choice,
          })
          const session = (await api.createSession(params)) as { id?: string }
          launchSessionId = session?.id
        } catch {
          // fall through — navigate to home
        }

        if (launchSessionId) {
          // Store the seed so ChatPane can display it (and arm loading=true) the
          // moment it mounts — before useLiveSession's first fetch returns.
          try {
            sessionStorage.setItem("hundredfold-onboarding-seed", JSON.stringify({
              sessionId: launchSessionId,
              message: { id: crypto.randomUUID(), role: "user", content: seed, timestamp: Date.now() },
            }))
          } catch { /* ignore — sessionStorage unavailable */ }
          // Navigate to /?session= (the actual ChatPage route — NOT /chat, which
          // is a <Navigate to="/" replace> redirect that drops query params).
          // The dismiss effect above watches for ?session= to be cleared from the
          // URL (ChatPage's deep-link effect calls handleSelect + setSearchParams
          // in the same batch), then drops the overlay via requestAnimationFrame.
          if (before) {
            // Run again, the wizard may sit over a tab, whose location never shows the new chat:
            // nothing would take a loading bridge down.
            onClose?.()
          } else {
            setLaunchingSessionId(launchSessionId)
            setLaunching(true)
          }
          navigate(`/?session=${launchSessionId}`)
        } else {
          // createSession failed — close wizard and fall back to home.
          setVisible(false)
          onClose?.()
          navigate("/")
        }
      } catch (error) {
        setSubmitError((error as { code?: string }).code === "TEAM_NOT_ADDED" ? (error as Error).message : "Couldn't save your setup. Check that the gateway is running, then try again.")
      } finally {
        setSubmitting(false)
      }
    }
  }, [step, before, commitNames, save, onClose, navigate, seed])

  const handleBack = useCallback(() => {
    if (step > 0) {
      setDirection("back")
      setStep(step - 1)
      setSubmitError(null)
    }
  }, [step])

  // Escape closes a rerun, as the button does; a first run has nowhere to go back to.
  useEffect(() => {
    if (!saved || submitting || launching) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose?.()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [saved, submitting, launching, onClose])

  if (!visible && !launching) return null

  // Loading bridge: shown after "Get Started" while the /chat route mounts.
  // It is a solid sheet with the mark, not the wizard's scrim, so the change on
  // "Get Started" from scrim to solid is deliberate: the screen stays branded
  // and non-blank, and the chat does not show through while the route mounts.
  if (launching) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-[var(--space-4)] bg-background">
        <BrandMark size={72} className="animate-pulse" />
        <p className="brand-wordmark text-[length:var(--text-title3)] text-[var(--text-primary)]">
          Summoning {localName || PRODUCT_NAME}…
        </p>
      </div>
    )
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Setup" className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]">
      <div className="animate-fade-in w-full max-w-[520px] mx-[var(--space-4)] rounded-[var(--radius-xl)] bg-overlay shadow-overlay overflow-hidden flex flex-col max-h-[90vh]">
        {/* Step indicator: the dots draw progress, the words under them say it */}
        <div className="relative flex flex-col items-center pt-[var(--space-5)] px-[var(--space-5)] pb-[var(--space-4)] border-b border-[var(--separator)]">
          {saved ? (
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              aria-label="Close"
              className="absolute right-[var(--space-2)] top-[var(--space-2)] inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-[var(--radius-md)] border-none bg-transparent text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X size={18} aria-hidden />
            </button>
          ) : null}
          <div className="flex justify-center gap-[var(--space-2)]">
            {Array.from({ length: TOTAL_STEPS }).map((_, i) => (
              <div
                key={i}
                aria-hidden
                className="h-1.5 rounded-full transition-all duration-300"
                style={{
                  width: i === step ? 28 : 8,
                  background: i <= step ? "var(--accent)" : "var(--fill-tertiary)",
                  opacity: i < step ? 0.45 : 1,
                }}
              />
            ))}
          </div>
          <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] mt-[var(--space-2)] font-[var(--weight-medium)]">
            Step {step + 1} of {TOTAL_STEPS}
          </p>
        </div>

        {/* Step content */}
        <div className="px-[var(--space-6)] pt-[var(--space-5)] pb-[var(--space-4)] overflow-y-auto flex-1">
          {/* Step 0: Welcome */}
          {step === 0 && (
            <div
              key="step-0"
              className="animate-fade-in text-center"
            >
              <BrandMark size={72} className="mx-auto mb-[var(--space-4)]" />
              <h2 className="brand-wordmark text-[length:var(--text-title1)] text-[var(--text-primary)] mb-[var(--space-2)]">
                Welcome to {localName || PRODUCT_NAME}
              </h2>
              <p className="text-[length:var(--text-subheadline)] text-[var(--text-secondary)] leading-[var(--leading-relaxed)] max-w-[380px] mx-auto mb-[var(--space-5)]">
                Your AI team management portal. Let&apos;s get you set up.
              </p>

              <div className="flex flex-col gap-[var(--space-3)] text-left">
                <div>
                  <label htmlFor="onboarding-company-name" className="block text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-1)]">
                    Company Name
                  </label>
                  <input
                    id="onboarding-company-name"
                    type="text"
                    className="apple-input min-h-11 w-full bg-surface-secondary rounded-[var(--radius-md)] px-3 py-2 text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none border border-transparent focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-tertiary)]"
                    placeholder="Acme Labs"
                    value={localCompany}
                    onChange={(e) => setLocalCompany(e.target.value)}
                    autoFocus
                  />
                  <label htmlFor="onboarding-company-prefix" className="mt-[var(--space-3)] block text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-1)]">
                    Todo Prefix Override
                  </label>
                  <input
                    id="onboarding-company-prefix"
                    type="text"
                    maxLength={3}
                    className="apple-input min-h-11 w-full bg-surface-secondary rounded-[var(--radius-md)] px-3 py-2 text-[length:var(--text-subheadline)] text-[var(--text-primary)] uppercase outline-none border border-transparent focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-tertiary)]"
                    placeholder="Optional, e.g. ACM"
                    value={localCompanyPrefix}
                    onChange={(e) => setLocalCompanyPrefix(e.target.value.toUpperCase())}
                  />
                  {identityKept && !localCompany ? null : todoPrefixPreview ? (
                    <p className="mt-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
                      &quot;{localCompany}&quot; produces {todoPrefixPreview}-1, {todoPrefixPreview}-2, ... You can change it later in Settings; Todos you already have keep their IDs.
                    </p>
                  ) : (
                    <p role="alert" className="mt-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--system-red)]">
                      {localCompanyPrefix
                        ? "The override must be exactly three uppercase Latin letters."
                        : "Enter a company name with at least three Latin letters."}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="onboarding-portal-name" className="block text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-1)]">
                    Portal Name
                  </label>
                  <input
                    id="onboarding-portal-name"
                    type="text"
                    className="apple-input min-h-11 w-full bg-surface-secondary rounded-[var(--radius-md)] px-3 py-2 text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none border border-transparent focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-tertiary)]"
                    placeholder={PRODUCT_NAME}
                    value={localName}
                    onChange={(e) => setLocalName(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="onboarding-operator-name" className="block text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-1)]">
                    What should we call you?
                  </label>
                  <input
                    id="onboarding-operator-name"
                    type="text"
                    className="apple-input min-h-11 w-full bg-surface-secondary rounded-[var(--radius-md)] px-3 py-2 text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none border border-transparent focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-tertiary)]"
                    placeholder="Your Name"
                    value={localOperator}
                    onChange={(e) => setLocalOperator(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="onboarding-language" className="block text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-1)]">
                    Preferred Language
                  </label>
                  <select
                    id="onboarding-language"
                    value={localLanguage}
                    onChange={(e) => setLocalLanguage(e.target.value)}
                    className="min-h-11 w-full bg-surface-secondary rounded-[var(--radius-md)] px-3 py-2 text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none border border-transparent focus:border-[var(--accent)] transition-colors cursor-pointer"
                  >
                    {[...LANGUAGES, ...(LANGUAGES.includes(localLanguage) ? [] : [localLanguage])].map((language) => (
                      <option key={language} value={language}>{language}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* Step 1: Theme */}
          {step === 1 && (
            <div key="step-1" className="animate-fade-in">
              <h2 className="text-[length:var(--text-title1)] font-[var(--weight-bold)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] mb-[var(--space-1)]">
                Choose your theme
              </h2>
              <p className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)] mb-[var(--space-4)]">
                Pick the look that suits you. This applies live.
              </p>

              <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-[var(--space-3)]">
                {THEMES.map((t) => {
                  const isActive = theme === t.id
                  return (
                    <button
                      key={t.id}
                      onClick={() => setTheme(t.id)}
                      aria-pressed={isActive}
                      className={`flex flex-col items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-4)] rounded-[var(--radius-md)] border cursor-pointer transition-all duration-150 ${OPTION(isActive)}`}
                    >
                      <span className="text-[length:var(--text-title1)]" aria-hidden>{t.emoji}</span>
                      <span className={`text-[length:var(--text-footnote)] ${isActive ? "font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]" : "font-[var(--weight-medium)] text-[var(--text-secondary)]"}`}>
                        {t.label}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Step 2: Accent Color */}
          {step === 2 && (
            <div key="step-2" className="animate-fade-in">
              <h2 className="text-[length:var(--text-title1)] font-[var(--weight-bold)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] mb-[var(--space-1)]">
                Pick an accent color
              </h2>
              <p className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)] mb-[var(--space-4)]">
                Personalize with your favorite color.
              </p>

              <div className="bg-surface-secondary rounded-[var(--radius-lg)] p-[var(--space-5)]">
                <div className="grid grid-cols-6 gap-[var(--space-4)] justify-items-center">
                  {ACCENT_PRESETS.map((preset) => {
                    const isActive = settings.accentColor === preset.value
                    return (
                      <button
                        key={preset.value}
                        onClick={() => setAccentColor(preset.value)}
                        aria-label={preset.label}
                        aria-pressed={isActive}
                        title={preset.label}
                        className="w-10 h-10 rounded-full border-none cursor-pointer flex items-center justify-center transition-all duration-150"
                        style={{
                          background: preset.value,
                          transform: isActive ? "scale(1.12)" : "scale(1)",
                          outline: isActive
                            ? `3px solid ${preset.value}`
                            : "none",
                          outlineOffset: 4,
                        }}
                      >
                        {isActive && (
                          <Check size={18} color="var(--accent-contrast)" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Step 3: Engine + Model picker — registry-driven, no hardcoded engine */}
          {step === 3 && (
            <div key="step-3" className="animate-fade-in">
              <h2 className="text-[length:var(--text-title1)] font-[var(--weight-bold)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] mb-[var(--space-1)]">
                Choose your AI engine
              </h2>
              <p className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)] mb-[var(--space-4)]">
                Pick how your team thinks. You can change this anytime.
              </p>

              {enginesLoading ? (
                /* Still loading from registry */
                <div className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)] py-[var(--space-4)] text-center">
                  Loading engine options…
                </div>
              ) : !enginesData || engineList(enginesData).every(e => !e.models?.length) ? (
                /* Registry fetch failed or no models available — safe fallback */
                <div className="px-[var(--space-4)] py-[var(--space-3)] rounded-[var(--radius-md)] bg-surface-secondary text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
                  Using your default engine. You can configure models in Settings anytime.
                </div>
              ) : (
                <>
                  {/* (a) Engine selector */}
                  <div className="mb-[var(--space-4)]">
                    <p className="text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-2)]">
                      Engine
                    </p>
                    <div className="flex flex-col gap-[var(--space-2)]">
                      {engineList(enginesData)
                        .filter((entry) => entry.models?.length > 0)
                        .map(({ name: key }) => {
                          const isActive = engineChoice.engine === key
                          return (
                            <button
                              key={key}
                              onClick={() => {
                                setPicked("engine")
                                setEngineChoice((current) => defaultChoiceFor(enginesData!, key) ?? current)
                              }}
                              aria-pressed={isActive}
                              className={`flex min-h-11 items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-2)] rounded-[var(--radius-md)] border cursor-pointer transition-all duration-150 text-left ${OPTION(isActive)}`}
                            >
                              <div className={`flex-1 text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] ${isActive ? "text-[var(--accent-soft-foreground)]" : "text-[var(--text-primary)]"}`}>
                                {engineDisplayName(key)}
                              </div>
                              {isActive && (
                                <div className="w-5 h-5 rounded-full bg-[var(--accent)] flex items-center justify-center shrink-0">
                                  <Check size={12} color="var(--accent-contrast)" aria-hidden />
                                </div>
                              )}
                            </button>
                          )
                        })}
                    </div>
                  </div>

                  {/* (b) Model selector for the selected engine */}
                  {(() => {
                    const selectedEntry = enginesData!.engines[engineChoice.engine ?? ""]
                    const models: ModelInfo[] = selectedEntry?.models ?? []
                    if (models.length === 0) return null
                    const useEyebrow =
                      engineChoice.engine === "claude" &&
                      ["opus", "claude-sonnet-4-6", "claude-haiku-4-5"].every(
                        id => models.some(m => m.id === id)
                      )
                    return (
                      <div>
                        <p className="text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-[var(--space-2)]">
                          Model
                        </p>
                        <div className="flex flex-col gap-[var(--space-2)]">
                          {models.map((m) => {
                            const isActive = engineChoice.model === m.id
                            const eyebrow = useEyebrow ? CLAUDE_EYEBROW[m.id] : undefined
                            return (
                              <button
                                key={m.id}
                                onClick={() => {
                                  setPicked("model")
                                  setEngineChoice({
                                    engine: engineChoice.engine,
                                    model: m.id,
                                    effortLevel: defaultEffort(effortLevelsFor(enginesData, engineChoice.engine, m.id)),
                                  })
                                }}
                                aria-pressed={isActive}
                                className={`flex items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-3)] rounded-[var(--radius-md)] border cursor-pointer transition-all duration-150 text-left ${OPTION(isActive)}`}
                              >
                                <div className="flex-1 min-w-0">
                                  {eyebrow && (
                                    <div className="text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)] mb-px">
                                      {eyebrow}
                                    </div>
                                  )}
                                  <div className={`text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] ${isActive ? "text-[var(--accent-soft-foreground)]" : "text-[var(--text-primary)]"}`}>
                                    {m.label}
                                  </div>
                                  <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] mt-px">
                                    {m.id}
                                  </div>
                                </div>
                                {isActive && (
                                  <div className="w-5 h-5 rounded-full bg-[var(--accent)] flex items-center justify-center shrink-0">
                                    <Check size={12} color="var(--accent-contrast)" aria-hidden />
                                  </div>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })()}
                </>
              )}
            </div>
          )}

          {/* Step 4: Starter team */}
          {step === 4 && <OnboardingTeamStep teams={starterTeams} chosen={chosenTeam} onChoose={setChosenTeam} />}

          {/* Step 5: Overview */}
          {step === 5 && (
            <div key="step-5" className="animate-fade-in">
              <h2 className="text-[length:var(--text-title1)] font-[var(--weight-bold)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] mb-[var(--space-1)]">
                You&apos;re all set!
              </h2>
              <p className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)] mb-[var(--space-4)]">
                {saved ? "Get Started saves what you changed and starts a new chat." : <>Here&apos;s what you can do.</>}
              </p>

              <div className="flex flex-col gap-[var(--space-2)]">
                {FEATURES.map((f) => {
                  const Icon = f.icon
                  return (
                    <div
                      key={f.name}
                      className="flex items-center gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-3)] rounded-[var(--radius-md)] bg-surface-secondary"
                    >
                      <div className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--accent-fill)] flex items-center justify-center shrink-0">
                        <Icon
                          size={18}
                          className="text-[var(--accent-soft-foreground)]"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
                          {f.name}
                        </div>
                        <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
                          {f.desc}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        {submitError ? (
          <p
            role="alert"
            className="px-[var(--space-6)] pt-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--system-red)]"
          >
            {submitError}
          </p>
        ) : null}

        {/* Navigation footer */}
        <div className="flex justify-between items-center px-[var(--space-6)] pb-[var(--space-5)] pt-[var(--space-3)] gap-[var(--space-3)] border-t border-[var(--separator)]">
          {step > 0 ? (
            <button
              onClick={handleBack}
              className="px-[var(--space-4)] py-[var(--space-2)] rounded-[var(--radius-md)] bg-transparent hover:bg-[var(--fill-tertiary)] text-[var(--text-secondary)] border-none cursor-pointer text-[length:var(--text-subheadline)] font-[var(--weight-medium)] transition-all duration-150 inline-flex min-h-11 items-center gap-[var(--space-2)]"
            >
              <ArrowLeft size={16} />
              Back
            </button>
          ) : (
            <div />
          )}
          <button
            onClick={handleNext}
            disabled={submitting || (step === 0 && !todoPrefixPreview)}
            className="px-[var(--space-6)] py-[var(--space-2)] rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-contrast)] border-none cursor-pointer text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] transition-all duration-150 inline-flex min-h-11 items-center gap-[var(--space-2)] disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {step === 0
              ? "Next"
              : step === TOTAL_STEPS - 1
                ? (submitting ? "Saving…" : "Get Started")
                : "Next"}
            {step === TOTAL_STEPS - 1 ? (
              <Rocket size={16} />
            ) : (
              <ArrowRight size={16} />
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
