import { lazy, Suspense, useCallback, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { RotateCcw, Trash2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { LoadBoundary, useIdlePreload } from "@/components/ui/lazy-overlay"
import { api, type OnboardingStatus } from "@/lib/api"
import { askConfirm } from "@/lib/ask"
import { queryKeys } from "@/lib/query-keys"
import { Section } from "./shared"
import { InlineMessage } from "@/components/ui/inline-message"

const loadWizard = () => import("@/components/onboarding-wizard").then((m) => ({ default: m.OnboardingWizard }))
const OnboardingWizard = lazy(loadWizard)

/** A failure here is left for the press to report. */
function preloadWizard() {
  void loadWizard().catch(() => {})
  void preloadDialogPopup().catch(() => {})
}

/** The setup wizard run again, from the setup the instance has saved. */
function useRerunOnboarding() {
  const queryClient = useQueryClient()
  /** What the wizard opened from; null while it is closed. */
  const [rerun, setRerun] = useState<OnboardingStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const loading = useRef(false)
  const closeWizard = useCallback(() => setRerun(null), [])
  useIdlePreload(preloadWizard)

  async function rerunOnboarding() {
    // Not `disabled` on the button: the dialog gives focus back to it, and a disabled one has lost it.
    if (loading.current) return
    loading.current = true
    setFailed(false)
    try {
      // Read afresh: the cached answer is from when the app loaded.
      setRerun(await queryClient.fetchQuery({ queryKey: queryKeys.onboarding, queryFn: () => api.getOnboarding(), staleTime: 0, retry: false }))
    } catch {
      setFailed(true)
    } finally {
      loading.current = false
    }
  }

  return { rerun, failed, closeWizard, rerunOnboarding }
}

async function resetAllSettings(resetAll: () => void) {
  if (await askConfirm({ title: "Reset all settings to defaults?", action: "Reset", destructive: true })) {
    localStorage.removeItem("hundredfold-settings")
    localStorage.removeItem("hundredfold-theme")
    resetAll()
    window.location.reload()
  }
}

export function ResetSection({ resetAll }: { resetAll: () => void }) {
  const { rerun, failed, closeWizard, rerunOnboarding } = useRerunOnboarding()

  // Destructive actions use the quiet danger tint rather than a solid alarm block.
  return (
    <Section title="Reset">
      <div
        className="flex flex-wrap items-center gap-[var(--space-3)] py-[var(--space-3)]"
      >
        <Button
          variant="secondary"
          onPointerEnter={preloadWizard}
          onFocus={preloadWizard}
          onClick={() => void rerunOnboarding()}
        >
          <RotateCcw size={15} />
          Re-run Onboarding
        </Button>
        <Button
          variant="ghost"
          className="text-[var(--danger-soft-foreground)] [--button-bg:var(--danger-soft)] [--button-bg-hover:var(--danger-soft-hover)]"
          onClick={() => void resetAllSettings(resetAll)}
        >
          <Trash2 size={15} />
          Reset All Settings
        </Button>
      </div>
      {failed ? (
        <InlineMessage level="error">
          Couldn&apos;t load your setup. Check that the gateway is running, then try again.
        </InlineMessage>
      ) : null}
      {rerun ? (
        <LoadBoundary what="The setup wizard" onFailed={closeWizard}>
          <Suspense fallback={null}>
            <OnboardingWizard saved={rerun} onClose={closeWizard} />
          </Suspense>
        </LoadBoundary>
      ) : null}
    </Section>
  )
}
