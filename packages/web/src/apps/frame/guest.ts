/** What is different for an app's frame that stands in a note, and not in a tab of its own (specs/025-notes-canvas/plan.md, P12). */
import type { HostNotice } from '../sdk/host-bridge'
import type { StopReason } from './mount'

/** The note's side of a frame in it. The app is told of none of this. */
export interface FrameGuest {
  /** The app asked for a page of its own: it is shown where the app is, for this reader, and is not stored. */
  moved(path: string): void
  /** The person pressed in the frame. Nothing is raised on it, as the note would take that for a press on its words. */
  pressed(): void
  /** The person began to use the app, and has the keyboard in it, or is no longer using it. */
  using(inUse: boolean): void
  /** The person is done with the app, by Escape: the keyboard is the note's again. */
  left(): void
  /** The frame was taken down, or the app could not be read and there is none, with why. What stands in its place is the note's to draw. */
  stopped(reason: StopReason, why?: string): void
}

export type NoteLink = { kind: 'own'; path: string } | { kind: 'app' } | { kind: 'page'; address: string }

const spelled = (name: string): string => {
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

/**
 * What an address in the dashboard comes to, once `..` is followed, empty names are gone and every spelling is undone as the router
 * does it. That is what is judged, and what is opened.
 */
export function noteLink(appId: string, asked: string): NoteLink {
  const to = new URL(asked, 'http://dashboard.invalid')
  const path = to.pathname.replace(/\/{2,}/g, '/')
  const [, first = '', second = ''] = path.split('/').map(spelled)
  if (first.toLowerCase() !== 'apps') return { kind: 'page', address: `${path}${to.search}${to.hash}` }
  if (second !== appId) return { kind: 'app' }
  return { kind: 'own', path: `/${path.split('/').slice(3).join('/')}` }
}

/** What an app cannot do in a frame: save a file, or open a link that is not a web page. */
export type FrameCannot = 'save' | 'open'

/** Says so to the person, by where the app is: in a note, in an installed app, or in both. */
export function cannotNotice(what: FrameCannot, address: string, where: { note: boolean; installed: boolean }): HostNotice {
  const level = 'info'
  if (what === 'open') return { title: `Only web links open from an app in ${where.note ? 'a note' : 'the installed app'}`, description: address.slice(0, 200), level }
  return {
    title: where.note ? 'An app in a note can\u2019t save a file' : 'The installed app can\u2019t save a file from an app',
    description: where.installed ? 'Open the app in a browser to download it.' : 'Open the app in a tab of its own to download it.',
    level,
  }
}

export const OTHER_APP: HostNotice = { title: 'Open that app from the sidebar', description: 'An app in a note can\u2019t open another one.', level: 'info' }
