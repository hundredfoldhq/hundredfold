// What the note page's browser tests share: a stand-in for the gateway's half of a note (the routes and the live
// connection), over the built app. Every note and name is made up.
import type { Page, WebSocketRoute } from '@playwright/test'
import { writeNote } from '../../packages/hundredfold/src/notes/human/markdown/index'
import { StandIn } from '../../packages/web/src/lib/notes-live/__tests__/stand-in'
import { intoNotes, open } from '../notes-tabs/notes-app'

export const ID = 'samplenote000001'

export const BODY = `Beans go by the south wall.

- Order seed potatoes
- [ ] Mend the cold frame
- [x] Sharpen the shears

## Later

Ask about the water butt.`

export interface Sample {
  title: string
  markdown: string
  role: 'owner' | 'editor' | 'viewer'
}

export interface Gateway {
  live: StandIn
  note: { id: string; title: string; folder: string; role: string; deletedAt?: string; hasCanvas: boolean; preview: string; updatedAt: string; owner?: { id: string; name: string } }
  /** Set, and the next connection is closed with this as soon as it opens. */
  refuse?: number
  /** False, and no connection is answered, as when the network is gone. */
  up: boolean
  /** Drops the network until `up` is set again. */
  cut(): void
  /** Sends what is on its way, after the test has changed something. */
  run(): void
  /** What the page asked the routes to do. */
  asked: string[]
  markdown: string
  /** What the route says of who can open the note. */
  audience: Record<string, unknown>
}

function connect(gateway: Gateway, route: WebSocketRoute): void {
  if (!gateway.up) return void route.close({ code: 1006 as never })
  const socket = gateway.live.open(route.url())
  if (gateway.refuse) {
    const queued = gateway.live.connection.toPage
    queued.splice(0, queued.length, { close: gateway.refuse })
  }
  let closed = false
  socket.onmessage = ({ data }) => { if (!closed) route.send(Buffer.from(data)) }
  socket.onclose = ({ code }) => {
    if (closed) return
    closed = true
    void route.close({ code }).catch(() => {})
  }
  route.onMessage((message) => {
    if (closed) return
    socket.send(new Uint8Array(message as Buffer))
    gateway.run()
  })
  route.onClose(() => {
    closed = true
    socket.close()
  })
  gateway.run()
}

export async function standIn(page: Page, sample: Partial<Sample> = {}): Promise<Gateway> {
  const { title = 'Garden plan', markdown = BODY, role = 'owner' } = sample
  const live = new StandIn()
  writeNote(live.doc, { title, markdown }, { origin: 'seed' } as never)
  live.edit = role !== 'viewer'
  const routes: WebSocketRoute[] = []
  const gateway: Gateway = {
    live,
    markdown,
    up: true,
    asked: [],
    audience: { owner: { name: 'Kit Reed', ...(role === 'owner' ? { you: true } : {}) }, people: [], agents: 'edit' },
    note: { id: ID, title, folder: 'Home', role, hasCanvas: false, preview: '', updatedAt: '2026-01-03T00:00:00.000Z', ...(role === 'owner' ? {} : { owner: { id: 'u1', name: 'Ada Fox' } }) },
    run: () => live.run(),
    cut() {
      gateway.up = false
      live.drop()
    },
  }
  await page.route('**/api/human-notes**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/human-notes', '')
    if (request.method() !== 'GET') gateway.asked.push(`${request.method()} ${path}`)
    if (path === '') return route.fulfill({ json: request.method() === 'GET' ? { notes: [gateway.note] } : { note: gateway.note } })
    if (path === `/${ID}`) return route.fulfill({ json: { note: gateway.note, markdown: gateway.markdown, audience: gateway.audience } })
    if (path === `/${ID}/restore`) delete gateway.note.deletedAt
    return route.fulfill({ json: { note: gateway.note } })
  })
  await page.routeWebSocket(/\/ws\/human-notes\//, (route) => {
    routes.push(route)
    connect(gateway, route)
  })
  return gateway
}

export { open, intoNotes }
