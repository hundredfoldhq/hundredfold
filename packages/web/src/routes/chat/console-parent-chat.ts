/**
 * The chat a console opened from the Consoles list is linked to: the chat in front. When a Todos page or a
 * new-chat composer is in front there is none (the focused session is only the last chat shown), and a console
 * opened then has no parent.
 */
export function consoleParentChat(front: {
  frontIsDoc: boolean
  onComposerPane: boolean
  focusedSessionId: string | null | undefined
  selectedId: string | null | undefined
}): string | null {
  if (front.frontIsDoc || front.onComposerPane) return null
  return front.focusedSessionId ?? front.selectedId ?? null
}
