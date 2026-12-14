import { useCallback, useEffect, useRef } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { GatewayFileView } from "@/components/gateway-file-view"
import { ExternalLink } from "@/components/ui/icon"
import { viewQueryFile } from "@/lib/gateway-file"
import { viewTabHref } from "@/lib/todos-tab-entry"
import { useChatViewport } from "@/routes/chat/use-chat-viewport"

function InvalidView({ onBack }: { onBack: () => void }) {
  return (
    <div data-testid="view-route-invalid" className="flex h-[100dvh] flex-col items-center justify-center gap-4 bg-[var(--bg)] p-6 text-center">
      <p role="alert" className="text-[length:var(--text-body)] text-[var(--text-secondary)]">Can&apos;t open this file.</p>
      <button
        type="button"
        data-testid="gateway-file-back"
        onClick={onBack}
        className="focus-outline rounded-full px-4 py-2 text-[length:var(--text-subheadline)] font-semibold text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--accent-fill)]"
      >
        Back
      </button>
    </div>
  )
}

/**
 * `/view?src=<gateway address>&name=<name>`: a gateway file full screen, with a header that carries its name and a way
 * back. Opening it from anywhere in the app pushes a history entry marked in `location.state`, so back is one step
 * back (and the OS back gesture, which is the same step, needs nothing more). A page reached any other way (a deep
 * link, a reload in a fresh tab) has no app page behind it and goes to the app's home instead.
 *
 * The address is the address bar's, so it is checked again here: anything but a registered file or a Todo
 * attachment on the active gateway is "Can't open this file".
 */
export default function ViewPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const viewport = useChatViewport()
  const file = viewQueryFile(location.search)
  const left = useRef(false)
  const state = location.state as { inAppView?: boolean; noTab?: boolean } | null
  const enteredFromApp = state?.inAppView === true
  // The chat route found no tab to put the file in (no chat on screen): there is nothing for the button to do.
  const canOpenTab = !viewport.mobile && state?.noTab !== true

  // A `/view` pushed over a `/view` keeps this page mounted: each history entry gets its own single step back.
  useEffect(() => { left.current = false }, [location.key])

  const back = useCallback(() => {
    // A second tap before the page has gone must not take a second step back.
    if (left.current) return
    left.current = true
    if (enteredFromApp) void navigate(-1)
    else void navigate("/", { replace: true })
  }, [enteredFromApp, navigate])

  if (!file) return <InvalidView onBack={back} />

  return (
    <GatewayFileView
      file={file}
      onBack={back}
      actions={!canOpenTab ? undefined : (
        <button
          type="button"
          data-testid="gateway-file-open-tab"
          aria-label="Open in a tab"
          title="Open in a tab"
          onClick={() => void navigate(viewTabHref(file), { replace: true })}
          className="focus-outline grid size-10 flex-none place-items-center rounded-full text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] active:scale-[0.96]"
        >
          <ExternalLink size={16} aria-hidden />
        </button>
      )}
    />
  )
}
