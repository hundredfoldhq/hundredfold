import type { AppRow } from '../types'

/** An app row as the gateway lists it, with only what a test names changed. */
export function appRow(id: string, over: Partial<AppRow> = {}): AppRow {
  return {
    id,
    name: id,
    enabled: true,
    status: 'ok',
    warnings: [],
    build: `${id}-build-1`,
    icon: { svg: false },
    hasPage: true,
    hasPanel: false,
    commands: [],
    functions: [],
    webhooks: [],
    background: null,
    hasSettings: false,
    ...over,
  }
}

/** jsdom loads no images: this one draws whatever ends as an SVG document does, and errors on the rest. */
export class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 24
  naturalHeight = 24
  set src(url: string) {
    const drawable = decodeURIComponent(url).trimEnd().endsWith('</svg>')
    queueMicrotask(() => (drawable ? this.onload : this.onerror)?.())
  }
}
