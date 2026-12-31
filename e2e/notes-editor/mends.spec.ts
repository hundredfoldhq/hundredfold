/**
 * What this app does right where the editor as published does not: each is a change of ours to it, or a part of
 * ours around it. In a real browser, on the development page, as `notes-editor.spec.ts`.
 */
import { expect, test, type Page } from '@playwright/test'
import type { NoteEditorHarness } from '../../packages/web/dev/notes-editor'

let errors: string[]

test.beforeEach(async ({ page }) => {
  errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
})

test.afterEach(() => expect(errors).toEqual([]))

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/dev/notes-editor.html${query}`)
  await expect(page.locator('editor-host')).toBeVisible()
  await page.locator('editor-host').evaluate((host) => (host as unknown as { updateComplete: Promise<unknown> }).updateComplete)
}

/** The blocks holding words, as `flavour:type words`, each indented by how deep it sits in the note. */
const outline = (page: Page) =>
  page.evaluate(() => {
    const blocks = (window as unknown as { notesEditor: NoteEditorHarness }).notesEditor.doc.getMap('blocks') as Map<string, Map<string, unknown>>
    const of = (id: string, depth: number): string[] => {
      const block = blocks.get(id)!
      const children = (block.get('sys:children') as { toArray(): string[] }).toArray()
      const text = block.get('prop:text')
      const mine = text === undefined ? [] : [`${'  '.repeat(depth)}${String(block.get('sys:flavour')).replace('affine:', '')}:${String(block.get('prop:type'))} ${String(text)}`]
      return [...mine, ...children.flatMap((child) => of(child, mine.length ? depth + 1 : depth))]
    }
    return [...blocks.keys()].filter((id) => blocks.get(id)!.get('sys:flavour') === 'affine:page').flatMap((id) => of(id, 0))
  })

for (const [typed, type] of [['# ', 'h1'], ['> ', 'quote']] as const) {
  for (const children of [false, true]) {
    test(`"${typed.trim()} " at the start of a list item ${children ? 'with items under it ' : ''}keeps its words`, async ({ page }) => {
      await open(page, '?empty=1')
      await page.locator('affine-paragraph rich-text').last().click()
      await page.keyboard.type('- Water the plants', { delay: 10 })
      if (children) {
        await page.keyboard.press('Enter')
        await page.keyboard.press('Tab')
        await page.keyboard.type('the fern first', { delay: 10 })
      }
      const under = children ? ['  list:bulleted the fern first'] : []
      await expect.poll(() => outline(page)).toEqual(['list:bulleted Water the plants', ...under])

      await page.getByText('Water the plants').click()
      await page.keyboard.press('Home')
      await page.keyboard.type(typed, { delay: 10 })
      await expect.poll(() => outline(page)).toEqual([`paragraph:${type} Water the plants`, ...under])
      await expect(page.locator('affine-paragraph rich-text', { hasText: 'Water the plants' })).toBeVisible()
      if (children) await expect(page.getByText('the fern first')).toBeVisible()
    })
  }
}
