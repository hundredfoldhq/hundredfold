/**
 * A picture the gateway holds (one a tool call returned, one attached to a message) opened as a tab beside
 * a chat. The split layout holds tabs as plain strings, so an image tab is an id in its own namespace:
 * `image:` followed by the picture's gateway file address and its name. A session id never carries the
 * prefix, so the kinds cannot collide. The tab names a registered file by its address and nothing else, so
 * it never reads a path.
 */
export interface ImageTabRef {
  /** The gateway file address, `/api/files/<id>`. */
  url: string
  name: string
}

const IMAGE_TAB_PREFIX = 'image:'
const FILE_ADDRESS = /^\/api\/files\/[^/?#]+$/

/** Whether `url` is an address an image tab can show: a registered gateway file, by id. */
export function isImageTabUrl(url: string): boolean {
  return FILE_ADDRESS.test(url)
}

export function isImageTabId(tabId: string): boolean {
  return tabId.startsWith(IMAGE_TAB_PREFIX)
}

export function imageTabId({ url, name }: ImageTabRef): string {
  return `${IMAGE_TAB_PREFIX}${new URLSearchParams({ url, name }).toString()}`
}

export function parseImageTabId(tabId: string): ImageTabRef | null {
  if (!isImageTabId(tabId)) return null
  const params = new URLSearchParams(tabId.slice(IMAGE_TAB_PREFIX.length))
  const url = params.get('url')
  if (!url || !isImageTabUrl(url)) return null
  return { url, name: params.get('name') || 'Image' }
}

/** What an image tab is called in a strip: the picture's name. */
export function imageTabTitle({ name }: Pick<ImageTabRef, 'name'>): string {
  return name
}
