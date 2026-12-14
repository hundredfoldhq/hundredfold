import type { ComponentProps } from "react"
import { CommentsSection } from "../../task-page/activity"
import { HistorySection, useHistory } from "../../task-page/history"

/** The Comments and Activity tabs side by side, for suites that read comments and audit lines together. */
export function CommentsAndHistory(props: ComponentProps<typeof CommentsSection>) {
  // The History filter: comments are on the other half, and field groups load open.
  const feed = { ...useHistory(props.detail), filter: "history" as const }
  return (
    <>
      <CommentsSection {...props} />
      <HistorySection feed={feed} byName={props.byName} isDark={props.isDark ?? true} />
    </>
  )
}
