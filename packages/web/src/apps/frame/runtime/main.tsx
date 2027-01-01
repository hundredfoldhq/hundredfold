/**
 * The script of `app-frame.html`, the sandboxed frame an app's page runs in inside an installed app. It is built apart
 * from the dashboard (vite.app-frame.config.ts) into one classic script: an opaque origin cannot load modules.
 *
 * It holds nothing of the dashboard's: no credential, no shell bridge, no other app. It takes two ports from the page
 * that framed it: one for the app's source and all it asks for, and one that only says what the person does in here.
 */
import { CONNECT_MESSAGE, EXPOSED_MESSAGE, READY_MESSAGE } from '../protocol'
import { shellReaches } from './alone'
import { reportPerson } from './presses'
import { start } from './start'

// Outside a frame there is no dashboard to take orders from, and `window.parent` would be this window. In a frame an app
// made, the orders would be the app's.
if (window.parent !== window && window.parent === window.top) {
  const connect = (event: MessageEvent) => {
    // Another app's frame can reach this window too: only the dashboard that framed it is heard, once.
    if (event.source !== window.parent || event.data?.type !== CONNECT_MESSAGE || event.ports.length !== 2) return
    window.removeEventListener('message', connect)
    reportPerson(event.ports[1]!)
    start(event.ports[0]!)
  }
  // A frame the shell's scripts reached takes no app: it would hold what the dashboard is kept apart to protect.
  const exposed = shellReaches(window)
  if (!exposed) window.addEventListener('message', connect)
  // `*`: this origin is its own and cannot name the other. The message holds nothing.
  window.parent.postMessage({ type: exposed ? EXPOSED_MESSAGE : READY_MESSAGE }, '*')
}
