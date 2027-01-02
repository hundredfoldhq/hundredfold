/** An app on the canvas of a note, in the editor's own store: pasted there, and dragged out of a card and back. */
import type { BlockStdScope } from '@blocksuite/affine/std'
import type { BlockSnapshot, SliceSnapshot, Store } from '@blocksuite/affine/store'
import { APP_BLOCK } from '@hundredfold/gateway-events'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { storeExtensions } from '../extensions'
import { openWorkspace } from '../workspace'
import { AppPaste, appsByHandle } from './canvas-put'
import { plainAppsOnly } from './text'

let doc: Y.Doc
let opened: ReturnType<typeof openWorkspace>
let store: Store
let page: string
let surface: string

beforeEach(() => {
  doc = new Y.Doc()
  opened = openWorkspace(doc, storeExtensions)
  store = opened.store
  page = store.addBlock('affine:page')
  surface = store.addBlock('affine:surface' as never, {}, page)
})

afterEach(() => {
  opened.close()
  doc.destroy()
})

const model = (id: string) => store.getBlock(id)!.model
const under = (id: string) => model(id).children.map((child) => child.id)
const kept = (id: string) => doc.getMap<Y.Map<unknown>>('blocks').get(id)!.toJSON() as Record<string, unknown>

/** As much of the editor as is asked here, with a handle that only notes what it is given. */
function editor() {
  const passed: string[][] = []
  const chosen: string[][] = []
  const handle = {
    async _dropToModel(what: SliceSnapshot, _parent: string, _index?: number): Promise<unknown> {
      passed.push(what.content.map(({ id }) => id))
      return { content: what.content.map(({ id, flavour }) => ({ id, flavour })) }
    },
  }
  const std = {
    store,
    get: () => ({ surface: model(surface), layer: { generateIndex: () => 'a9' }, selection: { set: ({ elements }: { elements: string[] }) => void chosen.push(elements) } }),
    view: { getBlock: () => null, getWidget: () => ({ _dragEventWatcher: handle }), viewUpdated: { subscribe: () => ({ unsubscribe() {} }) } },
  } as unknown as BlockStdScope
  return { std, handle, passed, chosen }
}

const snapshot = (props: Record<string, unknown>, id = 'copied', flavour: string = APP_BLOCK): BlockSnapshot =>
  ({ type: 'block', id, flavour, props: { app: 'seed-box', path: '/', part: 'page', width: 0, height: 360, xywh: '[10,20,480,360]', index: 'a1', ...props }, children: [] })

describe('an app pasted on the canvas', () => {
  const paste = (props: Record<string, unknown>) => new AppPaste(editor().std).createBlock(snapshot(props))

  it('is the same app where it is put, within the limits of size, and holds nothing else', () => {
    const made = paste({ path: '/trays', part: 'panel', style: 'vertical', xywh: '[10.4,20,90,9000]' })!
    expect(under(surface)).toEqual([made])
    expect(kept(made)).toMatchObject({ 'prop:app': 'seed-box', 'prop:path': '/trays', 'prop:part': 'panel', 'prop:xywh': '[10,20,240,2400]' })
    expect(Object.keys(kept(made))).not.toContain('prop:style')
  })

  it('is left out where it is not plain, or the note can only be read', () => {
    expect([paste({ app: '../other' }), paste({ path: '/a?b' }), paste({ part: 'both' }), paste({ xywh: '["a",2,3,4]' })]).toEqual([null, null, null, null])
    store.readonly = true
    expect(paste({})).toBeNull()
    store.readonly = false
    expect(under(surface)).toEqual([])
  })

  it('is as large as a new one where the copy does not say how large, and is left out where it does not say where', () => {
    const made = ['[1,2]', '[1,2,null,"x"]'].map((xywh) => paste({ xywh })!)
    expect(made.map((id) => kept(id)['prop:xywh'])).toEqual(['[1,2,480,360]', '[1,2,480,360]'])
    expect(['', 'x', '[]', '[,2,3,4]', '[1e999,2,3,4]', null].map((xywh) => paste({ xywh }))).toEqual([null, null, null, null, null, null])
  })

  it('is left out of a card that is pasted, which keeps the rest', () => {
    const card = { ...snapshot({}, 'card', 'affine:note'), children: [snapshot({ app: '../other' }, 'bad'), snapshot({}, 'good'), { ...snapshot({}, 'words', 'affine:paragraph'), children: [snapshot({ path: '//' }, 'deep')] }] }
    let hear: (payload: unknown) => void = () => {}
    plainAppsOnly({ slots: { beforeImport: { subscribe: (listener: typeof hear) => { hear = listener } } } } as never)
    hear({ type: 'block', snapshot: card })
    expect(card.children.map(({ id }) => id)).toEqual(['good', 'words'])
    expect(card.children[1]!.children).toEqual([])
  })
})

describe('an app dragged by its handle', () => {
  const setup = () => {
    const card = store.addBlock('affine:note', {}, page)
    const words = store.addBlock('affine:paragraph', {}, card)
    const app = store.addBlock(APP_BLOCK as never, { app: 'seed-box', path: '/trays', part: 'panel', width: 400, height: 300 } as never, card)
    return { card, words, app, ...editor() }
  }
  const slice = (...content: BlockSnapshot[]) => ({ type: 'slice', content }) as unknown as SliceSnapshot
  const at = (id: string, xywh: string) => snapshot({ app: 'seed-box', path: '/trays', part: 'panel', width: 400, height: 300, xywh }, id)

  it('goes on to the canvas as large as it was, and back with nothing of the canvas left, each one step to undo', async () => {
    const { card, words, app, std, handle, passed } = setup()
    const stop = appsByHandle(std)
    store.captureSync()
    await handle._dropToModel(slice({ ...at(app, '[70,80,364,390]'), props: { ...at(app, '[70,80,364,390]').props, style: 'vertical' } }), surface)
    expect([under(card), under(surface)]).toEqual([[words], [app]])
    expect(kept(app)).toMatchObject({ 'prop:path': '/trays', 'prop:part': 'panel', 'prop:xywh': '[70,80,400,300]' })
    expect(Object.keys(kept(app))).not.toContain('prop:style')
    store.undo()
    expect([under(card), under(surface), kept(app)['prop:xywh']]).toEqual([[words, app], [], '[0,0,0,0]'])
    store.redo()
    store.captureSync()
    await handle._dropToModel(slice(at(app, '[70,80,400,300]')), card, 0)
    expect([under(card), under(surface), kept(app)['prop:xywh']]).toEqual([[app, words], [], '[0,0,0,0]'])
    store.undo()
    expect([under(card), under(surface), kept(app)['prop:xywh']]).toEqual([[words], [app], '[70,80,400,300]'])
    expect(passed).toEqual([])
    stop()
  })

  it('stands below the one let go with it, and both are selected', async () => {
    const { card, app, std, handle, chosen } = setup()
    const other = store.addBlock(APP_BLOCK as never, { app: 'rain-log', path: '/', part: 'page', width: 300, height: 200 } as never, card)
    appsByHandle(std)
    await handle._dropToModel(slice(at(app, '[70,80,1,1]'), { ...at(other, '[70,80,1,1]'), props: { ...at(other, '[70,80,1,1]').props, width: 300, height: 200 } }), surface)
    expect([app, other].map((id) => kept(id)['prop:xywh'])).toEqual(['[70,80,400,300]', '[70,400,300,200]'])
    expect(chosen).toEqual([[app, other]])
  })

  it('leaves what is dragged with it to the editor, below it and in the order it asked', async () => {
    const { card, app, std, handle, passed } = setup()
    appsByHandle(std)
    const picture = snapshot({ xywh: '[70,80,200,100]' }, 'picture', 'affine:image')
    const put = await handle._dropToModel(slice(at(app, '[70,80,364,390]'), picture), surface) as { content: { id: string }[] }
    expect(passed).toEqual([['picture']])
    expect(put.content.map(({ id }) => id)).toEqual(['', 'picture'])
    expect(under(surface)).toEqual([app])
    expect([kept(app)['prop:xywh'], picture.props.xywh]).toEqual(['[70,80,400,300]', '[70,400,200,100]'])
    // Words and an app together go into a new card, and the app goes with them as the editor moves them.
    await handle._dropToModel(slice(at(app, '[0,0,0,0]'), snapshot({}, 'line', 'affine:paragraph')), card)
    expect(passed.at(-1)).toEqual([app, 'line'])
  })

  it('out of another note is that app and nothing more, and is left out where it is not plain', async () => {
    const { card, words, app, std, handle } = setup()
    appsByHandle(std)
    await handle._dropToModel(slice(at('elsewhere', '[5,6,364,390]'), snapshot({ app: '../other', xywh: '[5,6,7,8]' }, 'bad')), surface)
    expect(under(surface).map((id) => kept(id)['prop:xywh'])).toEqual(['[5,6,400,300]'])
    await handle._dropToModel(slice(at('elsewhere', '[0,0,0,0]')), card, 1)
    expect(under(card)).toEqual([words, expect.any(String), app])
  })
})
