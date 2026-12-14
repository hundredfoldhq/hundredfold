import { useState } from "react"
import { SquareTerminal } from "@/components/ui/icon"
import { InspectorFrame, InspectorSectionBlock, type InspectorLayout } from "@/components/chat/inspector/inspector-frame"
import { InspectorLineButton, InspectorSheet } from "@/components/chat/inspector/inspector-sheet"
import { useInspectorReveal } from "@/components/chat/inspector/inspector-store"
import { ConsoleDetails, useConsoleSummary } from "./console-details"
import { consoleLiveLabel } from "./console-live"
import { ConsoleStatus } from "./consoles-sidebar"

/**
 * A console tab's context inspector: the chat inspector's frame (beside the pane, over a narrow one, or in the
 * phone's sheet) holding the console's details, so a console's tab keeps the whole pane for its terminal and its
 * details sit where a chat's context does. The chat pane opens, folds and narrows it exactly as it does a chat's.
 */
export function ConsoleInspector({ sessionId, layout, onClose, topInset }: {
  sessionId: string
  layout: InspectorLayout
  onClose: () => void
  topInset?: string
}) {
  const reveal = useInspectorReveal(sessionId)
  return (
    <InspectorFrame layout={layout} onClose={onClose} topInset={topInset}>
      <InspectorSectionBlock id="console" title="Console" icon={<SquareTerminal aria-hidden />} defaultOpen sessionId={sessionId} reveal={reveal}>
        <ConsoleDetails sessionId={sessionId} />
      </InspectorSectionBlock>
    </InspectorFrame>
  )
}

/**
 * The console's context on a phone, as a chat's is: one line, its host and its shell's state, that opens the
 * inspector as a sheet from the bottom edge.
 */
export function PhoneConsoleInspector({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false)
  const { host, live } = useConsoleSummary(sessionId)
  const state = consoleLiveLabel(live)
  const label = [["Console", host].filter(Boolean).join(": "), state?.toLowerCase()].filter(Boolean).join(", ")
  return (
    <>
      <InspectorLineButton label={`${label}. Open the context sheet`} onOpen={() => setOpen(true)}>
        <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
        <span className="min-w-0 truncate">{host ?? "Console"}</span>
        <ConsoleStatus live={live} className="shrink-0" />
      </InspectorLineButton>
      <InspectorSheet open={open} onOpenChange={setOpen}>
        <ConsoleInspector sessionId={sessionId} layout="sheet" onClose={() => setOpen(false)} />
      </InspectorSheet>
    </>
  )
}
