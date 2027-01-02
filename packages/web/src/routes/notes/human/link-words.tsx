// A link without words of its own, where a note is drawn from its text: the first drawing, and an earlier version. It is
// read as in the editor, from the reader's own list, as it stands now.
import type { DragEvent, MouseEvent } from "react"
import { dragAddress, LINK_CLASSES, wantsBeside, type LinkTarget } from "@/lib/note-link"
import { useNoteLinks } from "./use-note-links"

export function LinkWords({ href, target }: { href: string; target: LinkTarget }) {
  const links = useNoteLinks()
  const { words, label, muted, icon } = links.look(target.id)
  const press = (event: MouseEvent) => {
    event.preventDefault()
    links.open(target, wantsBeside(event))
  }
  return (
    <a href={href} aria-label={label} data-note-link={target.id} className={`${LINK_CLASSES.link} ${muted ? LINK_CLASSES.muted : ""}`} onClick={press} onDragStart={(event: DragEvent) => dragAddress(event.dataTransfer, href)}>
      <svg className={LINK_CLASSES.icon} viewBox="0 0 256 256" fill="currentColor" aria-hidden>
        {icon.layer && <path d={icon.layer} opacity="0.2" />}
        <path d={icon.line} />
      </svg>
      <span className={LINK_CLASSES.words}>{words}</span>
    </a>
  )
}
