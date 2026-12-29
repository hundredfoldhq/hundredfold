import { useState, useSyncExternalStore } from "react"
import { X } from "@/components/ui/icon"
import { buttonVariants } from "@/components/ui/button"
import { linkablePage, openInAppHref } from "@/lib/app-link"
import { isStandaloneDisplay } from "@/lib/app-shell"
import { PRODUCT_NAME } from "@/lib/brand"
import { cn } from "@/lib/utils"
import { nativeBridge } from "@/platform/native-bridge"
import "./open-in-app-bar.css"

export const OPEN_IN_APP_DISMISSED_KEY = "hundredfold-open-in-app-dismissed"

/** The part of the router this reads: it sits outside the router, over sign-in and pairing as much as over a page. */
export interface AddressSource {
  subscribe(listener: () => void): () => void
  state: { location: { pathname: string; search: string; hash: string } }
}

/** An iPhone, iPad or Android browser. iPadOS says it is a Mac, and is the one with a touch screen. */
function isPhoneOrTablet(): boolean {
  const { userAgent, maxTouchPoints } = navigator
  return /iPhone|iPad|iPod|Android/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

/** Not in the app, not in an installed web app, and not on a computer. */
function couldOpenInApp(): boolean {
  const homeScreen = (navigator as Navigator & { standalone?: boolean }).standalone === true
  return !nativeBridge() && !homeScreen && !isStandaloneDisplay() && isPhoneOrTablet()
}

function wasDismissed(): boolean {
  try {
    return localStorage.getItem(OPEN_IN_APP_DISMISSED_KEY) !== null
  } catch {
    return false
  }
}

/**
 * Offers to open the page in the phone app (specs/023-app-links/design.md). It only ever offers: opening by itself is
 * an error on an iPhone without the app. It floats, so the page under it never moves when it comes or goes.
 */
export function OpenInAppBar({ router }: { router: AddressSource }) {
  const location = useSyncExternalStore(router.subscribe, () => router.state.location)
  const [offered] = useState(() => couldOpenInApp() && !wasDismissed())
  const [closed, setClosed] = useState(false)
  if (!offered || closed) return null

  const page = linkablePage(new URL(`${location.pathname}${location.search}${location.hash}`, window.location.href).href)
  // The app refuses any other scheme, so a gateway reached over plain http has nothing to offer.
  if (!page?.startsWith("https:")) return null

  const dismiss = () => {
    setClosed(true)
    try {
      localStorage.setItem(OPEN_IN_APP_DISMISSED_KEY, "1")
    } catch {
      // Storage refused (private browsing): gone for this visit.
    }
  }

  return (
    <aside
      aria-label={`Open in the ${PRODUCT_NAME} app`}
      className="open-in-app fixed inset-x-[var(--space-3)] z-40 mx-auto flex max-w-[420px] items-center gap-[var(--space-2)] rounded-[var(--radius-xl)] bg-[var(--material-thick-opaque)] py-[var(--space-2)] pl-[var(--space-4)] pr-[var(--space-2)] shadow-[var(--shadow-overlay)]"
    >
      <p className="min-w-0 flex-1 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)]">
        Open in the {PRODUCT_NAME} app
      </p>
      <a href={openInAppHref(page)} className={cn(buttonVariants({ size: "sm" }), "min-h-9 no-underline")}>
        Open
      </a>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)]"
      >
        <X size={16} aria-hidden />
      </button>
    </aside>
  )
}
