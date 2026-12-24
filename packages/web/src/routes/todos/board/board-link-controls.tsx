import { ExternalLink, Link as LinkIcon } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { SESSION_MENU_ITEM_CLASS } from "@/components/chat/session-row-menu"
import { useBoardTabHost } from "@/components/chat/file-open-context"
import { gatewayTransport } from "@/lib/gateway-transport"
import type { TodoFilters } from "@/lib/todo-filters"
import { copyText } from "@/platform"
import { isBoardTabId } from "@/routes/chat/layout/core-tab-ids"
import type { BoardId } from "./board-route"
import { shownFilters } from "./board-scope"
import { useBoardTabId } from "./board-tab"
import { boardLink, boardTabId, tabOwnSearch } from "./board-tab-key"
import { useIsBoardMobile } from "./phone-board"

/* "Copy link" and "Open in its own tab" on a board (specs/018-todo-projects, FR-029). Both take only what the board
 * applies (board-tab-key.ts). A department's board has them in its menu; every other board as buttons. */

export interface BoardLinks {
  copy: () => void
  /** Null where there is no tab to open: outside the chat layout, and in a tab of its own already. */
  openTab: (() => void) | null
}

export function useBoardLinks(board: BoardId, filters: TodoFilters, announce: (message: string) => void): BoardLinks {
  const host = useBoardTabHost()
  const within = useBoardTabId()
  const copy = () => {
    void copyText(gatewayTransport().httpUrl(boardLink(board, filters))).then((result) => {
      announce(result.status === "performed" ? "Link copied" : "Couldn't copy the link")
    })
  }
  const openTab = !host || (within !== null && isBoardTabId(within)) ? null : () => {
    const shown = shownFilters(board, filters)
    const tabId = boardTabId(board, shown)
    if (tabId) host.open(tabId, board.kind === "attention" ? "" : tabOwnSearch(shown))
  }
  return { copy, openTab }
}

export function BoardLinkButtons({ links }: { links: BoardLinks }) {
  const phone = useIsBoardMobile()
  const { openTab } = links
  return (
    <>
      <Button
        variant="secondary"
        size={phone ? "icon" : "default"}
        data-testid="board-copy-link"
        aria-label={phone ? "Copy link" : undefined}
        title="Copy a link to this board"
        onClick={links.copy}
        className={phone ? "size-10 rounded-full" : "h-10 rounded-full px-4"}
      >
        <LinkIcon className="size-4" aria-hidden />
        {!phone && "Copy link"}
      </Button>
      {openTab && (
        <Button
          variant="secondary"
          size="icon"
          data-testid="board-open-tab"
          aria-label="Open in its own tab"
          title="Open in its own tab"
          // The pane this board is in must not take the focus back from the tab that opens.
          onClick={(event) => { event.stopPropagation(); openTab() }}
          className="size-10 rounded-full"
        >
          <ExternalLink className="size-4" aria-hidden />
        </Button>
      )}
    </>
  )
}

/** The same two, at the head of a department board's menu; `more` draws a line under them for what follows. */
export function BoardLinkMenuItems({ links, more }: { links: BoardLinks; more: boolean }) {
  const { openTab } = links
  return (
    <>
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="board-copy-link" onSelect={links.copy}>
        <LinkIcon className="size-4" aria-hidden />
        Copy link
      </DropdownMenuItem>
      {openTab && (
        <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="board-open-tab" onSelect={openTab}>
          <ExternalLink className="size-4" aria-hidden />
          Open in its own tab
        </DropdownMenuItem>
      )}
      {more && <DropdownMenuSeparator />}
    </>
  )
}
