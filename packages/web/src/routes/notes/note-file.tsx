// An agent note looks like the file it is (FR-039): where it is filed, then a frame with the file's name, when it changed
// and the way into the Markdown editor.
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Copy, Link2, MoreHorizontal, PenLine } from "@/components/ui/icon"
import { MarkdownView } from "@/components/markdown-view"
import { gatewayTransport } from "@/lib/gateway-transport"
import { raiseNotice } from "@/lib/notices"
import { copyText } from "@/platform"
import { noteHref } from "./note-address"
import { PageMenuItems, usePageMenuMark } from "./page-menu"
import { fileName, folderOfFile, formatChanged } from "./shelf-list"

/** The menu has closed by the time it is done, so what happened is said, as a board's Copy link says it. */
function copy(text: string, what: "link" | "path"): void {
  void copyText(text).then((result) => {
    raiseNotice(result.status === "performed"
      ? { key: "copy", level: "success", title: what === "link" ? "Link copied" : "File path copied" }
      : { key: "copy", level: "error", title: `Couldn't copy the ${what === "link" ? "link" : "file path"}` })
  })
}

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
  const mark = usePageMenuMark()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="More" className="shrink-0 text-[var(--text-tertiary)]" {...mark}>
          <MoreHorizontal size={18} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <PageMenuItems />
        <DropdownMenuItem className="min-h-11" onClick={() => copy(gatewayTransport().httpUrl(noteHref({ kind: "agent", path })), "link")}>
          <Link2 aria-hidden />Copy link
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" onClick={() => copy(path, "path")}>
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
        {/* The name keeps its own line where the rest does not fit beside it. */}
        <code className="min-w-0 grow break-all py-1 font-mono text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{fileName(path)}</code>
        <div className="ml-auto flex items-center gap-3">
          <span className="tabular-nums text-[length:var(--text-caption1)] text-[var(--text-secondary)]">Changed {formatChanged(updatedAt)}</span>
          <Button variant="ghost" size="sm" onClick={onEdit} className="shrink-0">
            <PenLine size={15} aria-hidden />
            Edit Markdown
          </Button>
        </div>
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
