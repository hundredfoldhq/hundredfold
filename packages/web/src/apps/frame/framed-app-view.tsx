import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { fetchAppSource } from '../loader'
import { Notice, type AppPart } from '../view-parts'
import { createAppFrame } from './create-frame'
import './frame.css'
import type { FrameGuest } from './guest'
import type { StopReason } from './mount'
import { shieldFramesWhilePressed } from './shield'

/** An app's page or panel in the installed app, or in a note: the same browser half as the web UI, run in a sandboxed frame. */
interface Source {
  appId: string
  build: string | undefined
  text?: string
  error?: string
}

/** The source for `build`. The one before stays up until the new one is in, as the web view does. */
function useAppSource(appId: string, build: string | undefined): Source | null {
  const [source, setSource] = useState<Source | null>(null)
  useEffect(() => {
    let current = true
    fetchAppSource(appId, build).then(
      (text) => current && setSource({ appId, build, text }),
      (error: unknown) => current && setSource({ appId, build, error: error instanceof Error ? error.message : String(error) }),
    )
    return () => {
      current = false
    }
  }, [appId, build])
  return source?.appId === appId ? source : null
}

const STOPPED: Record<StopReason, { title: (name: string) => string; text: string }> = {
  keyboard: { title: (name) => `${name} was stopped`, text: 'It kept taking the keyboard. Open it again to restart it.' },
  exposed: { title: (name) => `${name} can\u2019t run in this app`, text: 'This version of the app can\u2019t keep it apart from your sign-in. Open it in a browser instead.' },
  left: { title: (name) => `${name} was stopped`, text: 'It left its own page for another.' },
  address: { title: (name) => `${name} can\u2019t run at this address`, text: 'Open the dashboard at a name of letters, digits, dots and hyphens, or at an address such as 192.168.0.10.' },
  late: { title: (name) => `${name} could not load`, text: 'Its page did not come.' },
}

interface FrameProps {
  appId: string
  part: AppPart
  path: string
  name: string
  /** Given where it stands in a note. Whether there is one never changes for a frame. */
  guest?: FrameGuest
}

/** The guest as it is when it is told something, and not as it was when the frame was made. */
function useLatestGuest(guest: FrameGuest | undefined): FrameGuest | undefined {
  const latest = useRef(guest)
  latest.current = guest
  const [passed] = useState<FrameGuest>(() => ({
    moved: (path) => latest.current?.moved(path),
    pressed: () => latest.current?.pressed(),
    using: (inUse) => latest.current?.using(inUse),
    left: () => latest.current?.left(),
    stopped: (reason, why) => latest.current?.stopped(reason, why),
  }))
  return guest && passed
}

function Frame({ appId, part, path, name, source, guest }: FrameProps & { source: string }) {
  const container = useRef<HTMLDivElement>(null)
  const mounted = useRef<ReturnType<typeof createAppFrame> | null>(null)
  const latestPath = useRef(path)
  latestPath.current = path
  const inNote = useLatestGuest(guest)
  const [stopped, setStopped] = useState<StopReason | null>(null)
  const [tries, setTries] = useState(0)
  const tryAgain = () => {
    setStopped(null)
    setTries(tries + 1)
  }

  useEffect(() => {
    if (!container.current) return
    shieldFramesWhilePressed()
    const frame = createAppFrame(container.current, { appId, name, source, task: { kind: 'view', part, path: latestPath.current }, guest: inNote, onStopped: inNote?.stopped ?? setStopped }, name)
    mounted.current = frame
    return () => {
      mounted.current = null
      frame.dispose()
    }
    // A new source, part, app or try is a new frame. The path is sent to the one there is.
  }, [appId, part, name, source, inNote, tries])

  useEffect(() => mounted.current?.setPath(path), [path])

  return (
    <>
      {stopped && (
        <Notice testId="app-stopped" tone="error" title={STOPPED[stopped].title(name)}>
          {STOPPED[stopped].text}
          {stopped === 'late' && <div className="mt-3"><Button variant="secondary" onClick={tryAgain}>Try again</Button></div>}
        </Notice>
      )}
      <div ref={container} className="relative flex min-h-0 w-full flex-1 flex-col" data-testid="app-frame" hidden={stopped !== null} />
    </>
  )
}

export function FramedAppView({ appId, part, path, build, name, guest }: FrameProps & { build: string | undefined }) {
  const source = useAppSource(appId, build)
  const inNote = useLatestGuest(guest)
  const failed = source?.error
  useEffect(() => {
    if (failed !== undefined) inNote?.stopped('late', failed)
  }, [failed, inNote])
  if (!source) return <Notice testId="app-loading" title="Loading…" />
  if (source.text === undefined) return <Notice testId="app-error" tone="error" title={`${name} could not load`}>{source.error}</Notice>
  // Keyed, so that no frame made for one app or build is ever handed another's.
  return <Frame key={`${source.appId}@${source.build ?? ''}`} appId={source.appId} part={part} path={path} name={name} source={source.text} guest={guest} />
}
