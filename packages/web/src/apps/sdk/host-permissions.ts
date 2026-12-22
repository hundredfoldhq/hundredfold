/**
 * The one gate every typed host verb passes through.
 *
 * v1 grants every verb, so nothing is refused today. The gate exists now
 * rather than when the first denial does, because a door that was never narrow
 * cannot be narrowed afterwards without breaking every app at once. When a
 * policy arrives it replaces `GRANTED` and nothing else moves.
 */
import { AppSdkError } from './errors'

/** Every verb the typed door offers, in the spelling a policy will name. The
 *  union is the vocabulary a grant is written in, not documentation. */
export const HOST_VERBS = [
  'todos.list',
  'todos.create',
  'todos.comment',
  'sessions.spawn',
  'employees.list',
  'notify',
  'notes.list',
  'notes.read',
  'notes.create',
  'connectors.send',
  'cron.jobs',
  'cron.runs',
  'knowledge.search',
] as const

export type HostVerb = (typeof HOST_VERBS)[number]

/** Thrown when a verb is refused. Separate from every other SDK failure so a
 *  app can degrade — hide the button — rather than treat a refusal as a bug. */
export class AppHostDeniedError extends AppSdkError {
  readonly verb: HostVerb

  constructor(verb: HostVerb) {
    super(`[app-sdk] host.${verb} is not granted to this app`)
    this.name = 'AppHostDeniedError'
    this.verb = verb
  }
}

const GRANTED: ReadonlySet<HostVerb> = new Set(HOST_VERBS)

export function assertVerbAllowed(verb: HostVerb): void {
  if (!GRANTED.has(verb)) throw new AppHostDeniedError(verb)
}
