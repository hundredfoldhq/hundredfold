/**
 * Where an app's page stands. An installed app's own policy keeps a frame on the page it was given, so there the page's frame is
 * put straight into the dashboard. A browser's dashboard has no such policy, as an app in a tab of its own may show other
 * sites. So there the page stands in a holder: an empty frame of the dashboard's, whose policy allows that one page.
 */
import { canFrameAt } from '@hundredfold/app-frame-policy'
import { isNativeShell } from '@/lib/app-shell'
import { FRAME_PAGE, FRAME_SANDBOX } from './protocol'

export interface Seat {
  /** What stands in the dashboard: the page's frame, or its holder. */
  element: HTMLIFrameElement
  /** The frame the page is in. None yet while the holder starts. */
  page(): HTMLIFrameElement | null
  /** Whether it stands in a holder. */
  held: boolean
  /** Whether a browser would show the page there, by the address the dashboard is open at. */
  possible: boolean
  /** Has the holder as light or as dark as the dashboard. A frame that differs from what it stands in gets a ground of its own. */
  match(): void
}

/** The shell answers a microphone request from its window with a yes (linux_media.rs): a frame must not get to ask. */
const FEATURES = "clipboard-write; camera 'none'; display-capture 'none'; geolocation 'none'; microphone 'none'"

function frameIn(owner: Document, title: string): HTMLIFrameElement {
  const frame = owner.createElement('iframe')
  frame.setAttribute('allow', FEATURES)
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.title = title
  return frame
}

/** The sandbox is set before the frame has any document. */
function pageIn(owner: Document, title: string): HTMLIFrameElement {
  const frame = frameIn(owner, title)
  frame.setAttribute('sandbox', FRAME_SANDBOX)
  frame.src = FRAME_PAGE
  return frame
}

/** `page` is the full address of the one page it may show. */
const holderPage = (page: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; frame-src ${page}">
<style>html,body{height:100%;margin:0;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body></body></html>`

interface SeatEvents {
  /** The holder has a new page: at first, and again after it was moved about in the document. */
  seated(): void
  /** The page's frame loaded something. */
  loaded(): void
}

function holderSeat(title: string, { seated, loaded }: SeatEvents): Seat {
  const element = frameIn(document, title)
  let page: HTMLIFrameElement | null = null
  const match = () => {
    const root = element.contentDocument?.documentElement
    if (root) root.style.colorScheme = getComputedStyle(element).colorScheme
  }
  const address = new URL(FRAME_PAGE, document.baseURI)
  element.srcdoc = holderPage(address.href)
  element.addEventListener('load', () => {
    const inside = element.contentDocument
    if (!inside?.body || inside.URL !== 'about:srcdoc' || page?.ownerDocument === inside) return
    match()
    page = pageIn(inside, title)
    page.addEventListener('load', loaded)
    seated()
    inside.body.append(page)
  })
  return { element, page: () => page, held: true, possible: canFrameAt(address.host), match }
}

export function makeSeat(title: string, events: SeatEvents): Seat {
  if (!isNativeShell()) return holderSeat(title, events)
  const element = pageIn(document, title)
  return { element, page: () => element, held: false, possible: true, match: () => undefined }
}
