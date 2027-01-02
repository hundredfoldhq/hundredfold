// A note with custom apps in it, for the note page's browser tests: the apps the gateway would list, and a block for one of them
// as another window would put it there.
import type { Locator, Page } from '@playwright/test'
import * as Y from 'yjs'
import type { AppRow } from '../../packages/web/src/apps/types'
import { APP_BLOCK } from '../../packages/gateway-events/src/note-apps'
import type { Gateway } from './notes-page'

/** An app with a field and a link, which says what it hears. */
const SAMPLE = `import { React, AppLink, useAppPath } from '@hundredfold/app'
addEventListener('keydown', ({ key }) => top.postMessage({ says: 'heard ' + key }, '*'), true)
export const Page = () => React.createElement('div', { style: { padding: 12 } },
  React.createElement('p', null, 'At ' + useAppPath()), React.createElement('input', { 'aria-label': 'Field' }), React.createElement(AppLink, { to: '/later' }, 'Later'))
export default Page`

const row = (id: string, more: Partial<AppRow> = {}): AppRow => ({
  id, name: id === 'seed-box' ? 'Seed box' : id, enabled: true, status: 'ok', warnings: [], build: '1', icon: { svg: false }, hasPage: true, hasPanel: false,
  commands: [], functions: [], webhooks: [], background: { declared: false } as never, hasSettings: false, ...more,
})

/** The apps there are, instead of the gateway's. */
export async function serveApps(page: Page, apps: (Partial<AppRow> & { id: string })[] = [{ id: 'seed-box' }], source = SAMPLE): Promise<void> {
  await page.route('**/api/apps', (route) => route.fulfill({ json: apps.map(({ id, ...more }) => row(id, more)) }))
  await page.route('**/api/apps/*/client*', (route) => route.fulfill({ contentType: 'text/javascript', body: source }))
}

const mapOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('blocks')
const blocksOf = (gateway: Gateway) => mapOf(gateway.live.doc)
const isCard = (block: Y.Map<unknown>) => block.get('sys:flavour') === 'affine:note'
const childrenOf = (block: Y.Map<unknown>) => block.get('sys:children') as Y.Array<string>

/** Somebody else sets one value of a block. */
export function setProp(gateway: Gateway, id: string, name: string, value: unknown): void {
  gateway.live.change((doc) => void mapOf(doc).get(id)!.set(`prop:${name}`, value))
  gateway.run()
}

/** Somebody else removes a block. */
export function takeOut(gateway: Gateway, id: string): void {
  gateway.live.change((doc) => {
    const blocks = mapOf(doc)
    for (const block of blocks.values()) {
      const at = childrenOf(block).toArray().indexOf(id)
      if (at >= 0) childrenOf(block).delete(at)
    }
    blocks.delete(id)
  })
  gateway.run()
}

/** Puts an app at a place in the page, and returns its block's id. */
export function putApp(gateway: Gateway, props: Record<string, unknown> = {}, at = 1): string {
  const id = `app${Math.random().toString(36).slice(2, 10)}`
  const blocks = blocksOf(gateway)
  gateway.live.doc.transact(() => {
    const block = new Y.Map<unknown>()
    const all = { app: 'seed-box', path: '/', part: 'page', width: 0, height: 300, xywh: '[0,0,0,0]', index: 'a0', lockedBySelf: false, ...props }
    for (const [key, value] of Object.entries({ 'sys:id': id, 'sys:flavour': APP_BLOCK, 'sys:version': 1, 'sys:children': new Y.Array() })) block.set(key, value)
    for (const [key, value] of Object.entries(all)) block.set(`prop:${key}`, value)
    blocks.set(id, block)
    const card = [...blocks.values()].find(isCard)!
    childrenOf(card).insert(at, [id])
  })
  gateway.run()
  return id
}

/** Nothing is left on the page, and beside it is a card that is only on the canvas, as both are kept. */
export function emptyPage(gateway: Gateway): void {
  const blocks = blocksOf(gateway)
  gateway.live.doc.transact(() => {
    const [id, page] = [...blocks.entries()].find(([, block]) => isCard(block))!
    for (const child of childrenOf(page).toArray()) blocks.delete(child)
    childrenOf(page).delete(0, childrenOf(page).length)
    const canvas = new Y.Map<unknown>()
    for (const [key, value] of page.entries()) if (key !== 'sys:children') canvas.set(key, value instanceof Y.AbstractType ? value.clone() : value)
    for (const [key, value] of Object.entries({ 'sys:id': 'canvascard', 'sys:children': new Y.Array(), 'prop:displayMode': 'edgeless' })) canvas.set(key, value)
    blocks.set('canvascard', canvas)
    const root = [...blocks.values()].find((block) => childrenOf(block).toArray().includes(id))!
    childrenOf(root).push(['canvascard'])
  })
  gateway.run()
}

/** What is in the card that is only on the canvas. */
export const onCanvas = (gateway: Gateway): string[] => childrenOf(blocksOf(gateway).get('canvascard')!).toArray()

/** What the gateway's copy of the note holds of an app. */
export const kept = (gateway: Gateway, id: string) => blocksOf(gateway).get(id)?.toJSON() as Record<string, unknown> | undefined

/** The order of the page, by what each block is. */
export function order(gateway: Gateway): string[] {
  const blocks = blocksOf(gateway)
  const card = [...blocks.values()].find(isCard)!
  return childrenOf(card).toArray().map((id) => `${blocks.get(id)!.get('prop:app') ?? blocks.get(id)!.get('prop:text')}`)
}

/** Where each app on the page opens. */
export const places = (gateway: Gateway): unknown[] =>
  childrenOf([...blocksOf(gateway).values()].find(isCard)!).toArray().map((id) => blocksOf(gateway).get(id)!).filter((block) => block.get('sys:flavour') === APP_BLOCK).map((block) => block.get('prop:path'))

export interface Told {
  /** What the reader has pressed Start for, as the gateway keeps it. */
  starts: { app: string; path: string }[]
  /** How large each app in the text is. */
  apps?: { width: number; height: number }[]
  /** The gateway cannot keep a press. */
  fails?: boolean
}

/** What the note's details tell of its apps, and where a press on Start is kept. */
export async function keepStarts(page: Page, gateway: Gateway, told: Told): Promise<void> {
  await page.route(`**/api/human-notes/${gateway.note.id}`, (route) => route.request().method() === 'GET'
    ? route.fulfill({ json: { note: gateway.note, markdown: gateway.markdown, audience: gateway.audience, apps: told.apps ?? [], appStarts: told.starts } })
    : route.fallback())
  await page.route(`**/api/human-notes/${gateway.note.id}/app-starts`, (route) => {
    gateway.asked.push(`${route.request().method()} app-starts`)
    if (told.fails) return route.fulfill({ status: 503, json: { error: 'Try again' } })
    told.starts.push(route.request().postDataJSON())
    return route.fulfill({ status: 204 })
  })
}

/** Puts an app straight on the canvas, where an agent would, and returns its block's id. */
export function putAppOnCanvas(gateway: Gateway, [x, y, width, height]: readonly [number, number, number, number], props: Record<string, unknown> = {}): string {
  const id = `app${Math.random().toString(36).slice(2, 10)}`
  const values = { app: 'seed-box', path: '/', part: 'page', width: 0, height: 360, xywh: `[${x},${y},${width},${height}]`, index: 'a5', lockedBySelf: false, ...props }
  gateway.live.change((doc) => {
    const block = new Y.Map<unknown>()
    for (const [key, value] of Object.entries({ 'sys:id': id, 'sys:flavour': APP_BLOCK, 'sys:version': 1, 'sys:children': new Y.Array() })) block.set(key, value)
    for (const [key, value] of Object.entries(values)) block.set(`prop:${key}`, value)
    mapOf(doc).set(id, block)
    childrenOf(surfaceOf(doc)).push([id])
  })
  gateway.run()
  return id
}

const surfaceOf = (doc: Y.Doc) => [...mapOf(doc).values()].find((block) => block.get('sys:flavour') === 'affine:surface')!

/** The apps straight on the canvas, in the order they were put there. */
export const appsOnCanvas = (gateway: Gateway): string[] =>
  childrenOf(surfaceOf(gateway.live.doc)).toArray().filter((id) => mapOf(gateway.live.doc).get(id)?.get('sys:flavour') === APP_BLOCK)

/** Somebody else draws a shape. */
export function drawShape(gateway: Gateway, [x, y, width, height]: readonly [number, number, number, number], index = 'z9'): string {
  const id = `shape${Math.random().toString(36).slice(2, 8)}`
  gateway.live.change((doc) => {
    const elements = (surfaceOf(doc).get('prop:elements') as Y.Map<unknown>).get('value') as Y.Map<Y.Map<unknown>>
    const shape = new Y.Map<unknown>()
    const values = { id, type: 'shape', shapeType: 'rect', xywh: `[${x},${y},${width},${height}]`, index, seed: 1, rotate: 0, filled: true, fillColor: '#888888', strokeColor: '#444444', strokeWidth: 2, strokeStyle: 'solid', shapeStyle: 'General', radius: 0, roughness: 1.4, groupId: '' }
    for (const [key, value] of Object.entries(values)) shape.set(key, value)
    elements.set(id, shape)
  })
  gateway.run()
  return id
}

/** Somebody else draws an arrow from a thing on the canvas to a place. */
export function drawArrow(gateway: Gateway, from: string, to: readonly [number, number]): string {
  const id = `arrow${Math.random().toString(36).slice(2, 8)}`
  gateway.live.change((doc) => {
    const elements = (surfaceOf(doc).get('prop:elements') as Y.Map<unknown>).get('value') as Y.Map<Y.Map<unknown>>
    const arrow = new Y.Map<unknown>()
    const values = { id, type: 'connector', mode: 2, source: { id: from, position: [1, 0.5] }, target: { position: to }, index: 'z7', seed: 1, stroke: '#444444', strokeWidth: 2, strokeStyle: 'solid', frontEndpointStyle: 'None', rearEndpointStyle: 'Arrow', roughness: 1.4, rough: false }
    for (const [key, value] of Object.entries(values)) arrow.set(key, value)
    elements.set(id, arrow)
  })
  gateway.run()
  return id
}

/** Somebody else puts a card on the canvas. */
export function putCard(gateway: Gateway, [x, y, width, height]: readonly [number, number, number, number], index = 'z8'): string {
  const id = `card${Math.random().toString(36).slice(2, 8)}`
  gateway.live.change((doc) => {
    const blocks = mapOf(doc)
    const [pageId, page] = [...blocks.entries()].find(([, block]) => isCard(block))!
    const card = new Y.Map<unknown>()
    for (const [key, value] of page.entries()) if (key !== 'sys:children') card.set(key, value instanceof Y.AbstractType ? value.clone() : value)
    for (const [key, value] of Object.entries({ 'sys:id': id, 'sys:children': new Y.Array(), 'prop:displayMode': 'edgeless', 'prop:xywh': `[${x},${y},${width},${height}]`, 'prop:index': index })) card.set(key, value)
    blocks.set(id, card)
    childrenOf([...blocks.values()].find((block) => childrenOf(block).toArray().includes(pageId))!).push([id])
  })
  gateway.run()
  return id
}

export const box = async (at: Locator) => (await at.boundingBox())!

/** Goes there and moves a little more: a browser under test says what is held over only as the pointer moves. */
export async function carry(page: Page, to: { x: number; y: number }) {
  await page.mouse.move(to.x, to.y, { steps: 8 })
  for (const by of [1, 2, 0]) await page.mouse.move(to.x + by, to.y)
  await page.waitForTimeout(250)
}

/** Takes the item from the rail and holds it at a place. */
export async function hold(page: Page, item: Locator, to: { x: number; y: number }) {
  const from = await box(item)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 6, { steps: 3 })
  await carry(page, to)
}
