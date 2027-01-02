// The agents' note a note was made from, in its More menu, for a reader the gateway named it to.
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { agentNoteName, noteHref } from "../note-address"
import { NOTE_ICONS } from "../note-icon"

export function MadeFromItem({ path }: { path: string }) {
  return (
    <DropdownMenuItem asChild className="min-h-11 max-w-[min(86vw,340px)] whitespace-normal break-words">
      <a href={noteHref({ kind: "agent", path })}>
        <NOTE_ICONS.markdown aria-hidden />Made from {agentNoteName(path)}
      </a>
    </DropdownMenuItem>
  )
}
