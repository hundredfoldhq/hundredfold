// On a phone a note's own menu is the one menu: it holds what the header's would over a note, and the header's is not
// drawn while it is there to be pressed (globals.css, [data-holds-page-menu]).
import { createContext, useContext } from "react"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { PanelRightOpen, Search } from "@/components/ui/icon"

/** The header's commands, where the page hands them to the tab in front: on a phone, and nowhere else. */
export const PageMenu = createContext<{ search(): void; openBeside(): void } | null>(null)

/** For the button that opens a note's menu, which then stands for the header's. */
export const usePageMenuMark = (): { "data-holds-page-menu"?: true } => (useContext(PageMenu) ? { "data-holds-page-menu": true } : {})

export function PageMenuItems() {
  const page = useContext(PageMenu)
  if (!page) return null
  return (
    <>
      <DropdownMenuItem className="min-h-11" onClick={() => page.search()}><Search aria-hidden />Search…</DropdownMenuItem>
      <DropdownMenuItem className="min-h-11" onClick={() => page.openBeside()}><PanelRightOpen aria-hidden />Open beside</DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}
