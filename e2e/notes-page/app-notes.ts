// A note with custom apps in it, for the note page's browser tests: the apps the gateway would list, and a block for one of them
// as another window would put it there.
import type { Page } from '@playwright/test'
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
