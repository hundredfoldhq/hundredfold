/** The accent swatches the picker offers, beside the picker that renders them.
 *  The first has no value: it clears the override, so the theme's own accent
 *  (a light-dark() pair, readable on both sheets) applies. */
export const ACCENT_PRESETS: { label: string; value: string | null }[] = [
  { label: "Default", value: null },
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

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { TEXT_SCALES } from "@/lib/settings"
import { THEMES } from "@/lib/themes"
import { useTheme } from "@/routes/providers"
import { useSettings } from "@/routes/settings-provider"
import { FieldBlock } from "./shared"

/**
 * The Appearance section's two step pickers.
 *
 * Both answer the same question — which one of these few looks do you want —
 * so both are the same control: a glyph, a label, and the accent fill standing
 * in for a selection ring rather than a border at rest.
 */

function PickerLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
      {children}
    </div>
  )
}

function StepButton({
  glyph,
  label,
  isActive,
  onClick,
}: {
  glyph: React.ReactNode
  label: string
  isActive: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      onClick={onClick}
      aria-pressed={isActive}
      className={cn(
        "h-auto min-h-0 w-full flex-col gap-[var(--space-1)] rounded-[var(--radius-md)] px-[var(--space-2)] py-[var(--space-3)] md:h-auto",
        isActive
          ? "[--button-bg:var(--accent-fill)] [--button-bg-hover:var(--accent-fill)]"
          : "[--button-bg:var(--surface)] [--button-bg-hover:var(--surface-tertiary)]",
      )}
    >
      {glyph}
      <span
        className={cn(
          "text-[length:var(--text-caption2)]",
          isActive
            ? "font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]"
            : "font-[var(--weight-medium)] text-[var(--text-secondary)]",
        )}
      >
        {label}
      </span>
    </Button>
  )
}

export function ThemePicker() {
  const { theme, setTheme } = useTheme()

  return (
    <FieldBlock>
      <PickerLabel>Theme</PickerLabel>
      <div className="grid grid-cols-3 gap-[var(--space-2)]">
        {THEMES.map((t) => (
          <StepButton
            key={t.id}
            glyph={<span className="text-[24px]">{t.emoji}</span>}
            label={t.label}
            isActive={theme === t.id}
            onClick={() => setTheme(t.id)}
          />
        ))}
      </div>
    </FieldBlock>
  )
}

export function TextSizePicker() {
  const { settings, setTextScale } = useSettings()

  return (
    <FieldBlock>
      <PickerLabel>Text Size</PickerLabel>
      <div className="grid grid-cols-4 gap-[var(--space-2)]">
        {TEXT_SCALES.map((step) => (
          <StepButton
            key={step.value}
            // A fixed rem, deliberately not a scaled token: the preview has to
            // show the four steps against each other, not all four rendered at
            // whichever one is currently selected. The slot is a fixed height so
            // the labels below stay on one line.
            glyph={
              <span
                className="flex h-[32px] items-center leading-none text-[var(--text-primary)]"
                style={{ fontSize: `calc(1.25rem * ${step.value})` }}
              >
                Aa
              </span>
            }
            label={step.label}
            isActive={settings.textScale === step.value}
            onClick={() => setTextScale(step.value)}
          />
        ))}
      </div>
    </FieldBlock>
  )
}
