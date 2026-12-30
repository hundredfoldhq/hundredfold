import { Link } from "react-router-dom"
import { buttonVariants } from "@/components/ui/button"
import { PageLayout } from "@/components/page-layout"
import { cn } from "@/lib/utils"

/** Nothing to draw yet, or the feature is off: where to go to change that. */
export function Empty({ enabled }: { enabled: boolean }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-[var(--radius-lg)] bg-surface-secondary p-4">
      <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        {enabled ? "No machine is set up for work grants yet. Choose how heavy work runs on one." : "Work grants are off. Nothing about how agents run commands is changed."}
      </p>
      <Link to="/settings/work" className={cn(buttonVariants({ variant: "secondary" }), "min-h-11")}>Open Work settings</Link>
    </div>
  )
}

/** /work while the feature is off. Said on the page rather than redirected: a page tab has no address of its own to
 *  leave, so a redirect from one would leave it blank. */
export default function WorkOffPage() {
  return (
    <PageLayout>
      <div className="p-[var(--space-4)]">
        <Empty enabled={false} />
      </div>
    </PageLayout>
  )
}
