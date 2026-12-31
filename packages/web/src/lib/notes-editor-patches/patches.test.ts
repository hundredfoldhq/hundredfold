/**
 * The security fixes carried in `patches/` for the editor's packages. Each test fails without its patch.
 */
import { ParagraphBlockComponent } from '@blocksuite/affine/blocks/paragraph'
import { LinkPreview } from '@blocksuite/affine/components/link-preview'
import { AffineFootnoteNode } from '@blocksuite/affine/inlines/footnote'
import { ImageProxyService } from '@blocksuite/affine/shared/adapters'
import { LinkPreviewService } from '@blocksuite/affine/shared/services'
import { normalizeUrl } from '@blocksuite/affine/shared/utils'
import { render } from 'lit'
import { createRequire } from 'node:module'
import path from 'node:path'
import postcss from 'postcss'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** An editor element built without an editor. The class is subclassed so that each test can register its own tag. */
function make<T extends HTMLElement>(tag: string, Base: unknown, members: Record<string, unknown> = {}): T {
  class Probe extends (Base as new () => HTMLElement) {}
  for (const [name, value] of Object.entries(members)) {
    Object.defineProperty(Probe.prototype, name, { get: () => value, set: () => {}, configurable: true })
  }
  customElements.define(tag, Probe)
  return new Probe() as unknown as T
}

const HOSTILE = ['javascript:alert(document.cookie)', 'JAVASCRIPT:alert(1)', ' data:text/html,<script>alert(1)</script>']

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('link schemes', () => {
  it('turns an address that runs script into no address, and keeps a web address', () => {
    for (const url of HOSTILE) expect(normalizeUrl(url)).toBe('')
    expect(normalizeUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(normalizeUrl('example.com')).toBe('https://example.com')
    expect(normalizeUrl('mailto:someone@example.com')).toBe('mailto:someone@example.com')
  })

  it('does not open such an address from a bookmark card, and gives a web page no way back', async () => {
    // The card is left out of the build, so it is read from its own file, past the stand-in for the package.
    const bookmark = createRequire(createRequire(import.meta.url).resolve('@blocksuite/affine/blocks/bookmark'))
    const file = path.join(path.dirname(bookmark.resolve('@blocksuite/affine-block-bookmark')), 'bookmark-block.ts')
    const { BookmarkBlockComponent } = await import(/* @vite-ignore */ file)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const props = { url: HOSTILE[0]! }
    const card = make<HTMLElement & { open(): void }>('probe-bookmark', BookmarkBlockComponent, { model: { props } })
    card.open()
    expect(open).not.toHaveBeenCalled()
    props.url = 'https://example.com/a'
    card.open()
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  })

  it('does not link such an address in a link preview', async () => {
    const preview = make<HTMLElement & { url: string; updateComplete: Promise<unknown> }>('probe-link-preview', LinkPreview)
    preview.url = HOSTILE[0]!
    document.body.append(preview)
    await preview.updateComplete
    expect(preview.shadowRoot?.querySelector('a') ?? preview.querySelector('a')).toBeNull()
    preview.url = 'https://example.com/a'
    await preview.updateComplete
    const link = preview.shadowRoot?.querySelector('a') ?? preview.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://example.com/a')
  })

  it('does not open such an address from a footnote', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const note = make<HTMLElement & { _handleUrlReference(url: string): void }>('probe-footnote', AffineFootnoteNode)
    note._handleUrlReference(HOSTILE[0]!)
    expect(open).not.toHaveBeenCalled()
    note._handleUrlReference('https://example.com/a')
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  })
})

describe('a collapsed heading', () => {
  /** What a heading that covers the block `id` puts on the page. */
  function folded(tag: string, id: string): HTMLElement {
    const heading = make<HTMLElement & { renderBlock(): unknown }>(tag, ParagraphBlockComponent, {
      model: {
        id: 'h',
        props: { type: 'h1', type$: { value: 'h1' }, collapsed: true, text: { yText: undefined } },
      },
      store: { readonly: false, history: {} },
      std: { getOptional: () => undefined },
      host: {},
      widgets: {},
      collapsedSiblings: [{ id }],
      topContenteditableElement: null,
      attributesSchema: undefined,
      attributeRenderer: undefined,
      inlineManager: undefined,
      embedChecker: undefined,
      inEdgelessText: true,
      hasCitationSiblings: false,
      renderChildren: () => '',
    })
    const out = document.createElement('div')
    render(heading.renderBlock() as never, out)
    return out
  }

  /** Every property set by the stylesheets in `out`. */
  function declared(out: HTMLElement): string[] {
    const set: string[] = []
    for (const style of out.querySelectorAll('style')) postcss.parse(style.textContent!).walkDecls((one) => void set.push(one.prop))
    return set
  }

  it('does not turn a block id holding markup into elements, and still hides the block', () => {
    const out = folded('probe-paragraph-markup', 'x<img src=nowhere onerror=alert(1)>')
    expect(out.querySelector('img')).toBeNull()
    // The held build writes whatever it is handed as text, so it is here that the package's own insertion would show.
    expect(declared(out)).toContain('display')
  })

  it('keeps a block id inside its selector', () => {
    const set = declared(folded('probe-paragraph-rule', 'x"] , .human-note { background-image: url(https://other.example/p) } [data-z="'))
    expect(set).toContain('display')
    expect(set).not.toContain('background-image')
  })
})

describe("the editor's defaults", () => {
  it('name no proxy for a picture and ask nobody for a link preview', async () => {
    const fetch = vi.spyOn(window, 'fetch').mockResolvedValue(new Response('{}'))
    const proxy = new (ImageProxyService as never as new (store: unknown) => ImageProxyService)({})
    expect(proxy.buildUrl('https://example.com/a.png')).toBe('https://example.com/a.png')
    const cache = { get: () => undefined, set: () => {}, getPendingRequest: () => undefined, setPendingRequest: () => {}, deletePendingRequest: () => {} }
    const previews = new LinkPreviewService(cache as never)
    expect(await previews.query('https://example.com/a')).toEqual({})
    expect(await previews.query('https://x.com/someone/status/1')).toEqual({})
    expect(fetch).not.toHaveBeenCalled()
  })
})
