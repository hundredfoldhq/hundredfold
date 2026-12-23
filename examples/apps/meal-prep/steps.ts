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
  startAt?: string | null // when a waiting step is meant to start, on the kitchen clock: "18:20"
  emoji?: string | null // the picture beside it: "🍗"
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

/** Whether `text` is a time on a 24-hour clock, "18:20". */
export function isClockTime(text: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text)
}

/** `HH:MM` of an instant, on the clock of whoever reads it. */
export function clockTime(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** How far a running step is, from 0 to 1. */
export function progress(step: Step, now: number): number {
  if (step.status === 'done') return 1
  if (!step.endsAt) return 0
  return Math.min(1, Math.max(0, 1 - (step.endsAt - now) / (step.minutes * 60_000)))
}

const HALF_A_DAY = 12 * 3_600_000

/** When a step will be finished: a running one at its end, a waiting one its minutes after its planned start. The
 *  start is the one nearest to now: "00:10" planned before midnight is tomorrow's, "23:50" read after it is yesterday's. */
function endOf(step: Step, now: Date): number | null {
  if (step.endsAt) return step.endsAt
  if (step.status !== 'waiting' || !step.startAt) return null
  const [hours, minutes] = step.startAt.split(':').map(Number)
  const start = new Date(now)
  start.setHours(hours!, minutes!, 0, 0)
  const age = now.getTime() - start.getTime()
  if (Math.abs(age) > HALF_A_DAY) start.setDate(start.getDate() + Math.sign(age))
  return start.getTime() + step.minutes * 60_000
}

/** When the last step will be finished, or null while a step has no time. */
export function readyAt(steps: Item<Step>[]): number | null {
  const open = steps.filter((step) => step.status !== 'done').map((step) => endOf(step, new Date()))
  return open.length > 0 && open.every((end) => end !== null) ? Math.max(...(open as number[])) : null
}

/** "3 steps, 1 running" */
export function summary(steps: Item<Step>[]): string {
  const count = (status: Step['status']) => steps.filter((step) => step.status === status).length
  if (steps.length === 0) return 'No steps yet'
  const parts = [`${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`]
  if (count('running')) parts.push(`${count('running')} running`)
  if (count('done')) parts.push(`${count('done')} done`)
  return parts.join(', ')
}
