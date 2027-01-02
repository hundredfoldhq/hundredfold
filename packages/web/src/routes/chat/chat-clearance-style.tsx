/*
 * D8: clear the floating pills and scrim by padding the scroll container itself and aligning scroll anchoring to the
 * same offset. Driven by the shared token (pill height + gap + safe area), so it tracks notched devices. Content
 * still scrolls beneath the fading scrim. A CLI or terminal view cannot scroll under it, so it starts below both
 * (JIN-2): where the transcript's first message sits, or the scrim's foot, whichever is lower.
 */
const CLEARANCE = `
  .chat-pills-layout .chat-messages-scroll {
    padding-top: var(--chat-top-clearance);
    scroll-padding-top: var(--chat-top-clearance);
  }
  .chat-pills-layout[data-floating-header] {
    --cli-terminal-top-inset: max(calc(var(--chat-top-clearance) + var(--chat-header-band)), var(--chat-top-scrim));
  }
`

/** How the transcript under a floating header clears it; for whatever is drawn as `.chat-pills-layout`. */
export function ChatClearanceStyle() {
  return <style>{CLEARANCE}</style>
}
