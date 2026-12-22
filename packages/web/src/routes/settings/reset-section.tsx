import { lazy, Suspense, useCallback, useState } from "react"
import { createPortal } from "react-dom"
import { useQueryClient } from "@tanstack/react-query"
import { RotateCcw, Trash2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { api, type OnboardingStatus } from "@/lib/api"
import { queryKeys } from "@/lib/query-keys"
import { Section } from "./shared"

const OnboardingWizard = lazy(() => import("@/components/onboarding-wizard").then((m) => ({ default: m.OnboardingWizard })))

/** Opens the setup wizard over the page, from the setup the instance has saved. */
function useRerunOnboarding() {
  const queryClient = useQueryClient()
  /** The saved setup the wizard is running again from; null while it is closed. */
  const [rerun, setRerun] = useState<OnboardingStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const closeWizard = useCallback(() => setRerun(null), [])

  async function rerunOnboarding() {
    setFailed(false)
    setLoading(true)
    try {
      // Read afresh: the cached answer is from when the app loaded.
      setRerun(await queryClient.fetchQuery({ queryKey: queryKeys.onboarding, queryFn: () => api.getOnboarding(), staleTime: 0, retry: false }))
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  return { rerun, loading, failed, closeWizard, rerunOnboarding }
}

function resetAllSettings(resetAll: () => void) {
  if (window.confirm("Reset all settings to defaults?")) {
    localStorage.removeItem("hundredfold-settings")
    localStorage.removeItem("hundredfold-theme")
    resetAll()
    window.location.reload()
  }
}

export function ResetSection({ resetAll }: { resetAll: () => void }) {
  const { rerun, loading, failed, closeWizard, rerunOnboarding } = useRerunOnboarding()

  // Destructive actions use the quiet danger tint rather than a solid alarm block.
  return (
    <Section title="Reset">
      <div
        className="flex flex-wrap items-center gap-[var(--space-3)] py-[var(--space-3)]"
      >
        <Button
          variant="secondary"
          disabled={loading}
          onClick={() => void rerunOnboarding()}
        >
          <RotateCcw size={15} />
          Re-run Onboarding
        </Button>
        <Button
          variant="ghost"
          className="text-[var(--danger-soft-foreground)] [--button-bg:var(--danger-soft)] [--button-bg-hover:var(--danger-soft-hover)]"
          onClick={() => resetAllSettings(resetAll)}
        >
          <Trash2 size={15} />
          Reset All Settings
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--system-red)]">
          Couldn&apos;t load your setup. Check that the gateway is running, then try again.
        </p>
      ) : null}
      {rerun
        ? createPortal(
            <Suspense fallback={null}>
              <OnboardingWizard saved={rerun} onClose={closeWizard} />
            </Suspense>,
            document.body,
          )
        : null}
    </Section>
  )
}
