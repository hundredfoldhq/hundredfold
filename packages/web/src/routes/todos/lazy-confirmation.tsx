import { Suspense, useEffect, useRef, useState, type ComponentType } from "react"
import { LoadBoundary, LoadingScrim, useIdlePreload } from "@/components/ui/lazy-overlay"
import { reportLoadFailure } from "@/lib/report-load-failure"

/* A confirmation dialog that is a chunk of its own. Its host stays on the first-load path with the store that holds
 * the pending question; the dialog loads when the page is idle, so a first question normally finds it loaded. A
 * question asked before that still works: an inert scrim stands in until the chunk lands. If the chunk cannot be
 * fetched (a stale tab after a deploy, or offline) the question is answered "no", the notice surface says so, and
 * the app carries on. */

interface Question {
  settle: (confirmed: boolean) => void
}

export function LazyConfirmation({
  request,
  Dialog,
  preload,
  what,
  testId,
}: {
  request: Question | null
  Dialog: ComponentType
  /** Starts the dialog's fetch; run once the page has settled. */
  preload: () => void
  what: string
  testId: string
}) {
  useIdlePreload(preload)
  // Once asked, the dialog stays mounted, so it can fade out after the answer.
  const [asked, setAsked] = useState(false)
  if (request && !asked) setAsked(true)
  const [failed, setFailed] = useState(false)
  const latest = useRef(request)
  const handled = useRef<Question | null>(null)
  useEffect(() => { latest.current = request }, [request])
  // The host unmounting with a question unanswered is a Cancel: nobody is left to answer it.
  useEffect(() => () => latest.current?.settle(false), [])
  // A dialog that could not load cannot ask: every later question is a "no" and says why.
  useEffect(() => {
    if (!failed || !request || request === handled.current) return
    reportLoadFailure(what)
    request.settle(false)
  }, [failed, request, what])
  if (!asked || failed) return null
  return (
    <LoadBoundary what={what} onFailed={() => { handled.current = latest.current; setFailed(true); latest.current?.settle(false) }}>
      <Suspense fallback={<LoadingScrim testId={testId} />}>
        <Dialog />
      </Suspense>
    </LoadBoundary>
  )
}
