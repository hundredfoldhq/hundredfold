import { createElement } from "react"
import { appIconComponent } from "@/apps/app-icon"
import { useAppRow } from "@/apps/directory"
import type { AppSearchResultWire } from "@/lib/search-api"

/* An app's search result: the app's icon on its row, and its own two lines in the preview. Both are text the app
 * wrote, drawn as text. */

export function AppResultIcon({ appId }: { appId: string }) {
  const row = useAppRow(appId)
  return createElement(appIconComponent(row ?? { id: appId, enabled: true, icon: { svg: false } }), { size: 13, "aria-hidden": true })
}

export function AppResultPreview({ name, hit }: { name: string; hit: AppSearchResultWire }) {
  return (
    <div className="px-6 py-5" data-testid="search-preview">
      <div className="text-[length:var(--text-caption1)] font-semibold text-[var(--text-tertiary)]">{name}</div>
      <h2 className="mt-2.5 break-words text-[19px] font-medium leading-[1.28] tracking-[-0.014em] text-[var(--text-primary)]">{hit.title}</h2>
      {hit.subtitle && <p className="mt-2.5 break-words text-[12.5px] text-[var(--text-tertiary)]">{hit.subtitle}</p>}
    </div>
  )
}
