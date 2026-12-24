import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { externalLinkTarget } from "@/lib/app-shell"
import { authFetch } from "@/lib/auth"

const PATH = "/api/notices/plugins-removed"

interface PluginsRemoved {
  pending: boolean
  docsUrl: string
}

async function call(method: "GET" | "DELETE"): Promise<PluginsRemoved> {
  const response = await authFetch(PATH, { method })
  if (!response.ok) throw new Error(`the gateway answered ${response.status}`)
  return (await response.json()) as PluginsRemoved
}

/**
 * Said once to an instance that had plugins: they no longer load, and where apps are written down. The gateway keeps
 * the dismissal, so it holds across restarts and browsers. Nothing is drawn until the gateway says there is one.
 */
export function PluginsRemovedNotice() {
  const [data, setData] = useState<PluginsRemoved | null>(null)
  const [dismissing, setDismissing] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    // A gateway that cannot say has nothing to show.
    call("GET").then((answer) => { if (live) setData(answer) }, () => {})
    return () => { live = false }
  }, [])
  const dismiss = () => {
    setDismissing(true)
    setFailed(false)
    call("DELETE").then(setData, () => setFailed(true)).finally(() => setDismissing(false))
  }
  if (!data?.pending) return null
  return (
    // Above the fade a phone's header lays over the top of the pane, below the header itself.
    <div
      role="status"
      data-plugins-removed-notice
      className="relative z-[6] flex shrink-0 flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-2)] bg-warning-soft px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-primary)]"
    >
      <p className="min-w-0 flex-[1_1_240px]">
        Plugins no longer load: custom apps replace them.{" "}
        <a href={data.docsUrl} target={externalLinkTarget()} rel="noreferrer" className="underline">
          Read the apps docs
        </a>
        {failed && " Could not dismiss this; try again."}
      </p>
      <Button variant="secondary" size="sm" className="min-h-11 md:min-h-8" disabled={dismissing} onClick={dismiss}>
        Dismiss
      </Button>
    </div>
  )
}
