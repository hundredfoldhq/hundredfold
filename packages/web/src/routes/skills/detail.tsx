import { Button } from "@/components/ui/button"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronLeft, PencilLine } from "@/components/ui/icon"
import { api, ApiError } from "@/lib/api"
import { askConfirm } from "@/lib/ask"
import { extraFrontmatter, parseSkillMd } from "@/lib/skills"
import { MarkdownView } from "@/components/markdown-view"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { useTheme } from "@/routes/providers"
import { CopySkillDialog, RemoveSkillDialog } from "./skill-dialogs"

/* A skill opens as a document, not a modal: large-title header (name +
 * frontmatter description), the rendered SKILL.md as the body, and an Edit
 * mode that swaps the body for the raw file in a calm monospace editor.
 * Saving PUTs the whole file back; gateways that predate the write endpoint
 * get a friendly explanation instead of a raw 404. */

/** The gateway rejects the write when the endpoint doesn't exist yet. */
function saveErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/API error: (404|405)/.test(msg)) {
    return "This gateway version can't save skills yet — update the gateway to edit skills from here."
  }
  return msg || "Couldn't save the skill"
}

/** By status: the message is the gateway's own wording. */
function isMissing(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function DetailSkeleton() {
  return (
    <div aria-hidden data-testid="skill-detail-skeleton">
      <div className="h-8 w-[46%] rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]" />
      <div className="mt-3 h-4 w-[70%] rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]" style={{ animationDelay: "150ms" }} />
      <div className="mt-10 space-y-3">
        {["92%", "84%", "88%", "60%"].map((w, i) => (
          <div
            key={i}
            className="h-3 rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
            style={{ width: w, animationDelay: `${200 + i * 150}ms` }}
          />
        ))}
      </div>
    </div>
  )
}

export default function SkillDetailPage() {
  const params = useParams<{ name: string }>()
  const name = params.name ? decodeURIComponent(params.name) : ""
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { theme } = useTheme()

  const isDark = useMemo(() => {
    if (typeof document !== "undefined") {
      const attr = document.documentElement.getAttribute("data-theme")
      if (attr) return attr !== "light"
    }
    return theme !== "light"
  }, [theme])

  const skillQuery = useQuery({
    queryKey: ["skill", name],
    queryFn: () => api.getSkill(name),
    enabled: !!name,
    retry: (failureCount, error) => !isMissing(error) && failureCount < 2,
  })

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [saveError, setSaveError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<"copy" | "remove" | null>(null)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)

  const content = skillQuery.data?.content ?? ""
  const shipped = skillQuery.data?.shipped === true
  const parsed = useMemo(() => parseSkillMd(content), [content])
  const description = parsed.frontmatter.description ?? ""
  const meta = useMemo(() => extraFrontmatter(parsed.frontmatter), [parsed.frontmatter])
  const dirty = editing && draft !== content

  const save = useMutation({
    mutationFn: (next: string) => api.updateSkill(name, next),
    onSuccess: (_data, next) => {
      // Reflect the save immediately; the invalidations re-sync with disk.
      qc.setQueryData(["skill", name], { name, content: next })
      void qc.invalidateQueries({ queryKey: ["skill", name] })
      void qc.invalidateQueries({ queryKey: ["skills"] })
      setEditing(false)
      setSaveError(null)
    },
    onError: (e) => setSaveError(saveErrorMessage(e)),
  })

  const beginEdit = useCallback(() => {
    setDraft(content)
    setSaveError(null)
    setEditing(true)
  }, [content])

  const cancelEdit = useCallback(async () => {
    if (draft !== content && !(await askConfirm({ title: "Discard your changes?", action: "Discard", destructive: true }))) return
    setEditing(false)
    setSaveError(null)
  }, [draft, content])

  const commit = useCallback(() => {
    if (!dirty || save.isPending) return
    save.mutate(draft)
  }, [dirty, save, draft])

  // The editor grows with its content (no inner scrollbar fighting the page).
  useLayoutEffect(() => {
    if (!editing) return
    const el = editorRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.max(el.scrollHeight + 2, 320)}px`
  }, [editing, draft])

  // Focus the editor when entering edit mode.
  useEffect(() => {
    if (editing) editorRef.current?.focus()
  }, [editing])

  const onEditorKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        commit()
      } else if (e.key === "Escape") {
        e.preventDefault()
        void cancelEdit()
      }
    },
    [commit, cancelEdit],
  )

  const notFound = skillQuery.isError && isMissing(skillQuery.error)

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="840px"
        header={
          <LargeTitleHeader
            bodyGap={false}
            leading={
              <Link
                to="/skills"
                className="mb-4 inline-flex min-h-[44px] items-center gap-1 md:min-h-0 text-[length:var(--text-footnote)] font-medium text-[var(--text-tertiary)] transition-colors hover:text-[var(--text-secondary)]"
              >
                <ChevronLeft size={13} aria-hidden />
                Skills
              </Link>
            }
            title={name}
            subtitle={
              skillQuery.isSuccess ? (
                <>
                  {description && (
                    <p className="max-w-[620px] text-[length:var(--text-subheadline)] leading-[var(--leading-normal)] text-[var(--text-secondary)]">
                      {description}
                    </p>
                  )}
                  <div className="mt-2 font-mono text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
                    skills/{name}/SKILL.md
                  </div>
                  {meta.length > 0 && !editing && (
                    <div className="mt-2 space-y-1">
                      {meta.map(([k, v]) => (
                        <div key={k} className="font-mono text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
                          {k}: {v}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : undefined
            }
            trailing={
              skillQuery.isSuccess ? (
                editing ? (
                  <div className="flex flex-none items-center gap-2">
                    <Button variant="ghost" data-testid="skill-cancel" onClick={() => void cancelEdit()}>
                      Cancel
                    </Button>
                    <Button data-testid="skill-save" disabled={!dirty || save.isPending} onClick={commit}>
                      {save.isPending ? "Saving…" : "Save"}
                    </Button>
                  </div>
                ) : shipped ? (
                  <Button variant="secondary" data-testid="skill-copy" onClick={() => setDialog("copy")}>
                    Make a copy
                  </Button>
                ) : (
                  <div className="flex flex-none items-center gap-2">
                    <Button variant="ghost" data-testid="skill-remove" onClick={() => setDialog("remove")}>
                      Remove
                    </Button>
                    <Button variant="secondary" data-testid="skill-edit" onClick={beginEdit}>
                      <PencilLine className="size-[15px]" aria-hidden />
                      Edit
                    </Button>
                  </div>
                )
              ) : null
            }
          />
        }
      >
        <div>
          {skillQuery.isLoading ? (
            <DetailSkeleton />
          ) : notFound ? (
            <div className="px-2 py-12 text-center" data-testid="skill-not-found">
              <h2 className="text-[length:var(--text-title3)] font-bold tracking-[var(--tracking-tight)] text-[var(--text-primary)]">
                Skill not found
              </h2>
              <p className="mt-2 text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">
                “{name}” isn't installed on this gateway.
              </p>
              <Button variant="link" className="mt-4" onClick={() => navigate("/skills")}>
                Back to Skills
              </Button>
            </div>
          ) : skillQuery.isError ? (
            <div className="rounded-[var(--radius-lg)] bg-danger-soft p-4 text-[length:var(--text-subheadline)] text-[var(--danger-soft-foreground)]">
              {skillQuery.error instanceof Error ? skillQuery.error.message : "Failed to load the skill"}
            </div>
          ) : (
            <>
              {shipped && (
                <p data-testid="skill-shipped" className="mt-4 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
                  This skill ships with Hundredfold and is replaced at every start, so it can't be edited or removed.
                </p>
              )}
              {dialog === "copy" && <CopySkillDialog name={name} onClose={() => setDialog(null)} />}
              {dialog === "remove" && <RemoveSkillDialog name={name} onClose={() => setDialog(null)} />}

              {saveError && (
                <div
                  data-testid="skill-save-error"
                  className="mt-4 rounded-[var(--radius-md)] bg-danger-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]"
                >
                  {saveError}
                </div>
              )}

              {editing ? (
                <>
                  <div className="mt-6 rounded-[var(--radius-xl)] bg-surface-secondary focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--focus)]">
                    <textarea
                      ref={editorRef}
                      data-testid="skill-editor"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={onEditorKeyDown}
                      spellCheck={false}
                      className="block min-h-[320px] w-full resize-none rounded-[var(--radius-xl)] border-none bg-transparent px-6 py-5 font-mono text-[length:var(--text-footnote)] leading-[1.65] text-[var(--text-primary)] outline-none"
                    />
                  </div>
                  <div className="mt-2 flex justify-end text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
                    Editing the raw SKILL.md — frontmatter included
                  </div>
                </>
              ) : (
                <article className="mt-6" data-testid="skill-body">
                  <MarkdownView content={parsed.body || content} isDark={isDark} underPageTitle />
                </article>
              )}
            </>
          )}
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
