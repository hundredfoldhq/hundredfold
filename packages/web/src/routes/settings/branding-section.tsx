import { useCallback, useEffect, useState } from "react"
import { useOnboarding } from "@/hooks/use-onboarding"
import type { PortalConfig, PortalPatch } from "@/lib/api-config"
import { PRODUCT_NAME } from "@/lib/brand"
import { resolveTodoIdPrefix } from "@/lib/todo-id"
import { cn } from "@/lib/utils"
import { useSettings } from "@/routes/settings-provider"
import { Input } from "@/components/ui/input"
import { OperatorEmojiRow, PortalEmojiRow } from "./emoji-rows"
import { FIELD_CLASS, FieldBlock, Section, SettingsSelect } from "./shared"

const LANGUAGES = [
  "English", "Spanish", "French", "German", "Portuguese", "Italian", "Dutch",
  "Russian", "Chinese", "Japanese", "Korean", "Arabic", "Hindi", "Bulgarian",
]

const LABEL_CLASS = "block text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]"

interface Draft {
  value: string
  changed: boolean
  set: (value: string) => void
  /** Call when a save starts, and the result when it settles: the field then shows the
   *  stored value again, unless it has been typed in since. */
  sent: () => () => void
}

/** A field over a stored value. It shows the stored one until it is typed in, so a blur alone has nothing to save.
 *  While a save is on its way `stored` is about to be replaced, so a draft equal to it is still a change. */
function useDraft(stored: string, saving = false): Draft {
  const [draft, setDraft] = useState<string | null>(null)
  return {
    value: draft ?? stored,
    changed: draft !== null && (saving || draft !== stored),
    set: setDraft,
    sent: () => () => setDraft((current) => (current === draft ? null : current)),
  }
}

type SavePatch = (patch: PortalPatch) => Promise<void>

interface StoredFieldProps {
  portal: PortalConfig
  /** A Branding save has not settled, so `portal` may be about to change. */
  saving: boolean
  save: SavePatch
}

function saveDrafts(save: SavePatch, patch: PortalPatch, drafts: Draft[]) {
  const settled = drafts.map((draft) => draft.sent())
  const settle = () => { for (const settleDraft of settled) settleDraft() }
  // A refusal settles the same way: the page has said why, and the field goes back to what is stored.
  save(patch).then(settle, settle)
}

/** Keeps the names the rest of the app reads from browser storage at what the file holds. */
function useAdoptedPortal(portal: PortalConfig) {
  const { setCompanyName, setPortalName, setOperatorName, setOperatorEmoji, setLanguage } = useSettings()
  const adopt = useCallback((stored: PortalConfig) => {
    setCompanyName(stored.companyName ?? null)
    setPortalName(stored.portalName ?? null)
    setOperatorName(stored.operatorName ?? null)
    setOperatorEmoji(stored.operatorEmoji ?? null)
    setLanguage(stored.language || "English")
  }, [setCompanyName, setPortalName, setOperatorName, setOperatorEmoji, setLanguage])
  useEffect(() => adopt(portal), [adopt, portal])
  return adopt
}

/** What the Todo ids will look like, or why they cannot. */
function prefixHint(preview: string | null, { frozen, name, override }: { frozen: boolean; name: string; override: string }): string {
  if (!preview) {
    return override
      ? "The override must be exactly three uppercase Latin letters."
      : "Enter a company name with at least three Latin letters."
  }
  return frozen
    ? `Todo IDs use ${preview}-1, ${preview}-2, ... This prefix was frozen by the first Todo and cannot be changed.`
    : `"${name}" produces ${preview}-1, ${preview}-2, ... It cannot be changed after the first Todo.`
}

/** The company name and the Todo prefix, which are valid only together: either blur saves whichever of them changed. */
function useCompanyDrafts({ portal, saving, save }: StoredFieldProps) {
  const { data: onboarding } = useOnboarding()
  const name = useDraft(portal.companyName ?? "", saving)
  const prefix = useDraft(portal.companyPrefix ?? "", saving)
  const frozen = onboarding?.todoPrefixFrozen === true
  const frozenPrefix = onboarding?.todoPrefix ?? null
  const preview = frozen ? frozenPrefix : resolveTodoIdPrefix(name.value, prefix.value || undefined)

  function saveChanged() {
    const prefixChanged = prefix.changed && !frozen
    if (!preview || !(name.changed || prefixChanged)) return
    saveDrafts(save, {
      ...(name.changed && { companyName: name.value }),
      ...(prefixChanged && { companyPrefix: prefix.value || null }),
    }, [name, prefix])
  }
  return { name, prefix, prefixShown: frozen ? frozenPrefix ?? "" : prefix.value, frozen, preview, saveChanged }
}

function CompanyFields(props: StoredFieldProps) {
  const { name, prefix, prefixShown, frozen, preview, saveChanged } = useCompanyDrafts(props)
  return (
    <FieldBlock>
      <label className={LABEL_CLASS}>Company Name</label>
      <Input
        type="text"
        className={FIELD_CLASS}
        placeholder="Acme Labs"
        value={name.value}
        onChange={(e) => name.set(e.target.value)}
        onBlur={saveChanged}
      />
      <label className={cn("mt-[var(--space-2)]", LABEL_CLASS)}>Todo Prefix Override</label>
      <Input
        type="text"
        maxLength={3}
        className={cn(FIELD_CLASS, "uppercase")}
        placeholder="Optional, e.g. MRD"
        value={prefixShown}
        disabled={frozen}
        onChange={(e) => prefix.set(e.target.value.toUpperCase())}
        onBlur={saveChanged}
      />
      <p className={`text-[length:var(--text-caption1)] ${preview ? "text-[var(--text-tertiary)]" : "text-[var(--danger-soft-foreground)]"}`}>
        {prefixHint(preview, { frozen, name: name.value, override: prefix.value })}
      </p>
    </FieldBlock>
  )
}

/** One name in the portal block. Cleared, it leaves the file. */
function NameField({ label, placeholder, field, portal, saving, save }: StoredFieldProps & {
  label: string
  placeholder: string
  field: "portalName" | "operatorName"
}) {
  const draft = useDraft(portal[field] ?? "", saving)
  return (
    <FieldBlock>
      <label className={LABEL_CLASS}>{label}</label>
      <Input
        type="text"
        className={FIELD_CLASS}
        placeholder={placeholder}
        value={draft.value}
        onChange={(e) => draft.set(e.target.value)}
        onBlur={() => { if (draft.changed) saveDrafts(save, { [field]: draft.value }, [draft]) }}
      />
    </FieldBlock>
  )
}

/** Kept by this browser, not by config.yaml. */
function SubtitleField() {
  const { settings, setPortalSubtitle } = useSettings()
  const draft = useDraft(settings.portalSubtitle ?? "")
  return (
    <FieldBlock>
      <label className={LABEL_CLASS}>Portal Subtitle</label>
      <Input
        type="text"
        className={FIELD_CLASS}
        placeholder="Command Centre"
        value={draft.value}
        onChange={(e) => draft.set(e.target.value)}
        onBlur={() => setPortalSubtitle(draft.value || null)}
      />
    </FieldBlock>
  )
}

function LanguageField({ portal, saving, save }: StoredFieldProps) {
  const stored = portal.language || "English"
  const draft = useDraft(stored, saving)
  // One set by hand need not be on the list, and a select showing none of its options shows the first.
  const names = LANGUAGES.includes(stored) ? LANGUAGES : [stored, ...LANGUAGES]
  return (
    <FieldBlock>
      <label className={LABEL_CLASS}>Language</label>
      <SettingsSelect
        ariaLabel="Language"
        value={draft.value}
        onChange={draft.set}
        onBlur={() => { if (draft.changed) saveDrafts(save, { language: draft.value }, [draft]) }}
        options={names.map((name) => ({ value: name, label: name }))}
      />
    </FieldBlock>
  )
}

/** The names config.yaml holds, and the marks this browser keeps for itself. `portal` is the file's block as last read or saved. */
export function BrandingSection({ portal, saving, save }: {
  portal: PortalConfig
  saving: boolean
  save: (patch: PortalPatch) => Promise<PortalConfig>
}) {
  const adopt = useAdoptedPortal(portal)
  /** Rejects when it was not written; the page has said why by then. */
  const saveAndAdopt: SavePatch = async (patch) => {
    // Not left to the effect: a click on another section saves the field and unmounts it at once.
    adopt(await save(patch))
  }

  const stored: StoredFieldProps = { portal, saving, save: saveAndAdopt }

  return (
    <Section title="Branding">
      <div>
        <CompanyFields {...stored} />
        <NameField label="Portal Name" placeholder={PRODUCT_NAME} field="portalName" {...stored} />
        <SubtitleField />
        <NameField label="Operator Name" placeholder="Your Name" field="operatorName" {...stored} />
        <OperatorEmojiRow stored={portal.operatorEmoji} save={saveAndAdopt} />
        <PortalEmojiRow />
        <LanguageField {...stored} />
      </div>
    </Section>
  )
}
