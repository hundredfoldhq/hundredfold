import { gatewayFileRef, type GatewayFileRef } from '@/lib/gateway-file'

/**
 * A file the gateway holds (a picture a tool call returned, a Todo attachment, a published file) opened as a tab
 * beside a chat. The split layout holds tabs as plain strings, so a view tab is an id in its own namespace: `view:`
 * followed by the file's gateway address and its name. A session id never carries the prefix, so the kinds cannot
 * collide. The tab names a registered file by its address and nothing else; the address is re-checked every time an
 * id is read (a layout is persisted, so an id is not trusted), through the one recogniser the viewer route uses.
 *
 * Layouts stored before the viewer took any file hold picture tabs as `image:<same body>`. Those ids still parse and
 * open, as view tabs.
 */
export type ViewTabRef = GatewayFileRef

const VIEW_TAB_PREFIX = 'view:'
const LEGACY_IMAGE_TAB_PREFIX = 'image:'

export function isViewTabId(tabId: string): boolean {
  return tabId.startsWith(VIEW_TAB_PREFIX) || tabId.startsWith(LEGACY_IMAGE_TAB_PREFIX)
}

export function viewTabId({ url, name }: ViewTabRef): string {
  return `${VIEW_TAB_PREFIX}${new URLSearchParams({ url, name }).toString()}`
}

export function parseViewTabId(tabId: string): ViewTabRef | null {
  const legacy = tabId.startsWith(LEGACY_IMAGE_TAB_PREFIX)
  if (!legacy && !tabId.startsWith(VIEW_TAB_PREFIX)) return null
  const params = new URLSearchParams(tabId.slice(legacy ? LEGACY_IMAGE_TAB_PREFIX.length : VIEW_TAB_PREFIX.length))
  const url = params.get('url')
  if (!url) return null
  return gatewayFileRef(url, params.get('name') || (legacy ? 'Image' : undefined), legacy ? 'image/*' : undefined)
}

/** A `view:` or `image:` id that names no file the viewer accepts: nothing a stored layout should keep. */
export function isMalformedViewTabId(tabId: string): boolean {
  return isViewTabId(tabId) && parseViewTabId(tabId) === null
}

/** What a view tab is called in a strip: the file's name. */
export function viewTabTitle({ name }: Pick<ViewTabRef, 'name'>): string {
  return name
}
