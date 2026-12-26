/**
 * An app's own `assets/` files. The frame has no network, so an element that names one is given a copy the dashboard
 * read. Only an element's `src` or `poster` is carried: not a CSS `url()`, a font or `new Audio()`.
 */
import type { FrameLink } from './link'

const ATTRIBUTES = ['src', 'poster']

export function showAssets(link: Pick<FrameLink, 'request'>, appId: string): () => void {
  const prefix = `/api/apps/${appId}/assets/`
  const copies = new Map<string, Promise<string>>()

  function copyOf(path: string): Promise<string> {
    let copy = copies.get(path)
    if (!copy) copies.set(path, (copy = link.request({ type: 'asset', path: path.slice(prefix.length) }).then((file) => URL.createObjectURL(file as Blob))))
    return copy
  }

  function show(element: Element): void {
    for (const name of ATTRIBUTES) {
      const path = element.getAttribute(name)
      if (!path?.startsWith(prefix)) continue
      copyOf(path).then(
        (url) => {
          // The app may have given it another meanwhile.
          if (element.getAttribute(name) !== path) return
          element.setAttribute(name, url)
          if (element.parentElement instanceof HTMLMediaElement) element.parentElement.load()
        },
        () => undefined,
      )
    }
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') show(record.target as Element)
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        show(node)
        node.querySelectorAll('[src], [poster]').forEach(show)
      }
    }
  })
  observer.observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ATTRIBUTES })
  return () => observer.disconnect()
}
