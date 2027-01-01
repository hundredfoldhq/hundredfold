/**
 * Stands in for the dashboard of an installed app, for e2e/app-frame: a field to type in, beside custom apps in their own
 * frames. vite.app-frame-test.config.ts builds it.
 */
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'
import { createAppFrame } from '../create-frame'
import './frame-page'

const transport: Partial<GatewayTransport> = {
  profile: { id: 'test', origin: 'http://gateway.invalid' } as GatewayTransport['profile'],
  httpUrl: (path: string) => `http://gateway.invalid${path}`,
  request: async () => new Response('{}'),
}
installGatewayTransport(transport as GatewayTransport)

const said: string[] = []
const frames = new Map<string, HTMLIFrameElement>()

for (const box of document.querySelectorAll<HTMLElement>('[data-app]')) {
  const name = box.dataset.app!
  const { element } = createAppFrame(
    box,
    {
      appId: name,
      name,
      source: document.getElementById(`source-${name}`)!.textContent!,
      task: { kind: 'view', part: 'page', path: '/' },
      onLoaded: () => said.push(`${name} loaded`),
      onStopped: (reason) => said.push(`${name} stopped: ${reason}`),
    },
    name,
  )
  frames.set(name, element)
}

window.addEventListener('message', (event) => {
  if (typeof event.data?.says === 'string') said.push(event.data.says)
})

window.addEventListener('keydown', (event) => said.push(`dashboard heard ${event.key}`), true)

/** In a browser the app's page is in the frame's own. */
const pageOf = (frame: HTMLIFrameElement | undefined) => (frame?.srcdoc ? frame.contentDocument?.querySelector('iframe') : frame)

window.framePage = { said, tell: (name, message) => pageOf(frames.get(name))?.contentWindow?.postMessage(message, '*') }
