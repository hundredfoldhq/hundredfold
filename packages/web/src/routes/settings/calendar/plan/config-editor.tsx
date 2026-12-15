import { useRef } from "react"
import { Button } from "@/components/ui/button"
import { TriangleAlert } from "@/components/ui/icon"
import type { CalendarConfigWire, ConfigIssueWire } from "@/lib/calendar-config-api"
import { cn } from "@/lib/utils"
import { FieldBlock, Section } from "../../shared"
import { FileChanged } from "./file-changes"
import type { PlanEditor } from "./use-plan-config"

const LINE = "font-mono text-[length:var(--text-footnote)] leading-5"

/** Where a line starts and ends in the text. */
function lineSpan(text: string, line: number): [number, number] {
  const lines = text.split("\n")
  const start = lines.slice(0, line - 1).reduce((sum, entry) => sum + entry.length + 1, 0)
  return [start, start + (lines[line - 1]?.length ?? 0)]
}

/** One problem beside the line it is on, which takes you there. */
function Problem({ issue, text, onGo }: { issue: ConfigIssueWire; text: string; onGo: (line: number) => void }) {
  const { line, message } = issue
  return (
    <li className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-[var(--space-3)]">
      {line !== null && (
        <button
          type="button"
          onClick={() => onGo(line)}
          className="focus-outline flex min-h-[40px] min-w-0 max-w-full items-center gap-2 rounded-[var(--radius-sm)] text-left underline underline-offset-2 outline-none sm:min-h-0 sm:max-w-[45%] sm:shrink-0"
        >
          <span className="shrink-0 font-[var(--weight-semibold)]">Line {line}</span>
          <code className="min-w-0 truncate font-mono">{text.split("\n")[line - 1]?.trim()}</code>
        </button>
      )}
      <span className="min-w-0 break-words">{message}</span>
    </li>
  )
}

function Problems({ issues, text, saved, onGo }: { issues: ConfigIssueWire[]; text: string; saved: boolean; onGo: (line: number) => void }) {
  if (issues.length === 0) return null
  return (
    <div role="alert" className="flex gap-[var(--space-2)] rounded-[var(--radius-md)] bg-danger-soft p-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-[var(--space-2)]">
        <p>
          {saved
            ? "Scheduler runs are on hold until this is fixed. Your calendar still works, on the last good settings."
            : "Not saved: these would put scheduler runs on hold. The file is as it was."}
        </p>
        <ul className="flex flex-col gap-[var(--space-1)]">
          {issues.map((issue) => <Problem key={`${issue.line}:${issue.message}`} issue={issue} text={text} onGo={onGo} />)}
        </ul>
      </div>
    </div>
  )
}

/** The line numbers, the ones with a problem marked by more than their colour. */
function Gutter({ count, marked, innerRef }: { count: number; marked: ReadonlySet<number>; innerRef: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={innerRef} aria-hidden className={cn(LINE, "shrink-0 select-none overflow-hidden py-2 pl-2 text-right text-[var(--text-tertiary)]")}>
      {Array.from({ length: count }, (_, index) => {
        const bad = marked.has(index + 1)
        return (
          <div key={index} data-problem-line={bad || undefined} className={cn("px-1", bad && "rounded-[4px] bg-danger-soft font-[var(--weight-bold)] text-[var(--danger-soft-foreground)]")}>
            {bad ? `! ${index + 1}` : index + 1}
          </div>
        )
      })}
      {/* Room for the text's own horizontal scrollbar, so the last lines stay level. */}
      <div className="h-8" />
    </div>
  )
}

function Outdated({ data, editor }: { data: CalendarConfigWire; editor: PlanEditor }) {
  if (!editor.outdated || !editor.draft) return null
  return (
    <FileChanged
      before={editor.draft.base.text}
      after={data.text}
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={editor.discard}>Use the newer file</Button>
          <Button size="sm" variant="destructive-soft" disabled={editor.saving} onClick={() => editor.save(data.version)}>Replace it with mine</Button>
        </>
      }
    >
      The file was changed somewhere else while you were editing. Your text is still below and nothing has been saved. This is what changed in the file:
    </FileChanged>
  )
}

function SaveBar({ editor }: { editor: PlanEditor }) {
  const { draft, dirty, saving, outdated, discard, save } = editor
  return (
    <div className="flex flex-wrap items-center justify-end gap-[var(--space-2)]">
      {dirty && <span className="mr-auto text-[length:var(--text-caption1)] text-[var(--text-secondary)]">Not saved yet</span>}
      <Button variant="secondary" disabled={!dirty || saving} onClick={discard}>Discard</Button>
      <Button disabled={!dirty || saving || outdated} onClick={() => save(draft!.base.version)}>Save file</Button>
    </div>
  )
}

/** The config file itself: every setting the form has, and the rules, which only the file holds. */
export function ConfigEditor({ data, path, editor, textRef }: {
  data: CalendarConfigWire
  /** Where the file is in the instance home, for someone who can reach it there. */
  path?: string
  editor: PlanEditor
  textRef: React.RefObject<HTMLTextAreaElement | null>
}) {
  const gutter = useRef<HTMLDivElement>(null)
  const text = editor.dirty ? editor.draft!.text : data.text
  const issues = editor.dirty ? editor.refused : data.issues
  const marked = new Set(issues.flatMap((issue) => (issue.line === null ? [] : [issue.line])))
  const go = (line: number) => {
    const field = textRef.current
    if (!field) return
    field.focus()
    field.setSelectionRange(...lineSpan(text, line))
    field.scrollTop = Math.max(0, (line - 4) * 20)
  }
  return (
    <Section title="Config file">
      <FieldBlock>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          The settings above are lines in this file. Below the second <code className="whitespace-nowrap font-mono">---</code> are your rules, in your own words: the
          scheduler reads them at the start of every run.
        </p>
        {path && <p className="break-all font-mono text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{path}</p>}
        <Outdated data={data} editor={editor} />
        <Problems issues={issues} text={text} saved={!editor.dirty} onGo={go} />
        <div className="flex h-[26rem] overflow-hidden rounded-[var(--radius-md)] bg-surface focus-within:ring-2 focus-within:ring-[var(--accent)]">
          <Gutter count={text.split("\n").length} marked={marked} innerRef={gutter} />
          <textarea
            ref={textRef}
            aria-label="Config file"
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={text}
            onChange={(event) => editor.edit(event.target.value)}
            onScroll={(event) => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop }}
            className={cn(LINE, "min-w-0 flex-1 resize-none overflow-auto border-0 bg-transparent px-2 py-2 text-[var(--text-primary)] outline-none")}
          />
        </div>
        <SaveBar editor={editor} />
      </FieldBlock>
    </Section>
  )
}
