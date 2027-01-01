import { buttonVariants } from "@/components/ui/button"
import { PageLayout } from "@/components/page-layout"
import { cn } from "@/lib/utils"

const SETUP_URL = "https://github.com/hundredfoldhq/hundredfold/blob/main/docs/memory.md#before-you-turn-it-on"

/** /memory while memory is off. Said on the page rather than redirected: a page tab has no address of its own to leave,
 *  so a redirect from one would leave it blank. */
export default function MemoryOffPage() {
  return (
    <PageLayout>
      <div className="p-[var(--space-4)]">
        <div className="flex flex-col items-start gap-3 rounded-[var(--radius-lg)] bg-surface-secondary p-4">
          <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            Memory is off. It is turned on in the gateway&apos;s config file.
          </p>
          <a href={SETUP_URL} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "secondary" }), "min-h-11")}>See how to set it up</a>
        </div>
      </div>
    </PageLayout>
  )
}
