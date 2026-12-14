import type { SendDelivery } from './send-delivery'

/* What the composer's round button will do when pressed.
 *
 *   idle       nothing to send, nothing to stop (inert)
 *   send       a draft, no turn running: plain send
 *   queue      a draft, turn running, delivery `queue`: waits behind the turn
 *   interrupt  a draft, turn running, delivery `now`: cuts the turn off first
 *   stop       no draft, turn running and interruptible: cancels the turn
 *
 * Derived from the composer's own state (the running flag, the draft and the
 * standing `SendDelivery` that `sendText` also reads), so the icon and the
 * send cannot disagree. Alt+Enter flips delivery for one keypress only and
 * never changes what the button does. */
export type SendButtonMode = 'idle' | 'send' | 'queue' | 'interrupt' | 'stop'

export function sendButtonMode(input: {
  running: boolean
  canInterrupt: boolean
  hasContent: boolean
  delivery: SendDelivery
}): SendButtonMode {
  const { running, canInterrupt, hasContent, delivery } = input
  if (!hasContent) return running && canInterrupt ? 'stop' : 'idle'
  if (!running) return 'send'
  return delivery === 'now' ? 'interrupt' : 'queue'
}

/** Tooltip and accessible name; the icon is never the only signal. */
export const SEND_BUTTON_LABEL: Record<SendButtonMode, string> = {
  idle: 'Send message',
  send: 'Send message',
  queue: 'Queue message',
  interrupt: 'Interrupt and send',
  stop: 'Stop',
}

/** A fuller sentence for the tooltip where the name alone would not say what happens to the running turn. */
export const SEND_BUTTON_HINT: Record<SendButtonMode, string> = {
  idle: 'Send message',
  send: 'Send message',
  queue: 'Queue message: sends after the running reply finishes',
  interrupt: 'Interrupt and send: cancels the running reply',
  stop: 'Stop',
}

export const SCHEDULE_NEEDS_TEXT = 'Add some text to schedule a message'
export const SCHEDULE_NEEDS_DRAFT = 'Write a message first'

/** Whether the draft can be scheduled for later from this state: there is text to send (the gateway takes a scheduled
 *  message as it takes a sent one, and refuses a message that is only files), and the pane has a chat to send it to.
 *  A running turn does not matter (the message goes in when its time comes), and a typed client command (`/new`,
 *  `/status`) is not a message. */
export function canScheduleSend(input: { mode: SendButtonMode; hasSession: boolean; clientCommand: boolean; hasText: boolean }): boolean {
  const { mode, hasSession, clientCommand, hasText } = input
  return hasSession && !clientCommand && hasText && (mode === 'send' || mode === 'queue' || mode === 'interrupt')
}

/** What to tell someone who cannot schedule yet: files alone are a draft, but not one that can be scheduled. */
export function scheduleHint(input: { hasText: boolean; hasAttachments: boolean }): string {
  return input.hasAttachments && !input.hasText ? SCHEDULE_NEEDS_TEXT : SCHEDULE_NEEDS_DRAFT
}

/** How long a finger rests on Send before it opens the schedule sheet. */
export const SCHEDULE_LONG_PRESS_MS = 500
