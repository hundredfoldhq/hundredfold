import { useSyncExternalStore } from "react"
import type { VoiceController } from "./controller"

/**
 * The voice call that is running, held outside the chat pane that started it, so that moving about the app leaves it
 * connected. A controller joins when it leaves `off` and drops out when it is back there; one call runs at a time.
 * A pane only draws it: it is ended by the person, by the controller itself, or when the signed-in app goes away.
 */
export interface LiveCall {
  controller: VoiceController
  /** The chat it is on; null while a new chat is still being created for it. Read again on each change of its state. */
  sessionId: string | null
}

let live: LiveCall | null = null
const listeners = new Set<() => void>()
/** Composer controls now showing the call, each under its own key. */
const onScreen = new Set<object>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

function publish(controller: VoiceController | null): void {
  const next = controller ? { controller, sessionId: controller.boundSessionId?.() ?? null } : null
  if (sameCall(live, next)) return
  live = next
  notify()
}

function sameCall(a: LiveCall | null, b: LiveCall | null): boolean {
  if (a === null || b === null) return a === b
  return a.controller === b.controller && a.sessionId === b.sessionId
}

function follow(controller: VoiceController): void {
  if (controller.getSnapshot().status === "off") {
    if (live?.controller === controller) publish(null)
    return
  }
  const previous = live?.controller
  publish(controller)
  // Starting voice on one chat ends the call on another: there is one microphone and one speaker.
  if (previous && previous !== controller) previous.stop()
}

/** Follows a new controller, so that it is the live call for as long as it is running. */
export function trackCall(controller: VoiceController): VoiceController {
  controller.subscribe(() => follow(controller))
  return controller
}

export function liveCall(): LiveCall | null {
  return live
}

/** The running call's controller if it is on `sessionId`, else null. */
export function liveControllerFor(sessionId: string | null | undefined): VoiceController | null {
  if (!sessionId || !live) return null
  return live.controller.boundSessionId?.() === sessionId ? live.controller : null
}

export function endLiveCall(): void {
  live?.controller.stop()
}

export function subscribeLiveCall(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Marks a place that is showing the call; returns how to take the mark back. */
export function showingCall(): () => void {
  const key = {}
  onScreen.add(key)
  notify()
  return () => { if (onScreen.delete(key)) notify() }
}

const callOnScreen = () => onScreen.size > 0
const liveSessionId = () => live?.sessionId ?? null

export function useLiveCall(): LiveCall | null {
  return useSyncExternalStore(subscribeLiveCall, liveCall)
}

export function useLiveCallSessionId(): string | null {
  return useSyncExternalStore(subscribeLiveCall, liveSessionId)
}

/** Whether a chat's own voice control is showing the call, so nothing else has to. */
export function useCallOnScreen(): boolean {
  return useSyncExternalStore(subscribeLiveCall, callOnScreen)
}
