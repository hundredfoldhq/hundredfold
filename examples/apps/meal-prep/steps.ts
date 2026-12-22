// Types and pure helpers shared by both halves of the app: the page and the gateway each load this file, so it holds
// nothing but declarations and functions of its arguments.

import type { Item } from '@hundredfold/app'

/** One step of a cooking session. Stored as a list item, so the gateway adds `id` (8 chars) and `updatedAt` (epoch ms). */
export type Step = {
  title: string // "Roast chicken thighs"
  minutes: number // whole minutes, 1..600
  meal: string | null // which meal it belongs to, for the containers at the end: "Chicken curry"
  ingredients: string[] // ["chicken thighs", "garam masala"]; each gets a "suggest a swap" button
  oven: boolean // needs the oven; at most one oven step runs at a time
  status: 'waiting' | 'running' | 'done'
  endsAt: number | null // epoch ms, set while running
  swap: string | null // the last "suggest a swap" answer, if any
  labelled: boolean // the label printer has printed this step's label
  addedBy: string | null // the session that added it (a hint), told when the timer ends; null when added from the page
}

/** The cooking session as a whole. One value. */
export type CookSession = {
  startedAt: number | null // epoch ms, null when no session is running
}

/** What is in the freezer, keyed by meal name. */
export type FreezerEntry = {
  portions: number
  cookedOn: string // ISO date, "2026-12-21"
}

/** Whether the network label printer answered the background task's last check. */
export type PrinterState = { online: boolean; checkedAt: number | null }

/** What the label printer posts to the `printed` webhook. */
export type PrintedPayload = { stepId: string }

/** Whether a running step already holds the oven. */
export function ovenBusy(steps: Item<Step>[]): boolean {
  return steps.some((step) => step.oven && step.status === 'running')
}

/** The first waiting step that can start now: an oven step waits while the oven is busy. */
export function nextStartable(steps: Item<Step>[]): Item<Step> | undefined {
  const busy = ovenBusy(steps)
  return steps.find((step) => step.status === 'waiting' && !(step.oven && busy))
}

/** `m:ss` left until `endsAt`, or nothing for a step that has no end. */
export function timeLeft(endsAt: number | null, now: number): string {
  if (!endsAt) return ''
  const seconds = Math.max(0, Math.round((endsAt - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
