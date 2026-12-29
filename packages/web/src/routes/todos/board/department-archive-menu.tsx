import { lazy, Suspense, useState } from "react"
import { MoreHorizontal } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SESSION_MENU_CONTENT_CLASS, SESSION_MENU_ITEM_CLASS } from "@/components/chat/session-row-menu"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import { BoardLinkMenuItems, type BoardLinks } from "./board-link-controls"
import type { ArchiveStage } from "./department-archive-dialog"

/* A department board's `⋯`: the board's link and its own tab, then, for whoever may, archiving the department or
 * taking it back. Archiving is
 * reversible and deletes nothing, but it stops anything new being filed there, so it
 * goes through a dialog. When the department still has members or open Todos the
 * gateway refuses the first ask and names them; the dialog shows that and the
 * operator confirms a second time. Un-archiving needs no second word. */

const ArchiveDialog = lazy(() => import("./department-archive-dialog").then((module) => ({ default: module.ArchiveDialog })))

export function DepartmentArchiveMenu({ slug, title, prefix, archived, links, archivable = true }: { slug: string; title: string; prefix: string | undefined; archived: boolean; links?: BoardLinks; archivable?: boolean }) {
  const [stage, setStage] = useState<ArchiveStage | "closed">("closed")
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" data-testid="department-board-menu" aria-label={archivable ? "Department actions" : "Board actions"} className="size-10 rounded-full">
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={SESSION_MENU_CONTENT_CLASS}>
          {links && <BoardLinkMenuItems links={links} more={archivable} />}
          {archivable && (
            <DropdownMenuItem
              className={SESSION_MENU_ITEM_CLASS}
              data-testid={archived ? "department-unarchive" : "department-archive"}
              onSelect={() => setStage(archived ? "unarchive" : "archive")}
            >
              {archived ? "Un-archive department…" : "Archive department…"}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {stage !== "closed" && (
        <LoadBoundary what="The archive dialog" onFailed={() => setStage("closed")}>
          <Suspense fallback={null}>
            <ArchiveDialog key={stage} slug={slug} title={title} prefix={prefix} stage={stage} onClose={() => setStage("closed")} />
          </Suspense>
        </LoadBoundary>
      )}
    </>
  )
}
