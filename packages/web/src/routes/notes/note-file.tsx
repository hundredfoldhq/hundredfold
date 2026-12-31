// An agent note looks like the file it is (FR-039): where it is filed, then a frame with the file's name, when it changed
// and the way into the Markdown editor.
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Copy, Link2, MoreHorizontal, PenLine } from "@/components/ui/icon"
import { MarkdownView } from "@/components/markdown-view"
import { copyText } from "@/platform"
import { noteHref } from "./note-address"
import { fileName, folderOfFile, formatChanged } from "./shelf-list"

/** The shelf and folders the note is in. Its name is on the frame. */
export function NoteWhere({ path }: { path: string }) {
  const parts = ["Agents’ notes", ...folderOfFile(path).split("/").filter(Boolean)]
  return (
    <nav aria-label="Where this note is" className="min-w-0 truncate px-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      {parts.join(" / ")}
    </nav>
  )
}

export function NoteMore({ path }: { path: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="More" className="shrink-0 text-[var(--text-tertiary)]">
          <MoreHorizontal size={18} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="min-h-11" onClick={() => { void copyText(`${window.location.origin}${noteHref({ kind: "agent", path })}`) }}>
          <Link2 aria-hidden />Copy link
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" onClick={() => { void copyText(path) }}>
          <Copy aria-hidden />Copy file path
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function NoteFile({ path, updatedAt, title, body, isDark, onEdit }: {
  path: string
  updatedAt: string
  title: string
  body: string
  isDark: boolean
  onEdit: () => void
}) {
  return (
    <article data-note-file={path} aria-label={fileName(path)} className="mx-auto w-full max-w-[860px] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--separator)]">
      <div className="flex flex-wrap items-center gap-x-3 border-b border-[var(--separator)] bg-surface-secondary py-1 pl-4 pr-2">
        <code className="min-w-0 flex-1 break-all py-1 font-mono text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{fileName(path)}</code>
        <span className="tabular-nums text-[length:var(--text-caption1)] text-[var(--text-secondary)]">Changed {formatChanged(updatedAt)}</span>
        <Button variant="ghost" size="sm" onClick={onEdit} className="shrink-0">
          <PenLine size={15} aria-hidden />
          Edit Markdown
        </Button>
      </div>
      <div className="break-words px-4 py-5 @xl/note:px-7">
        <h1 className="text-balance text-[length:var(--text-title2)] font-[var(--weight-bold)] leading-[var(--leading-tight)] text-[var(--text-primary)]">{title || "Note"}</h1>
        <div className="mt-3">
          {body.trim()
            ? <MarkdownView content={body} isDark={isDark} underPageTitle />
            : <p className="text-[length:var(--text-body)] text-[var(--text-tertiary)]">This file is empty.</p>}
        </div>
      </div>
    </article>
  )
}
