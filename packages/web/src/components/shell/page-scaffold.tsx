import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { cn } from "@/lib/utils"
import { PrimaryActionPlacementProvider } from "./primary-action"

type ShellChrome = {
  collapse: boolean
  hideMobileTabBar: boolean
  trailingAction: ReactNode
}

const ShellChromeContext = createContext<ShellChrome>({
  collapse: true,
  hideMobileTabBar: false,
  trailingAction: null,
})

export function useShellChrome() {
  return useContext(ShellChromeContext)
}

const ScaffoldScrollContext = createContext<HTMLElement | null>(null)

export function useScaffoldScrollElement() {
  return useContext(ScaffoldScrollContext)
}

/**
 * What overlaps the bottom of a scrollport: the FAB that floats over it, the
 * keyboard, and — only on the pushed pages that hide the tab bar — the safe
 * area. With the tab bar up, `StatusBar` already holds the whole column clear of
 * it, so reserving --tab-bar-height here covered the bar twice and left ~150px
 * of dead scroll under the last row.
 *
 * Joined rather than concatenated because `calc()` reads `+` as an operator only
 * when it is whitespace-delimited: unspaced, the declaration is dropped without
 * complaint and the padding resolves to 0.
 */
export function scaffoldBottomPadding({
  hasPrimaryAction,
  hideMobileTabBar,
}: {
  hasPrimaryAction: boolean
  hideMobileTabBar: boolean
}): string {
  const terms = [
    ...(hideMobileTabBar ? ["max(var(--safe-bottom), 6px)"] : []),
    "var(--space-4)",
    ...(hasPrimaryAction ? ["var(--fab-size)", "var(--space-4)"] : []),
    "var(--keyboard-inset)",
  ]
  return `calc(${terms.join(" + ")})`
}

function OwnedScroll({
  header,
  children,
  padStyle,
  scrollEl,
  attachScroll,
  label,
}: {
  header?: ReactNode
  children: ReactNode
  padStyle: CSSProperties
  scrollEl: HTMLElement | null
  attachScroll: (node: HTMLDivElement | null) => void
  label: string
}) {
  return (
    <ScaffoldScrollContext.Provider value={scrollEl}>
      {/* The focus ring is drawn by this non-scrolling frame, over the scrollport: an outline on the scroll
          container itself paints beneath its own scrolled content, so on most pages nothing of it shows. */}
      <div
        data-scroll-frame
        className="relative flex min-h-0 flex-1 flex-col after:pointer-events-none after:absolute after:inset-0 after:z-50 after:hidden after:shadow-[inset_0_0_0_2px_var(--focus-ring)] has-[>[data-scrollable]:focus-visible]:after:block"
      >
        {/* A named, focusable region: a page with nothing focusable inside it still scrolls from the keyboard. */}
        <div
          ref={attachScroll}
          data-scrollable
          role="region"
          aria-label={label}
          tabIndex={0}
          style={padStyle}
          className={cn(
            "hundredfold-scrollport min-h-0 flex-1 overflow-y-auto outline-none",
            "pb-[var(--hundredfold-scaffold-bottom)] lg:pb-10",
          )}
        >
          {header}
          {children}
        </div>
      </div>
    </ScaffoldScrollContext.Provider>
  )
}

function ExternalColumn({
  header,
  children,
  padStyle,
}: {
  header?: ReactNode
  children: ReactNode
  padStyle: CSSProperties
}) {
  return (
    <>
      {header ? (
        <div className="flex-none px-[var(--space-3)] pt-[var(--space-5)] md:px-[var(--space-10)]">
          {header}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col" style={padStyle}>
        {children}
      </div>
    </>
  )
}

function useChrome(collapse: boolean, hideMobileTabBar: boolean, primaryAction?: ReactNode) {
  return useMemo<ShellChrome>(
    () => ({
      collapse,
      hideMobileTabBar,
      trailingAction: primaryAction ? (
        <PrimaryActionPlacementProvider placement="trailing" hideMobileTabBar={hideMobileTabBar}>
          {primaryAction}
        </PrimaryActionPlacementProvider>
      ) : null,
    }),
    [collapse, hideMobileTabBar, primaryAction],
  )
}

interface PageScaffoldProps {
  header?: ReactNode
  primaryAction?: ReactNode
  children: ReactNode
  scroll?: "owned" | "external"
  hideMobileTabBar?: boolean
  /** The route's measure, e.g. `"640px"`. The scrollport centres its content on
   *  it through its own gutter, so the header shares the body's left edge. */
  contentWidth?: string
  className?: string
  /** What the scrollport holds, its name as a keyboard stop (owned scroll only). */
  scrollLabel?: string
}

export function PageScaffold({
  header,
  primaryAction,
  children,
  scroll = "owned",
  hideMobileTabBar = false,
  contentWidth,
  className,
  scrollLabel = "Page content",
}: PageScaffoldProps) {
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const attachScroll = useCallback((node: HTMLDivElement | null) => setScrollEl(node), [])
  const chrome = useChrome(scroll !== "external", hideMobileTabBar, primaryAction)
  const padStyle = {
    "--hundredfold-scaffold-bottom": scaffoldBottomPadding({
      hasPrimaryAction: Boolean(primaryAction),
      hideMobileTabBar,
    }),
    ...(contentWidth ? { "--hundredfold-content-width": contentWidth } : {}),
  } as CSSProperties
  useLayoutEffect(() => {
    if (!scrollEl) return
    const title = scrollEl.querySelector<HTMLElement>(".hundredfold-large-title")
    if (!title) return
    const measure = () => scrollEl.style.setProperty("--hundredfold-collapse-distance", `${title.offsetHeight}px`)
    measure()
    // The title also changes height with no render: the stylesheet takes it out of flow under
    // reduced motion and puts it back when that is turned off.
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(title)
    return () => observer.disconnect()
  }, [scrollEl, header])

  return (
    <ShellChromeContext.Provider value={chrome}>
      <div className={cn("relative flex h-full min-h-0 flex-col", className)}>
        {scroll === "external"
          ? <ExternalColumn header={header} padStyle={padStyle}>{children}</ExternalColumn>
          : <OwnedScroll header={header} padStyle={padStyle} scrollEl={scrollEl} attachScroll={attachScroll} label={scrollLabel}>{children}</OwnedScroll>}
        {primaryAction ? (
          <PrimaryActionPlacementProvider placement="fab" hideMobileTabBar={hideMobileTabBar}>
            {primaryAction}
          </PrimaryActionPlacementProvider>
        ) : null}
      </div>
    </ShellChromeContext.Provider>
  )
}
