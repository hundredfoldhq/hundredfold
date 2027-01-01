/**
 * In a note an app has a box of a set height. Where the app is a column that ends in a card, the card goes on to the foot of the box,
 * and with it the card's ground. One that then covers the whole box has the box's corners, and not its own.
 */
const isCard = (element: Element | null): element is HTMLElement => element instanceof HTMLElement && element.dataset.slot === 'card'

function isColumn(element: Element): boolean {
  const { display, flexDirection } = getComputedStyle(element)
  return display === 'flex' && flexDirection === 'column'
}

/** What is to grow: the card, and what the app has round it. */
function growing(box: HTMLElement): HTMLElement[] {
  const last = box.lastElementChild
  if (isCard(last)) return [last]
  const inside = last?.lastElementChild ?? null
  return last instanceof HTMLElement && isCard(inside) && isColumn(last) ? [last, inside] : []
}

function covers(card: HTMLElement, box: HTMLElement): boolean {
  const [a, b] = [card.getBoundingClientRect(), box.getBoundingClientRect()]
  return Math.abs(a.left - b.left) < 1 && Math.abs(a.right - b.right) < 1 && Math.abs(a.top - b.top) < 1 && a.bottom > b.bottom - 1
}

const same = (a: readonly Element[], b: readonly Element[]) => a.length === b.length && a.every((one, at) => one === b[at])

/** Keeps it so for as long as the app is drawn in `box`, whatever the app draws in it. Each is marked, and the page's own rules do it. */
export function fillBox(box: HTMLElement | null): (() => void) | undefined {
  if (!box) return undefined
  let grown: HTMLElement[] = []
  let last: Element | null = null
  const fit = () => {
    if (box.lastElementChild !== last) {
      last = box.lastElementChild
      turned.disconnect()
      if (last) turned.observe(last, { attributeFilter: ['class', 'style'] })
    }
    const now = growing(box)
    if (!same(now, grown)) {
      for (const element of grown) element.removeAttribute('data-fills-box')
      for (const element of now) element.setAttribute('data-fills-box', '')
      sizes.disconnect()
      for (const element of [box, ...now]) sizes.observe(element)
      grown = now
    }
    const card = now.at(-1)
    card?.setAttribute('data-fills-box', covers(card, box) ? 'whole' : '')
  }
  const sizes = new ResizeObserver(fit)
  sizes.observe(box)
  const drawn = new MutationObserver(fit)
  drawn.observe(box, { childList: true, subtree: true })
  // A column may turn into a row with nothing added to it and no change of size.
  const turned = new MutationObserver(fit)
  fit()
  return () => {
    drawn.disconnect()
    turned.disconnect()
    sizes.disconnect()
  }
}
