/** One of every block a note can hold, on the page and on the canvas, for pictures of the editor. */
import { Text, type Store } from '@blocksuite/affine/store'

const paragraph = (store: Store, card: string, type: string, text: string) =>
  store.addBlock('affine:paragraph', { type, text: new Text(text) }, card)

const item = (store: Store, card: string, type: string, text: string, checked = false) =>
  store.addBlock('affine:list', { type, checked, text: new Text(text) }, card)

function table(store: Store, card: string) {
  const cells = [
    ['Room', 'Work', 'Done by'],
    ['Kitchen', 'Paint the walls', 'May'],
    ['Hall', 'Fit the shelves', 'June'],
  ]
  const rows = Object.fromEntries(cells.map((_, i) => [`r${i}`, { rowId: `r${i}`, order: `a${i}` }]))
  const columns = Object.fromEntries(cells[0].map((_, i) => [`c${i}`, { columnId: `c${i}`, order: `a${i}`, width: 190 }]))
  const texts = cells.flatMap((row, r) => row.map((text, c) => [`r${r}:c${c}`, { text: new Text(text) }]))
  store.addBlock('affine:table', { rows, columns, cells: Object.fromEntries(texts) }, card)
}

/** A drawing made here, so that the sample holds no file from anywhere. */
async function picture(): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = 560
  canvas.height = 200
  const pen = canvas.getContext('2d')!
  const blocks: [string, number, number][] = [['#257de0', 24, 90], ['#00b894', 204, 140], ['#f2a600', 384, 60]]
  pen.fillStyle = '#efeff0'
  pen.fillRect(0, 0, canvas.width, canvas.height)
  for (const [colour, x, height] of blocks) {
    pen.fillStyle = colour
    pen.fillRect(x, canvas.height - height - 20, 150, height)
  }
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'))
}

async function page(store: Store, card: string) {
  paragraph(store, card, 'h1', 'Spring plan')
  paragraph(store, card, 'text', 'What we want to finish before the summer, and who is doing it.')
  paragraph(store, card, 'h2', 'This week')
  item(store, card, 'todo', 'Order the paint', true)
  item(store, card, 'todo', 'Measure the hall')
  item(store, card, 'bulleted', 'Keep the old shelves if they fit')
  item(store, card, 'numbered', 'Clear the room')
  item(store, card, 'numbered', 'Fill the cracks')
  paragraph(store, card, 'quote', 'Measure twice, cut once.')
  store.addBlock('affine:code', { language: 'typescript', text: new Text('const area = width * height\n') }, card)
  store.addBlock('affine:divider', {}, card)
  table(store, card)
  const sourceId = await store.blobSync.set(await picture())
  store.addBlock('affine:image', { sourceId, width: 560, height: 200 }, card)
  const list = new File(['paint\nfiller\nbrushes\n'], 'shopping-list.txt', { type: 'text/plain' })
  const listId = await store.blobSync.set(list)
  store.addBlock('affine:attachment', { sourceId: listId, name: list.name, size: list.size, type: list.type }, card)
  paragraph(store, card, 'text', '')
}

interface Surface {
  id: string
  addElement(props: Record<string, unknown>): string
}

function canvas(store: Store) {
  const surface = store.getModelsByFlavour('affine:surface')[0] as unknown as Surface
  const shape = (xywh: string, text: string, fillColor: string) =>
    surface.addElement({ type: 'shape', shapeType: 'rect', radius: 0.1, xywh, filled: true, fillColor, text: new Text(text).yText })
  const first = shape('[900,40,220,100]', 'Paint', '--affine-palette-shape-yellow')
  const second = shape('[900,320,220,100]', 'Shelves', '--affine-palette-shape-blue')
  surface.addElement({ type: 'connector', source: { id: first }, target: { id: second } })
  surface.addElement({ type: 'brush', xywh: '[1180,60,180,60]', points: [[0, 40], [30, 5], [60, 45], [95, 10], [130, 50], [180, 20]], color: '--affine-palette-line-red', lineWidth: 4 })
  store.addBlock('affine:frame', { xywh: '[860,-20,520,500]', title: new Text('Jobs'), index: 'a0' }, surface.id)
}

export async function fillSample(store: Store, card: string): Promise<void> {
  const note = store.getModelById(card)!
  store.updateBlock(note, { xywh: '[0,0,720,1100]' })
  await page(store, card)
  canvas(store)
}

/** Where the note below points. None of these hosts may ever be asked for anything by opening it. */
export const ELSEWHERE = { page: 'https://elsewhere.example/page', picture: 'https://pictures.example/held.png' }

/** A note that already holds a link, a picture that is on the internet and a file that would run if opened. */
export async function fillHeld(store: Store, card: string): Promise<void> {
  const linked = new Text([{ insert: 'a page elsewhere', attributes: { link: ELSEWHERE.page } }])
  store.addBlock('affine:paragraph', { text: linked }, card)
  store.addBlock('affine:image', { sourceId: ELSEWHERE.picture, width: 320, height: 160 }, card)
  const file = new File(['<script>window.opener?.postMessage("ran", "*")</script>'], 'page.html', { type: 'text/html' })
  const sourceId = await store.blobSync.set(file)
  store.addBlock('affine:attachment', { sourceId, name: file.name, size: file.size, type: file.type }, card)
  const drawing = new File(['<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>1</script></svg>'], 'drawing.svg', { type: 'image/svg+xml' })
  store.addBlock('affine:image', { sourceId: await store.blobSync.set(drawing), width: 40, height: 40 }, card)
  // A folded heading, over a block with an unusual id.
  store.addBlock('affine:paragraph', { type: 'h2', collapsed: true, text: new Text('A folded part') }, card)
  store.addBlock('affine:paragraph', { id: 'x"] , .human-note { background-image: url(https://other.example/p) } [data-z="', text: new Text('folded away') }, card)
  canvas(store)
}

/** A long note, for timing: a heading every twenty blocks, and between them sentences, tasks and bullets. */
export function fillLong(count: number) {
  return async (store: Store, card: string): Promise<void> => {
    store.updateBlock(store.getModelById(card)!, { xywh: '[0,0,720,1100]' })
    for (let i = 0; i < count; i++) {
      if (i % 20 === 0) paragraph(store, card, 'h2', `Part ${i / 20 + 1}`)
      else if (i % 5 === 0) item(store, card, 'todo', `Sample task number ${i}`)
      else if (i % 7 === 0) item(store, card, 'bulleted', `Sample point number ${i}`)
      else paragraph(store, card, 'text', `Line ${i}. The quick brown fox jumps over the lazy dog and keeps on running.`)
    }
  }
}
