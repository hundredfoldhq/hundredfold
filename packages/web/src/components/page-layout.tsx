import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react"
import { NavRibbon } from "./pill-nav"
import { MobileTabBar } from "./chat/mobile-tab-bar"
import { StatusBar } from "./status-bar"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import { useCoarsePointer } from "./edge-back/use-coarse-pointer"
import { cn } from "@/lib/utils"
import { useOnboarding } from "@/hooks/use-onboarding"
import { runAfterLoad, useLoadDeferredMount } from "@/hooks/use-idle-mount"
import { reportLoadFailure } from "@/lib/report-load-failure"
import { onOpenLiveStream } from "@/lib/live-stream-event"
import { SearchOverlayProvider, useSearchOverlay, type SearchOverlayRequest } from "./search-overlay-context"
import { CommandDispatcher } from "./command-dispatcher"
import { AppCommands } from "./app-commands"
import { useMember } from "@/hooks/use-principal"
import { useInTab } from "./shell/in-tab"
/** A lazy part of the shell whose chunk may not arrive (a stale tab after a deploy, or offline): `standIn` takes
 *  its place, so the page stays. Only the fetch is caught, not an error the part throws itself. */
function lazyOr<P extends object>(load: () => Promise<ComponentType<P>>, standIn: ComponentType<P>) {
  return lazy(() => load().then(part => ({ default: part }), () => ({ default: standIn })))
}

/** No panel, and nothing to say until it is asked for: already (`initialOpen`), or from now on. */
function LiveStreamUnavailable({ initialOpen }: { initialOpen?: boolean }) {
  const askedFirst = useRef(initialOpen)
  useEffect(() => {
    const report = () => reportLoadFailure("The live log panel")
    if (askedFirst.current) report()
    return onOpenLiveStream(report)
  }, [])
  return null
}

/** Nobody presses for the wizard, but without a word a new instance would look set up. */
function OnboardingUnavailable() {
  useEffect(() => reportLoadFailure("The setup wizard"), [])
  return null
}

/** A member's page without the frame around it. */
function BareMemberFrame({ children }: { children: ReactNode }) {
  useEffect(() => reportLoadFailure("The navigation bar"), [])
  return (
    <div data-shell="root" className="flex h-dvh flex-col overflow-hidden bg-background">
      <main data-shell="sheet" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</main>
    </div>
  )
}

// A board member's frame is its own chunk: the operator never loads it.
const MemberFrame = lazyOr(() => import("./member/member-frame").then(m => m.MemberFrame), BareMemberFrame)

const loadGlobalSearch = () => import("./global-search")
const loadLiveStreamWidget = () => import("./live-stream-widget")
const loadOnboardingWizard = () => import("./onboarding-wizard")

const GlobalSearch = lazy(() => loadGlobalSearch().then(m => ({ default: m.GlobalSearch })))
const LiveStreamWidget = lazyOr(() => loadLiveStreamWidget().then(m => m.LiveStreamWidget), LiveStreamUnavailable)
const OnboardingWizard = lazyOr(() => loadOnboardingWizard().then(m => m.OnboardingWizard), OnboardingUnavailable)
// Coarse-pointer only, so a mouse never downloads the gesture or its saved views.
const EdgeBackLayer = lazy(() => import("./edge-back/edge-back-layer").then(m => ({ default: m.EdgeBackLayer })))

/**
 * What stands in for the palette while its chunk loads, when its keys are already coming. The page's own
 * single keys are held for as long as the palette is open (the command dispatcher), so what is typed here
 * would be lost: it is kept instead, as the text the palette opens with. Backspace takes the last of it back,
 * and Escape closes the palette that has not shown yet, as it will once it has.
 */
function PaletteTypeAhead({ onType, onCancel }: { onType: (update: (typed: string) => string) => void; onCancel: () => void }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === "Escape") {
        onCancel()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === "Backspace") onType(typed => typed.slice(0, -1))
      else if (e.key.length === 1) onType(typed => typed + e.key)
      else return
      // Meant for the palette, not for a field the page happens to have focused.
      e.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onType, onCancel])
  return null
}

/** One opening of the palette: remounted by every `openSearch` call, so each starts from its own request. If its
 *  chunk (or one it imports) cannot be fetched, the person is told and the request is dropped, so the page keeps
 *  its keys. */
function PaletteHost({ request, onClosed, onCancel }: { request: SearchOverlayRequest; onClosed: () => void; onCancel: () => void }) {
  const [typed, setTyped] = useState("")
  // Once open the palette owns its own state, so the text typed while it loaded seeds it once, as it mounts.
  const initialQuery = typed === "" ? request.query : (request.query ?? "") + typed
  return (
    <LoadBoundary what="The command palette" onFailed={onCancel}>
      <Suspense fallback={<PaletteTypeAhead onType={setTyped} onCancel={onCancel} />}>
        <GlobalSearch
          initialOpen
          initialMode={request.mode}
          initialScope={request.scope}
          initialQuery={initialQuery}
          onClosed={onClosed}
        />
      </Suspense>
    </LoadBoundary>
  )
}

function DeferredGlobalSearch() {
  const { request, notifyClosed, closeSearch } = useSearchOverlay()
  const mounted = request !== null

  // Warm the palette chunk, but only well after load so the fetch stays out of
  // the first-paint / pre-interaction waterfall. A key press before this fires
  // still opens instantly — the request mounts (and imports) on demand.
  useEffect(() => runAfterLoad(() => {
    // A failed warm-up says nothing: nobody has asked for the palette yet, and opening it reports its own failure.
    void loadGlobalSearch().catch(() => {})
  }), [])

  if (!mounted) return null

  // Every openSearch call remounts the palette so it re-enters with the mode,
  // scope and seed it asked for. Once open the palette owns its own state;
  // the keys that open and close it are commands (app-commands.tsx).
  return <PaletteHost key={request.id} request={request} onClosed={notifyClosed} onCancel={closeSearch} />
}

function DeferredLiveStreamWidget() {
  // Non-critical shell widget — mount after load so its chunk never lands in
  // the measured first-paint / pre-interaction waterfall.
  const mounted = useLoadDeferredMount()
  // Asked for before that, or while the chunk is on its way, there is no panel to hear it: the shell hears it, mounts
  // the panel at once and has it start open. A mounted panel hears for itself.
  const [asked, setAsked] = useState(false)
  useEffect(() => onOpenLiveStream(() => setAsked(true)), [])
  if (!mounted && !asked) return null
  return (
    <Suspense fallback={null}>
      <LiveStreamWidget initialOpen={asked} />
    </Suspense>
  )
}

function DeferredOnboardingWizard() {
  // Consumes the SAME shared onboarding query as SettingsProvider, so a clean
  // load only fetches /api/onboarding once. The localStorage short-circuit keeps
  // the query disabled for already-onboarded users (no request at all).
  const forceFreshWorkspaceOnboarding = typeof window !== "undefined"
    && new URLSearchParams(window.location.search).get("onboarding") === "1"
  const onboardedLocally = typeof window !== "undefined"
    && !!localStorage.getItem("hundredfold-onboarded")
    && !forceFreshWorkspaceOnboarding
  const { data, isError } = useOnboarding({ enabled: !onboardedLocally })

  useEffect(() => {
    if (data?.onboarded && typeof window !== "undefined") {
      localStorage.setItem("hundredfold-onboarded", "true")
    }
  }, [data?.onboarded])

  if (onboardedLocally) return null
  // Fall back to "needed" on error so a failed fetch still surfaces onboarding
  // (matches the previous best-effort behavior).
  const needed = data ? data.needed : isError
  if (!needed) return null

  return (
    <Suspense fallback={null}>
      <OnboardingWizard initialVisible />
    </Suspense>
  )
}

export function ToolbarActions({ children }: { children?: React.ReactNode }) {
  return (
    <div className="hidden items-center gap-2 lg:flex">
      {children}
    </div>
  )
}

/**
 * App shell. Desktop nav is the global NavRibbon (the same polished icon rail
 * the chat route uses) mounted as a left column — no list to fold, so its top
 * slot is the brand mark. The active rail icon is the "you are here" cue, so
 * there is no persistent title pill; pages that want a heading render
 * `PageScaffold` + `LargeTitleHeader` inside this shell.
 *
 * Mobile nav is the MobileTabBar ALONE (GRS-022). The old top-left
 * hamburger+title pill was removed: the bottom tab bar carries all cross-route
 * navigation (with a "More" tab for the overflow), and each headed page renders
 * `PageScaffold` + `LargeTitleHeader` in content — no global mobile chrome bar.
 * `chromeless` routes (chat) draw their own rail + pills.
 *
 * The StatusBar closes the column at every breakpoint — it hosts the app's
 * persistent status affordances, which used to be pinned to the bottom of the
 * desktop nav rail where mobile never saw them. `chromeless` routes draw their
 * own bottom edge, so they get no bar.
 *
 * `hideMobileTabBar` is the full-screen-push escape (Todos v2 §8): a pushed
 * detail page (the opened task) owns the bottom edge — its fixed comment bar
 * replaces the tab bar, and back is the page's own affordance. The status bar
 * stands down with it for the same reason: two surfaces cannot own one edge.
 * Only mobile pushes, so desktop chrome is untouched.
 *
 * The left-edge back drag is mounted here rather than per route, so
 * `chromeless` chat gets it too. It arms on a coarse pointer only: a mouse keeps
 * the browser's own back, and the existing chevrons are untouched either way.
 */
export function PageLayout(props: { children: React.ReactNode; chromeless?: boolean; hideMobileTabBar?: boolean }) {
  // A board member never sees the operator's rail, tab bar or status bar: those lead to routes
  // the gateway refuses them. Their own frame carries their boards and their account.
  const member = useMember()
  // A page drawn as a tab brings its body alone: the workspace around the pane is the frame (in-tab.tsx).
  const inTab = useInTab()
  if (inTab) return <div data-page-in-tab="" className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">{props.children}</div>
  return member ? <Suspense fallback={null}><MemberFrame>{props.children}</MemberFrame></Suspense> : <OperatorPageLayout {...props} />
}

function OperatorPageLayout({ children, chromeless, hideMobileTabBar }: { children: React.ReactNode; chromeless?: boolean; hideMobileTabBar?: boolean }) {
  const content = useRef<HTMLDivElement>(null)
  const coarsePointer = useCoarsePointer()
  return (
    <SearchOverlayProvider>
      {/* The app's one keyboard dispatcher and the commands the shell itself owns. */}
      <CommandDispatcher />
      <AppCommands />
      <div data-shell="root" className="flex h-dvh overflow-hidden bg-background">
        <DeferredGlobalSearch />
        {/* Global desktop nav rail (hidden < lg from inside NavRibbon). Sibling of
            <main> so its per-icon label pills can escape rightward over content. */}
        {!chromeless && <NavRibbon />}
        <main data-shell={chromeless ? undefined : "sheet"} className="relative flex flex-1 flex-col overflow-hidden">
          {/* Before the live view in DOM order, which is what puts the previous
              view underneath it while the drag is running. */}
          {coarsePointer && (
            <LoadBoundary what="The back gesture" onFailed={() => {}}>
              <Suspense fallback={null}>
                <EdgeBackLayer contentRef={content} />
              </Suspense>
            </LoadBoundary>
          )}
          <div
            ref={content}
            className={cn(
              "flex-1 overflow-hidden",
              // Notch clearance only (mobile) — no global top chrome to clear now
              // that the hamburger pill is gone; pages own their inline headers.
              !chromeless && "pt-[var(--safe-top)] lg:pt-0",
            )}
          >
            {children}
          </div>
          {/* The persistent status affordances (workspace, theme). Lowest thing in the column, so it
              carries the mobile tab bar's clearance — the bar below is `fixed`,
              and a flow sibling without it would render underneath. */}
          {!chromeless && !hideMobileTabBar && <StatusBar />}
          {/* Persistent mobile nav — same curated tab bar across every standard
              page so nav never disappears (Chat draws its own on the list screen). */}
          {!chromeless && !hideMobileTabBar && <MobileTabBar />}
        </main>
        <DeferredLiveStreamWidget />
        <DeferredOnboardingWizard />
      </div>
    </SearchOverlayProvider>
  )
}
