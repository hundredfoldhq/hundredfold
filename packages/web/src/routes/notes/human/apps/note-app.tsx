// A custom app in a note: its bar, and the app in its own sandboxed frame, or why there is none
// (specs/025-notes-canvas, contracts/screens.md "A custom app in a note").
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { effect, type ReadonlySignal } from "@preact/signals-core"
import { appDirectoryLoaded, useAppRow } from "@/apps/directory"
import { FramedAppView } from "@/apps/frame/framed-app-view"
import type { FrameGuest } from "@/apps/frame/guest"
import type { StopReason } from "@/apps/frame/mount"
import { appsBlockedHere } from "@/apps/native-block"
import { appPath, type AppRow } from "@/apps/types"
import { useApps } from "@/apps/use-apps"
import { Button } from "@/components/ui/button"
import { gatewayTransport } from "@/lib/gateway-transport"
import { openExternal } from "@/platform"
import type { NoteAppActions, NoteAppView } from "@/lib/notes-editor/app-block/apps"
import { isAppPath, type AppPart, type AppPlace } from "@hundredfold/gateway-events"
import { AppBar } from "./bar"
import { takeSeat, type AppSeat } from "./running"
import type { AppStarts } from "./starts"
import { hasNoApps, whyNot, whyStopped, type Why } from "./why-not"

export interface ShownApp {
  element: HTMLElement
  view: ReadonlySignal<NoteAppView>
  actions: NoteAppActions
}

function useSignal<T>(signal: ReadonlySignal<T>): T {
  const subscribe = useMemo(() => (listener: () => void) => effect(() => { void signal.value; listener() }), [signal])
  return useSyncExternalStore(subscribe, () => signal.peek())
}

/** Whether the app has a place among those that run, which it is given as it comes near the screen. */
function useSeat(element: HTMLElement, wanted: boolean, inUse: boolean) {
  const [running, setRunning] = useState(false)
  const seat = useRef<AppSeat | null>(null)
  useEffect(() => {
    if (!wanted) return
    const mine = (seat.current = takeSeat(setRunning))
    const watcher = new IntersectionObserver((entries) => mine.seen(entries.at(-1)!.isIntersecting), { rootMargin: "120px" })
    watcher.observe(element)
    return () => {
      watcher.disconnect()
      mine.leave()
      seat.current = null
      setRunning(false)
    }
  }, [element, wanted])
  useEffect(() => seat.current?.inUse(inUse), [inUse])
  return { running, press: () => seat.current?.press() }
}

function Box({ says, more, children }: { says?: string; more?: string; children?: ReactNode }) {
  return (
    <div data-note-app-box className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-3 text-center text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      {says && <span>{says}</span>}
      {more && <span className="text-[var(--text-tertiary)]">{more}</span>}
      {children}
    </div>
  )
}

const Start = ({ onClick }: { onClick(): void }) => <Button size="sm" variant="secondary" onClick={onClick}>Start</Button>

/** The view the note asks for, or the one the app has. */
const partOf = (row: AppRow | undefined, part: AppPart): AppPart => (row && !row.hasPage && row.hasPanel ? "panel" : row && !row.hasPanel ? "page" : part)

function WhyNot({ why, onStart }: { why: Why; onStart(): void }) {
  const navigate = useNavigate()
  return (
    <Box says={why.says} more={why.more}>
      {why.offer === "start" && <Start onClick={onStart} />}
      {why.offer === "settings" && <Button size="sm" variant="secondary" onClick={() => void navigate("/settings/apps")}>Turn it on in Settings</Button>}
    </Box>
  )
}

/** Where this reader has gone to in the app, and what became of it. Theirs alone, and gone with the page. */
function useVisit({ app, path }: AppPlace) {
  const key = `${app} ${path}`
  const [visit, setVisit] = useState<{ key: string; at: string; started: boolean; stopped: StopReason | null; reason?: string }>({ key, at: path, started: false, stopped: null })
  // The note names another app or path: this is a new visit, which waits again.
  const now = visit.key === key ? visit : { key, at: path, started: false, stopped: null }
  const change = (to: Partial<typeof now>) => setVisit((last) => ({ ...(last.key === key ? last : now), ...to }))
  return { ...now, change }
}

interface RunningProps extends ShownApp {
  starts: AppStarts
  place: AppPlace
  row: AppRow
  inUse: boolean
  name: string
  visit: ReturnType<typeof useVisit>
}

/** A press in an app closes an open menu and puts the note's pane in front. It is raised round the editor, which would take it for its own. */
const pressedIn = (element: HTMLElement) => element.closest("[data-note-body]")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))

/** An app that can be drawn: running, or waiting to be started. */
function Running({ element, actions, starts, place, row, inUse, name, visit }: RunningProps) {
  const waits = !visit.started && !starts.starts(place)
  const seat = useSeat(element, !waits && !visit.stopped, inUse)
  const start = () => visit.change({ started: true, stopped: null, reason: undefined })
  const guest: FrameGuest = {
    moved: (at) => visit.change({ at }),
    pressed: () => void pressedIn(element),
    using: actions.using,
    left: actions.leave,
    stopped: (stopped, reason) => visit.change({ stopped, reason }),
  }
  if (visit.stopped) return <WhyNot why={whyStopped(visit.stopped, visit.reason)} onStart={start} />
  if (waits) return <Box says={`Opens at ${place.path}`}><Start onClick={() => { starts.press(place); start() }} /></Box>
  if (!seat.running) return <Box><Start onClick={seat.press} /></Box>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FramedAppView appId={place.app} part={partOf(row, place.part)} path={visit.at} build={row.build} name={name} guest={guest} />
    </div>
  )
}

export const NOWHERE: AppPlace = { app: "", path: "/", part: "page" }

/** What is known of the app a block names: nothing of it, its name included, for a reader who has no apps. */
export function useNamed(place: AppPlace, plain: boolean) {
  const { isLoading, error } = useApps()
  const found = useAppRow(place.app)
  const row = hasNoApps(error) ? undefined : found
  return { row, why: whyNot({ plain, row, known: !isLoading && appDirectoryLoaded(), error }), name: row?.name || row?.id || "Custom app" }
}

function NotHere({ address }: { address: string }) {
  return (
    <Box says="Apps don’t run in the installed app yet.">
      <Button size="sm" variant="secondary" onClick={() => void openExternal(gatewayTransport().httpUrl(address))}>Open in the browser</Button>
    </Box>
  )
}

export function NoteApp({ starts, ...shown }: ShownApp & { starts: AppStarts }) {
  const view = useSignal(shown.view)
  const place = view.place ?? NOWHERE
  const { row, why, name } = useNamed(place, view.place !== null)
  const navigate = useNavigate()
  const visit = useVisit(place)
  const address = appPath(place.app, visit.at)
  const canKeep = !why && visit.at !== place.path && isAppPath(visit.at)
  const open = () => void navigate(address)
  const keep = () => {
    starts.press({ app: place.app, path: visit.at })
    shown.actions.change({ path: visit.at })
  }

  function body(): ReactNode {
    if (why || !row) return <WhyNot why={why ?? { says: "" }} onStart={() => {}} />
    if (appsBlockedHere()) return <NotHere address={address} />
    // All of the box: on a phone a canvas is often shown small.
    if (view.lookedAt) return <Button variant="ghost" className="h-auto min-h-0 w-full flex-1 justify-center rounded-none text-[var(--accent)]" onClick={open}>Open</Button>
    return <Running {...shown} starts={starts} place={place} row={row} inUse={view.inUse} name={name} visit={visit} />
  }
  return (
    <>
      <AppBar
        row={row}
        name={name}
        part={partOf(row, place.part)}
        onKeep={canKeep ? keep : undefined}
        onOpen={why || view.lookedAt ? undefined : open}
        onCanvas={view.onCanvas}
        actions={view.readOnly ? null : shown.actions}
      />
      {body()}
    </>
  )
}
