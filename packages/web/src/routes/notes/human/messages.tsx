// What the page says about saving, the connection and what happened to the note (contracts/gateway.md, close codes).
// It has room of its own above the note, so it never covers the title.
import { useEffect, useState, type ReactNode } from "react"
import { Banner } from "@/components/ui/banner"
import { Button } from "@/components/ui/button"
import type { NoticeLevel } from "@/lib/notices"
import type { LinkEnd, LinkState } from "@/lib/notes-live/link"

const BACK_FOR_MS = 4000

/** True for a few seconds after a connection that was lost is back with nothing left to send. */
function useBack(link: LinkState): boolean {
  const [lost, setLost] = useState(false)
  const back = lost && link.status === "live" && !link.unsaved
  useEffect(() => {
    if (link.status === "offline" && link.synced) setLost(true)
  }, [link.status, link.synced])
  useEffect(() => {
    if (!back) return
    const timer = setTimeout(() => setLost(false), BACK_FOR_MS)
    return () => clearTimeout(timer)
  }, [back])
  return back
}

/** The one quiet line in the bar. */
export function savingLine(link: LinkState, waitingFiles: number): string {
  if (link.status === "ended" || !link.synced || link.edit === false) return ""
  const unsaved = link.unsaved || waitingFiles > 0
  if (link.status === "live") return unsaved ? "Saving…" : "Saved"
  return unsaved ? "Not saved yet" : ""
}

interface Said {
  level: NoticeLevel
  text: string
}

const RELOADED: Partial<Record<LinkEnd, Said>> = {
  refused: { level: "error", text: "The last change was not saved, so the note was loaded again." },
  large: { level: "error", text: "That change would make the note larger than a note may be, so it was not saved." },
  "read-only": { level: "warning", text: "You can now only read this note." },
  replaced: { level: "warning", text: "This note was replaced by another version, and has been loaded again." },
}

const ENDED: Partial<Record<LinkEnd, Said>> = {
  "new-app": { level: "warning", text: "The app has been updated. Reload to go on editing." },
  closed: { level: "warning", text: "This note can't be edited just now. You can still read what was last saved." },
  worn: { level: "warning", text: "This note can't take any more edits. Make a copy to carry on." },
}

function connection(link: LinkState, back: boolean): Said | undefined {
  if (link.status === "offline") {
    return { level: "warning", text: link.synced ? "You're offline. What you type is kept here, and sent when you're back." : "You're offline. This is the note as it was last saved." }
  }
  if (link.status === "waiting") return { level: "warning", text: "A lot has been asked of your notes in the last minute. Trying again shortly." }
  return back ? { level: "success", text: "You're back online, and everything is saved." } : undefined
}

export interface NoteMessagesProps {
  link: LinkState
  reloaded?: LinkEnd
  fileProblem?: string
  onDismissFile(): void
  /** What can be done about a note that has ended. */
  onCopy(): void
  copying: boolean
}

function actionFor({ link, onCopy, copying }: NoteMessagesProps): ReactNode {
  if (link.end === "new-app") return <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>Reload</Button>
  if (link.end === "worn") return <Button variant="secondary" size="sm" disabled={copying} onClick={onCopy}>Make a copy</Button>
  return undefined
}

export function NoteMessages(props: NoteMessagesProps) {
  const { link, reloaded, fileProblem } = props
  const back = useBack(link)
  const ended = link.end && ENDED[link.end]
  const said = ended ?? connection(link, back)
  const after = (reloaded && RELOADED[reloaded])
    ?? (link.edit === false && !ended ? { level: "info" as const, text: "You can read this note but not change it." } : undefined)
  return (
    <>
      {after && <Banner level={after.level}>{after.text}</Banner>}
      {said && <Banner level={said.level} action={actionFor(props)}>{said.text}</Banner>}
      {fileProblem && <Banner level="error" action={<Button variant="ghost" size="sm" onClick={props.onDismissFile}>Dismiss</Button>}>{fileProblem}</Banner>}
    </>
  )
}
