/**
 * Stands in for the dashboard, in an installed app or in a browser, for e2e/app-frame: a field to type in, beside custom apps in
 * their own frames. One in a box with `data-note` stands as it would in a note. vite.app-frame-test.config.ts builds it.
 */
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'
import { registerHostNavigator, registerHostNotificationSink } from '../../sdk/host-bridge'
import { createAppFrame } from '../create-frame'
import './frame-page'

const transport: Partial<GatewayTransport> = {
  profile: { id: 'test', origin: 'http://gateway.invalid' } as GatewayTransport['profile'],
  httpUrl: (path: string) => `http://gateway.invalid${path}`,
  request: async () => new Response('{}'),
}
installGatewayTransport(transport as GatewayTransport)

const said: string[] = []
registerHostNavigator((path) => void said.push(`dashboard went to ${path}`))
registerHostNotificationSink((notice) => void said.push(`notice: ${notice.title}`))
const frames = new Map<string, HTMLIFrameElement>()

for (const box of document.querySelectorAll<HTMLElement>('[data-app]')) {
  const name = box.dataset.app!
  const mounted = createAppFrame(
    box,
    {
      appId: name,
      name,
      source: document.getElementById(`source-${name}`)!.textContent!,
      task: { kind: 'view', part: 'page', path: '/' },
      guest: 'note' in box.dataset ? {
        moved: (path) => {
          said.push(`${name} moved to ${path}`)
          mounted.setPath(path)
        },
        pressed: () => said.push(`${name} pressed`),
        using: (inUse) => said.push(`${name} ${inUse ? 'in use' : 'not in use'}`),
        left: () => {
          said.push(`${name} left`)
          document.querySelector('textarea')?.focus()
        },
        stopped: () => undefined,
      } : undefined,
      onLoaded: () => said.push(`${name} loaded`),
      onStopped: (reason) => said.push(`${name} stopped: ${reason}`),
    },
    name,
  )
  frames.set(name, mounted.element)
}

window.addEventListener('message', (event) => {
  if (typeof event.data?.says === 'string') said.push(event.data.says)
})

window.addEventListener('keydown', (event) => said.push(`dashboard heard ${event.key}`), true)

/** In a browser the app's page is in the frame's own. */
const pageOf = (frame: HTMLIFrameElement | undefined) => (frame?.srcdoc ? frame.contentDocument?.querySelector('iframe') : frame)

window.framePage = { said, give: (name) => frames.get(name)?.focus(), tell: (name, message) => pageOf(frames.get(name))?.contentWindow?.postMessage(message, '*') }
