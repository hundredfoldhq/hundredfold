import { RotateCcw, Trash2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { Section } from "./shared"

export function ResetSection({ resetAll }: { resetAll: () => void }) {
  // Destructive actions use the quiet danger tint rather than a solid alarm block.
  return (
    <Section title="Reset">
      <div
        className="flex flex-wrap items-center gap-[var(--space-3)] py-[var(--space-3)]"
      >
        <Button
          variant="secondary"
          onClick={() => {
            localStorage.removeItem("hundredfold-onboarded")
            window.location.reload()
          }}
        >
          <RotateCcw size={15} />
          Re-run Onboarding
        </Button>
        <Button
          variant="ghost"
          className="text-[var(--danger-soft-foreground)] [--button-bg:var(--danger-soft)] [--button-bg-hover:var(--danger-soft-hover)]"
          onClick={() => {
            if (
              window.confirm("Reset all settings to defaults?")
            ) {
              localStorage.removeItem("hundredfold-settings")
              localStorage.removeItem("hundredfold-theme")
              resetAll()
              window.location.reload()
            }
          }}
        >
          <Trash2 size={15} />
          Reset All Settings
        </Button>
      </div>
    </Section>
  )
}
