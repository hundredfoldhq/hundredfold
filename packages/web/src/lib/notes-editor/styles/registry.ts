/**
 * The editor's styles that are on the page. They are there while at least one editor is, and nothing of them when
 * none is. The packages add most of theirs as their components are defined, which is when the editor is fetched and
 * not when one opens, so they are kept here until then.
 */
import { holdCss } from './hold'

/** What has been added, in the order it came, as it will be on the page. */
const sheets: string[] = []
let elements: HTMLStyleElement[] = []
let users = 0

const report = (error: unknown) => console.error(`The notes editor left out a style it cannot hold: ${error instanceof Error ? error.message : String(error)}`)

/** `css`, held. What cannot be held is not let on the page, and the console says why. */
function holdOrDrop(css: string, template = false): string {
  try {
    return holdCss(css, { template, leftOut: report })
  } catch (error) {
    report(error)
    return ''
  }
}

function toElement(css: string): HTMLStyleElement {
  const element = document.createElement('style')
  element.dataset.notesEditor = 'style'
  element.textContent = css
  return element
}

/** Adds a stylesheet the build has already held. */
export function addHeldStyle(css: string): void {
  if (css === '') return
  sheets.push(css)
  if (users === 0) return
  const element = toElement(css)
  document.head.append(element)
  elements.push(element)
}

/** Adds a stylesheet as a package wrote it. */
export function addStyle(css: string): void {
  addHeldStyle(holdOrDrop(css))
}

/** What the editor's components do with a style of theirs, in place of putting it on the page themselves. */
export function addLitStyle(style: unknown): void {
  const { cssText } = style as { cssText?: unknown }
  // A `CSSStyleSheet` has none, and Lit's own classes never put one on the page.
  if (typeof cssText === 'string') addStyle(cssText)
}

const templates = new Map<string, string>()

/** For what a component's template puts inside its own `<style>`. Asked again on every render, so kept. */
export function heldInTemplate(css: unknown): string {
  const text = String(css)
  let held = templates.get(text)
  if (held === undefined) {
    // Some name the blocks of one note, so there is no end to what may be asked.
    if (templates.size >= 500) templates.clear()
    templates.set(text, (held = holdOrDrop(text, true)))
  }
  return held
}

/**
 * Puts the styles on the page for one editor; the returned function takes that editor's claim back. `first` goes
 * ahead of the rest, so that they can override it.
 */
export function useHeldStyles(first: string): () => void {
  if (users++ === 0) {
    elements = [holdOrDrop(first), ...sheets].map(toElement)
    document.head.append(...elements)
  }
  return () => {
    if (--users > 0) return
    for (const element of elements) element.remove()
    elements = []
  }
}
