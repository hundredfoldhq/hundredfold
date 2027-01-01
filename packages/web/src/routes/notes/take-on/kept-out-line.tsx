// The line on a job's page and a hook's row, where somebody meets that its agents cannot use the operator's notes.
import { Link } from "react-router-dom"
import { InlineMessage } from "@/components/ui/inline-message"
import { takeOnHref } from "./address"
import { useKeptOut } from "./api"
import { KEPT, whoWrote } from "./words"

/** `hook`: `refId` is a hook's name, and otherwise a cron job's id. */
export function KeptOutLine({ refId, hook = false, className }: { refId: string; hook?: boolean; className?: string }) {
  const { data } = useKeptOut()
  const item = data?.find((one) => one.ref === refId && (one.kind !== "cron") === hook)
  if (!item) return null
  return (
    <InlineMessage level="warning" className={className} data-kept-out-line="">
      {KEPT} {whoWrote(item)}{" "}
      <Link to={takeOnHref(item)} className="focus-outline rounded-[var(--radius-sm)] font-[var(--weight-medium)] underline">Review</Link>
    </InlineMessage>
  )
}
