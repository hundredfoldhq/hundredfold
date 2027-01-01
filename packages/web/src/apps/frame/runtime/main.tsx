/**
 * The script of `app-frame.html`, the sandboxed frame an app's page runs in, in an installed app and in a note. It is built apart
 * from the dashboard (vite.app-frame.config.ts) into one classic script: an opaque origin cannot load modules.
 *
 * It holds nothing of the dashboard's: no credential, no shell bridge, no other app. It takes two ports from the page
 * that framed it: one for the app's source and all it asks for, and one that only says what the person does in here.
 */
import { CONNECT_MESSAGE, EXPOSED_MESSAGE, READY_MESSAGE } from '../protocol'
import { shellReaches } from './alone'
import { reportPerson } from './presses'
import { start } from './start'

/**
 * Orders come from the dashboard: the page at the top, which this one stands in, or in its holder (seat.ts). Anywhere else there
 * is none to take orders from. Nor is any app run in a page that has an origin, as the sandbox lets this one have none.
 */
const standsInDashboard = window.top !== window && (window.parent === window.top || window.parent.parent === window.top)

if (window.origin === 'null' && standsInDashboard) {
  const dashboard = window.top!
  const connect = (event: MessageEvent) => {
    // Another app's frame can reach this window too: only the dashboard is heard, once.
    if (event.source !== dashboard || event.data?.type !== CONNECT_MESSAGE || event.ports.length !== 2) return
    window.removeEventListener('message', connect)
    reportPerson(event.ports[1]!)
    start(event.ports[0]!)
  }
  // A frame the shell's scripts reached takes no app: it would hold what the dashboard is kept apart to protect.
  const exposed = shellReaches(window)
  if (!exposed) window.addEventListener('message', connect)
  // `*`: this origin is its own and cannot name the other. The message holds nothing.
  dashboard.postMessage({ type: exposed ? EXPOSED_MESSAGE : READY_MESSAGE }, '*')
}
