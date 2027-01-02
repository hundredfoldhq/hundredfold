/**
 * Every way of removing or copying on the canvas, against every way the card that holds the page can stand there.
 * After each: the note's words are on the page once, no arrow or frame names something that is not there, and one undo
 * puts everything back as it was.
 */
import { expect, test, type Page } from '@playwright/test'

const WORDS = 'The note’s own words'
type Scene = 'alone' | 'joined' | 'framed' | 'twice framed' | 'everything'
type Made = { card: string; frame?: string }

/** Only what these tests call on the editor, reached through its own elements. */
type Editor = Element & { std: { store: any } }
type Root = Element & { gfx: any }

/** Puts the scene on an empty note and gives back what is chosen in it. */
const build = (page: Page, scene: Scene): Promise<Made> =>
  page.evaluate(([name, words]) => {
    const { store } = (document.querySelector('editor-host') as Editor).std
    const surface = store.getModelsByFlavour('affine:surface')[0]
    const card = store.getModelsByFlavour('affine:note')[0]
    store.updateBlock(card, { xywh: '[0,0,400,90]' })
    card.children[0].props.text.insert(words!, 0)
    const shape = surface.addElement({ type: 'shape', shapeType: 'rect', xywh: '[520,220,100,80]' })
    const joined = () => surface.addElement({ type: 'connector', source: { id: card.id, position: [1, 0.5] }, target: { id: shape, position: [0, 0.5] } })
    const framed = (xywh: string, inside: unknown) => {
      const frame = store.getModelById(store.addBlock('affine:frame', { xywh, index: 'Zz' }, surface.id))
      frame.addChild(inside)
      return frame
    }
    if (name === 'joined' || name === 'everything') joined()
    let frame
    if (name === 'framed') frame = framed('[-30,-50,470,180]', card)
    if (name === 'twice framed' || name === 'everything') frame = framed('[-60,-90,540,260]', framed('[-30,-50,470,180]', card))
    store.captureSync()
    return { card: card.id as string, frame: frame?.id as string | undefined }
  }, [scene, WORDS])

const stored = (page: Page) => page.evaluate(() => (document.querySelector('editor-host') as Editor).std.store.spaceDoc.getMap('blocks').toJSON() as object)

/** How often the page says the words, and whatever is named and not there. */
const read = (page: Page) =>
  page.evaluate((words) => {
    const { store } = (document.querySelector('editor-host') as Editor).std
    const surface = store.getModelsByFlavour('affine:surface')[0]
    const said = store.getModelsByFlavour('affine:note')
      .filter((card: any) => card.props.displayMode !== 'edgeless')
      .flatMap((card: any) => card.children)
      .filter((line: any) => line.text?.toString().includes(words)).length
    const there = new Set([...surface.elementModels.map((one: any) => one.id), ...store.getModelsByFlavour('affine:note').map((one: any) => one.id), ...store.getModelsByFlavour('affine:frame').map((one: any) => one.id)])
    const named = [
      ...surface.elementModels.filter((one: any) => one.type === 'connector').flatMap((one: any) => [one.source.id, one.target.id]),
      ...store.getModelsByFlavour('affine:frame').flatMap((one: any) => Object.keys(one.props.childElementIds ?? {})),
    ]
    return { said, missing: named.filter((id) => id && !there.has(id)) }
  }, WORDS)

/** How many there are of each kind of thing. */
const counted = (page: Page) =>
  page.evaluate(() => {
    const { store } = (document.querySelector('editor-host') as Editor).std
    const kinds = [...store.getModelsByFlavour('affine:surface')[0].elementModels.map((one: any) => one.type), ...['affine:note', 'affine:frame'].flatMap((flavour) => store.getModelsByFlavour(flavour).map(() => flavour))]
    return kinds.sort()
  })

const settled = (page: Page) => page.waitForTimeout(250)

async function choose(page: Page, ids: string[] | 'all') {
  await page.mouse.click(8, 500)
  if (ids === 'all') await page.keyboard.press('ControlOrMeta+a')
  else await page.evaluate((chosen) => (document.querySelector('affine-edgeless-root') as Root).gfx.selection.set({ elements: chosen, editing: false }), ids)
  await settled(page)
}

async function fromMenu(page: Page, item: string) {
  const bar = page.locator('editor-toolbar').filter({ visible: true })
  await bar.getByRole('button', { name: 'More' }).click()
  await page.locator('editor-menu-action').filter({ hasText: item }).click()
}

async function rubOut(page: Page, ids: string[] | 'all') {
  await page.mouse.click(8, 500)
  await page.keyboard.press('e')
  // Across the middle of each thing it is meant to take.
  const over = await page.evaluate((chosen) => {
    const { gfx } = document.querySelector('affine-edgeless-root') as Root
    // In the order asked for, which is the order the stroke comes to them.
    const things = chosen === 'all' ? gfx.gfxElements : chosen.map((id) => gfx.gfxElements.find((one: any) => one.id === id))
    const left = document.querySelector('.affine-edgeless-viewport')!.getBoundingClientRect()
    return things.map((one: any) => {
      const [x, y, w, h] = JSON.parse(one.xywh)
      // Within it, clear of any arrow joined to its sides.
      const [fromX, atY] = gfx.viewport.toViewCoord(x + w / 4, y + h / 2)
      const [toX] = gfx.viewport.toViewCoord(x + (3 * w) / 4, y + h / 2)
      return { fromX: fromX + left.x, toX: toX + left.x, y: atY + left.y }
    })
  }, ids)
  // One stroke through them all, which is one step to undo.
  if (!over.length) return
  await page.mouse.move(over[0]!.fromX, over[0]!.y)
  await page.mouse.down()
  for (const { fromX, toX, y } of over) {
    await page.mouse.move(fromX, y, { steps: 6 })
    await page.mouse.move(toX, y, { steps: 6 })
  }
  await page.mouse.up()
  await page.keyboard.press('v')
}

const paste = async (page: Page) => {
  await page.evaluate(() => (document.querySelector('editor-host') as Editor).std.store.captureSync())
  await page.mouse.move(700, 560)
  await page.keyboard.press('ControlOrMeta+v')
}

interface Way {
  name: string
  run(page: Page, chosen: string[] | 'all', made: Made): Promise<unknown>
  pastes?: boolean
}

const WAYS: Way[] = [
  { name: 'the Delete key', run: async (page, chosen) => { await choose(page, chosen); await page.keyboard.press('Delete') } },
  { name: 'Delete in the menu', run: async (page, chosen) => { await choose(page, chosen); await fromMenu(page, 'Delete') } },
  { name: 'the eraser', run: rubOut },
  { name: 'Cut and Paste', pastes: true, run: async (page, chosen) => { await choose(page, chosen); await page.keyboard.press('ControlOrMeta+x') } },
  { name: 'Copy and Paste', pastes: true, run: async (page, chosen) => { await choose(page, chosen); await page.keyboard.press('ControlOrMeta+c') } },
  { name: 'Duplicate', run: async (page, chosen) => { await choose(page, chosen); await fromMenu(page, 'Duplicate') } },
  { name: 'removing its frame', run: async (page, _, made) => { if (made.frame) { await choose(page, [made.frame]); await page.keyboard.press('Delete') } } },
]

const sound = async (page: Page, when: string) => expect.soft(await read(page), when).toEqual({ said: 1, missing: [] })

async function undone(page: Page, to: object, when: string) {
  await page.evaluate(() => (document.querySelector('editor-host') as Editor).std.store.undo())
  await settled(page)
  expect.soft(await stored(page), `${when}: one undo puts it back`).toEqual(to)
}

for (const scene of ['alone', 'joined', 'framed', 'twice framed', 'everything'] as const) {
  test(`the page’s card, ${scene}, through every way of removing and copying`, async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'The rule is the same in every engine, and only this one gives a test its clipboard')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto('/dev/notes-editor.html?empty=1&mode=canvas')
    await expect(page.locator('affine-edgeless-note')).toBeVisible()
    const made = await build(page, scene)
    await page.evaluate(() => (document.querySelector('affine-edgeless-root') as Root).gfx.fitToScreen({ smooth: false, padding: [80, 80, 80, 80] }))
    await settled(page)
    const chosen = scene === 'everything' ? ('all' as const) : [made.card]
    for (const way of WAYS) {
      const when = `${scene}, ${way.name}`
      const before = await stored(page)
      const things = await counted(page)
      await way.run(page, chosen, made)
      await page.waitForTimeout(500)
      await sound(page, when)
      const after = await stored(page)
      // That each way did something, where there is something for it to do.
      const acts = way.name === 'Duplicate' || (way.name === 'removing its frame' ? !!made.frame : scene === 'everything' && way.name !== 'Copy and Paste')
      if (acts) expect.soft(after, `${when}: something changed`).not.toEqual(before)
      // The page's card alone is chosen, so there is nothing to take: it stays, and so does an arrow joined to it.
      else if (scene !== 'everything' && way.name !== 'removing its frame') expect.soft(await counted(page), `${when}: nothing taken`).toEqual(things)
      if (way.pastes) {
        await paste(page)
        await page.waitForTimeout(500)
        await sound(page, `${when}, pasted`)
        const pasted = await stored(page)
        // Nothing twice over: a cut comes back as it was, the page's card having stayed.
        if (way.name === 'Cut and Paste') expect.soft(await counted(page), `${when}: what was there`).toEqual(things)
        if (way.name === 'Copy and Paste' || scene === 'everything') expect.soft(pasted, `${when}: something was pasted`).not.toEqual(after)
        if (JSON.stringify(pasted) !== JSON.stringify(after)) await undone(page, after, `${when}, pasted`)
      }
      if (JSON.stringify(after) !== JSON.stringify(before)) await undone(page, before, when)
    }
    expect(errors).toEqual([])
  })
}

/** What each arrow is joined to, by the kind of thing: nothing where that end is free. */
const joins = (page: Page) =>
  page.evaluate(() => {
    const { store } = (document.querySelector('editor-host') as Editor).std
    const surface = store.getModelsByFlavour('affine:surface')[0]
    const kind = (id: string) => (id ? (store.getModelById(id)?.props.displayMode ?? surface.getElementById(id)?.type) : null)
    return surface.elementModels.filter((one: any) => one.type === 'connector').map((one: any) => [kind(one.source.id), kind(one.target.id)])
  })

test('an arrow out of a frame stays with the card, and a copy’s arrow is joined to the copy', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only this engine gives a test its clipboard')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/dev/notes-editor.html?empty=1&mode=canvas')
  await expect(page.locator('affine-edgeless-note')).toBeVisible()
  const made = await build(page, 'joined')
  const frame = await page.evaluate((card) => {
    const { store } = (document.querySelector('editor-host') as Editor).std
    const surface = store.getModelsByFlavour('affine:surface')[0]
    const id = store.addBlock('affine:frame', { xywh: '[-30,-50,470,180]', index: 'Zz' }, surface.id)
    store.getModelById(id).addChild(store.getModelById(card))
    store.captureSync()
    return id as string
  }, made.card)
  await page.evaluate(() => (document.querySelector('affine-edgeless-root') as Root).gfx.fitToScreen({ smooth: false, padding: [80, 80, 80, 80] }))
  await settled(page)
  const before = await stored(page)
  for (const key of ['Delete', 'ControlOrMeta+x']) {
    await choose(page, [frame])
    await page.keyboard.press(key)
    await page.waitForTimeout(500)
    // Both its ends are still there, and it was not chosen.
    expect(await joins(page), key).toEqual([['both', 'shape']])
    await undone(page, before, key)
  }
  await choose(page, 'all')
  await page.keyboard.press('ControlOrMeta+c')
  await page.waitForTimeout(500)
  await paste(page)
  await page.waitForTimeout(500)
  expect(await joins(page)).toEqual([['both', 'shape'], ['edgeless', 'shape']])
})

for (const first of ['card', 'arrow'] as const) {
  test(`one eraser stroke, the ${first} first, across the card and its arrow takes the arrow and leaves the card whole`, async ({ page }) => {
    await page.goto('/dev/notes-editor.html?empty=1&mode=canvas')
    await expect(page.locator('affine-edgeless-note')).toBeVisible()
    const made = await build(page, 'joined')
    await page.evaluate(() => (document.querySelector('affine-edgeless-root') as Root).gfx.fitToScreen({ smooth: false, padding: [80, 80, 80, 80] }))
    await settled(page)
    const before = await stored(page)
    const arrow = await page.evaluate(() => (document.querySelector('editor-host') as Editor).std.store.getModelsByFlavour('affine:surface')[0].elementModels.find((one: any) => one.type === 'connector').id as string)
    await rubOut(page, first === 'card' ? [made.card, arrow] : [arrow, made.card])
    await page.waitForTimeout(500)
    expect(await counted(page)).toEqual(['affine:note', 'shape'])
    expect(await page.locator('affine-edgeless-note').evaluate((card) => getComputedStyle(card).opacity)).toBe('1')
    await sound(page, 'after the stroke')
    await undone(page, before, 'the stroke')
  })
}

test('a field in the bar over a selection keeps its keys, and nothing on the canvas changes', async ({ page, context, browserName }) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/dev/notes-editor.html?empty=1&mode=canvas')
  await expect(page.locator('affine-edgeless-note')).toBeVisible()
  await build(page, 'alone')
  await page.evaluate(() => (document.querySelector('affine-edgeless-root') as Root).gfx.fitToScreen({ smooth: false, padding: [80, 80, 80, 80] }))
  await settled(page)
  const shape = await page.evaluate(() => {
    const { gfx } = document.querySelector('affine-edgeless-root') as Root
    const [x, y, w, h] = JSON.parse(gfx.surface.elementModels[0].xywh)
    const [atX, atY] = gfx.viewport.toViewCoord(x + w / 2, y + h / 2)
    const left = document.querySelector('.affine-edgeless-viewport')!.getBoundingClientRect()
    return { x: atX + left.x, y: atY + left.y, id: gfx.surface.elementModels[0].id as string }
  })
  await page.mouse.dblclick(shape.x, shape.y)
  await page.waitForTimeout(500)
  await page.keyboard.type('Beds')
  await page.mouse.click(8, 500)
  await choose(page, [shape.id])
  await page.locator('editor-toolbar').filter({ visible: true }).locator('affine-size-dropdown-menu').click()
  const field = page.locator('affine-size-dropdown-menu input')
  await field.click()
  await field.fill('12')
  await settled(page)
  const before = await stored(page)
  for (const key of ['ArrowLeft', 'Shift+ArrowRight', 'e', 'n', 'ControlOrMeta+a', 'ControlOrMeta+c', 'ControlOrMeta+x', 'ControlOrMeta+z', 'Backspace', 'Delete', 'Escape']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(150)
    expect(await stored(page), key).toEqual(before)
    expect(await page.evaluate(() => (document.querySelector('affine-edgeless-root') as Root).gfx.tool.currentToolName$.peek() as string), key).toBe('default')
  }
})
