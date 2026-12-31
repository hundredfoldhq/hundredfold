/**
 * Holds a stylesheet of the editor's inside the editor: each rule's subject is narrowed to the editor's roots and
 * what is in them. `input { ... }` becomes `input:where(<roots>, <roots> *) { ... }`, with the same specificity, and
 * the selectors to the left of the subject may still match outside, as in `[data-theme='dark'] .human-note`.
 *
 * Why not CSS `@scope`: see research.md in `specs/025-notes-canvas`.
 *
 * Used by the build (for the editor's style files) and in the browser (for the styles the packages add as they run).
 * Anything it does not know is an error, so that a new version of a package cannot put a style on the page unheld.
 */
import parsePostcss from 'postcss/lib/parse'
import parseSelectors from 'css-tree/selector-parser'
import type { CssNode, Selector } from 'css-tree'
import type { AtRule, ChildNode, Container, Root, Rule } from 'postcss'
import { EDITOR_ROOTS } from './roots'

/**
 * A name given to `@keyframes` is the whole page's, so each is allowed by name. None may be a name the app uses.
 */
export const EDITOR_KEYFRAMES = ['affine-popover-fade-in', 'spinner_animate']

/** At-rules whose rules are held one by one. */
const CONDITIONS = new Set(['media', 'supports', 'container', 'layer'])

/** The pseudo-elements CSS also lets be written with one colon, which a parser reads as pseudo-classes. */
const ONE_COLON_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter'])

export interface HoldOptions {
  /**
   * For a `<style>` in a component's template, which lands in a shadow root or in the page according to where the
   * component is. In a shadow root the page's roots cannot be seen, and the style is already held by the root.
   */
  template?: boolean
  /**
   * Told of each rule that is left out for not being known. Without it, the first one is thrown, as at build time.
   * A stylesheet that cannot be read at all is thrown either way.
   */
  leftOut?: (error: Error) => void
  /** The roots, where they are not the editor's own. For the tests. */
  roots?: readonly string[]
}

export function holdCss(css: string, { template = false, roots = EDITOR_ROOTS, leftOut }: HoldOptions = {}): string {
  const inside = roots.map((root) => `${root} *`)
  const within = `:where(${[...roots, ...inside, ...(template ? [':host *'] : [])].join(', ')})`
  /** What `:root`, `html` and `body` stand for: the outermost roots, so that a root in a root is not set again. */
  const top = `:where(${roots.join(', ')}):not(:where(${inside.join(', ')}))`

  const sheet = parsePostcss(css) as Root

  const walk = (parent: Container, inRule: boolean): void => {
    // A copy, as what cannot be held is taken out on the way.
    for (const node of [...(parent.nodes as ChildNode[])]) {
      try {
        if (node.type === 'rule') holdRule(node)
        else if (node.type === 'atrule') holdAtRule(node, inRule)
        else if (node.type === 'decl' && !inRule) throw new Error(`A declaration outside any rule: ${node.toString()}`)
      } catch (error) {
        if (!leftOut) throw error
        node.remove()
        leftOut(error as Error)
      }
    }
  }

  const holdRule = (rule: Rule): void => {
    rule.selector = holdSelectorList(rule.selector, within, top)
    walk(rule, true)
  }

  const holdAtRule = (rule: AtRule, inRule: boolean): void => {
    const name = rule.name.toLowerCase()
    if (CONDITIONS.has(name) && rule.nodes) return walk(rule, inRule)
    if (name === 'keyframes' && EDITOR_KEYFRAMES.includes(rule.params.trim())) return
    throw new Error(`An at-rule that cannot be held: @${rule.name} ${rule.params}`)
  }

  walk(sheet, false)
  return sheet.toString()
}

function holdSelectorList(text: string, within: string, top: string): string {
  const list = parseSelectors(text, {
    context: 'selectorList',
    positions: true,
    onParseError: (error) => {
      throw new Error(`A selector that cannot be read: ${text} (${error.message})`)
    },
  })
  if (list.type !== 'SelectorList') throw new Error(`A selector that cannot be read: ${text}`)
  const edits = list.children.toArray().flatMap((selector) => {
    if (selector.type !== 'Selector') throw new Error(`A selector that cannot be read: ${text}`)
    return holdSelector(selector, text, within, top)
  })
  // From the end, so that the positions still to be used stay true.
  return edits.sort((a, b) => b.from - a.from).reduce((out, edit) => out.slice(0, edit.from) + edit.text + out.slice(edit.to), text)
}

interface Edit {
  from: number
  to: number
  text: string
}

/** What a selector may be made of. */
const PARTS = new Set(['TypeSelector', 'ClassSelector', 'IdSelector', 'AttributeSelector', 'PseudoClassSelector', 'PseudoElementSelector', 'Combinator', 'NestingSelector'])

const isPseudoElement = (node: CssNode): boolean =>
  node.type === 'PseudoElementSelector' || (node.type === 'PseudoClassSelector' && ONE_COLON_ELEMENTS.has(node.name.toLowerCase()))

const isPageItself = (node: CssNode): boolean =>
  (node.type === 'PseudoClassSelector' && node.name.toLowerCase() === 'root') ||
  (node.type === 'TypeSelector' && ['html', 'body'].includes(node.name.toLowerCase()))

function holdSelector(selector: Selector, text: string, within: string, top: string): Edit[] {
  const parts = selector.children.toArray()
  if (!parts.every((part) => PARTS.has(part.type))) throw new Error(`A selector that cannot be held: ${text}`)
  // These match only from inside a shadow root, or the element whose shadow root it is: never the page.
  if (parts.some((part) => (part.type === 'PseudoClassSelector' && /^host(-context)?$/i.test(part.name)) || (part.type === 'PseudoElementSelector' && part.name.toLowerCase() === 'slotted'))) {
    return []
  }
  const subject = parts.slice(parts.findLastIndex((part) => part.type === 'Combinator') + 1)
  if (subject.length === 0) throw new Error(`A selector that cannot be held: ${text}`)

  const page = subject.find(isPageItself)
  if (page) {
    if (subject.length > 1) throw new Error(`A selector that cannot be held: ${text}`)
    const { start, end } = page.loc!
    const itself = text.slice(start.offset, end.offset)
    // Never the page itself now, but weighed as it was.
    return [{ from: start.offset, to: end.offset, text: `:is(${top}, ${itself}:not(*))` }]
  }

  const element = subject.find(isPseudoElement)
  const at = element ? element.loc!.start.offset : subject[subject.length - 1].loc!.end.offset
  return [{ from: at, to: at, text: within }]
}
