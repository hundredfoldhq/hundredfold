import { describe, expect, it } from 'vitest'
import { themeStyleSheet } from '../theme'
import { EDITOR_KEYFRAMES, holdCss } from './hold'
import { EDITOR_ROOTS } from './roots'

/** One short root, so that what is expected can be read. */
const roots = ['.r']
const W = ':where(.r, .r *)'
const TOP = ':where(.r):not(:where(.r *))'
const held = (css: string) => holdCss(css, { roots })

describe('holding a selector', () => {
  it.each([
    ['input', `input${W}`],
    ['*', `*${W}`],
    ['.a .b > c', `.a .b > c${W}`],
    ['.a ~ .b + .c', `.a ~ .b + .c${W}`],
    ['.a.b:hover:focus-visible', `.a.b:hover:focus-visible${W}`],
    ['[data-theme="dark"] .a', `[data-theme="dark"] .a${W}`],
    ['html.dark .a', `html.dark .a${W}`],
    [':root .a', `:root .a${W}`],
  ])('narrows the subject of %s', (from, to) => {
    expect(held(`${from} { color: red }`)).toBe(`${to} { color: red }`)
  })

  it.each([
    ['input::placeholder', `input${W}::placeholder`],
    ['.a:before', `.a${W}:before`],
    ['.a:hover::after', `.a:hover${W}::after`],
    ['.a::-webkit-scrollbar-thumb:hover', `.a${W}::-webkit-scrollbar-thumb:hover`],
    ['::selection', `${W}::selection`],
    ['.a ::selection', `.a ${W}::selection`],
    ['.a *::first-line', `.a *${W}::first-line`],
    ['x-a::part(label)', `x-a${W}::part(label)`],
  ])('puts it before the pseudo-element of %s', (from, to) => {
    expect(held(`${from} { color: red }`)).toBe(`${to} { color: red }`)
  })

  it('holds each selector of a list, and leaves the commas inside one alone', () => {
    expect(held('input,\n.a[data-x="p,q"] , p { color: red }')).toBe(`input${W},\n.a[data-x="p,q"]${W} , p${W} { color: red }`)
  })

  it.each([
    [':is(.a, .b) c', `:is(.a, .b) c${W}`],
    ['.a:not(.b, .c)', `.a:not(.b, .c)${W}`],
    ['div:has(> v-line)', `div:has(> v-line)${W}`],
    ['.a:has(.b) .c::after', `.a:has(.b) .c${W}::after`],
  ])('does not reach inside the brackets of %s', (from, to) => {
    expect(held(`${from} { color: red }`)).toBe(`${to} { color: red }`)
  })

  it('holds rules nested inside a rule, with and without &', () => {
    expect(held('.a { &:hover { x: 1 } & .b { x: 2 } .c & { x: 3 } > d { x: 4 } svg { x: 5 } &::before { x: 6 } }')).toBe(
      `.a${W} { &:hover${W} { x: 1 } & .b${W} { x: 2 } .c &${W} { x: 3 } > d${W} { x: 4 } svg${W} { x: 5 } &${W}::before { x: 6 } }`,
    )
  })

  it.each(['@media (min-width: 1px)', '@supports (display: grid)', '@layer mine', '@container viewport (width < 640px)'])('holds the rules inside %s', (at) => {
    expect(held(`${at} { input { color: red } }`)).toBe(`${at} { input${W} { color: red } }`)
  })

  it('holds what is nested in an at-rule inside a rule', () => {
    expect(held('.a { @media print { color: red; .b { x: 1 } } }')).toBe(`.a${W} { @media print { color: red; .b${W} { x: 1 } } }`)
  })

  it.each([
    [':root', `:is(${TOP}, :root:not(*))`],
    ['html', `:is(${TOP}, html:not(*))`],
    ['body', `:is(${TOP}, body:not(*))`],
    ['.a body', `.a :is(${TOP}, body:not(*))`],
  ])('turns a subject of %s, which is outside the editor, into the editor itself', (from, to) => {
    expect(held(`${from} { --a: 1px }`)).toBe(`${to} { --a: 1px }`)
  })

  it.each([':host', ':host(.a) .b', ':host-context(.dark) p', '::slotted(*)', '.a ::slotted(p)'])(
    'leaves %s, which the page can never match',
    (selector) => {
      expect(held(`${selector} { color: red }`)).toBe(`${selector} { color: red }`)
    },
  )

  it('holds the others of a list that names :host', () => {
    expect(held(':host, p { color: red }')).toBe(`:host, p${W} { color: red }`)
  })

  it('lets a template style match in a shadow root too, where the page\u2019s roots cannot be seen', () => {
    expect(holdCss('.a { color: red }', { roots, template: true })).toBe('.a:where(.r, .r *, :host *) { color: red }')
  })

  it('names every root and what is in it', () => {
    expect(holdCss('a { x: 1 }', { roots: ['.r', 'x-menu'] })).toBe('a:where(.r, x-menu, .r *, x-menu *) { x: 1 }')
  })
})

describe('what it keeps as it was', () => {
  it('leaves declarations, comments and custom properties as written', () => {
    const css = '/* why */\n.a {\n  --b: { not: css };\n  color : red !important;\n}\n'
    expect(held(css)).toBe(css.replace('.a', `.a${W}`))
  })

  it.each(EDITOR_KEYFRAMES)('leaves the frames of %s alone', (name) => {
    const css = `@keyframes ${name} { from { opacity: 0 } 100% { opacity: 1 } }`
    expect(held(css)).toBe(css)
  })
})

describe('what it does not know is an error', () => {
  it.each([
    '@font-face { font-family: x; src: url(x) }',
    '@property --a { syntax: "*"; inherits: false }',
    '@keyframes spin { to { opacity: 0 } }',
    '@import url(x.css);',
    '@layer base, components;',
    '@page { margin: 0 }',
    '@starting-style { .a { x: 1 } }',
    '@scope (.a) { p { x: 1 } }',
    'color: red;',
    '@media print { color: red }',
    'a { x: 1 ',
    'a { x: 1 } }',
    'a..b { x: 1 }',
    '100% { x: 1 }',
    'html.dark { x: 1 }',
  ])('refuses %s', (css) => {
    expect(() => held(css)).toThrow()
  })
})

describe('in the browser, where what is unknown is left out', () => {
  it('leaves out that rule alone, and says so', () => {
    const errors: string[] = []
    const css = holdCss('a { x: 1 } @font-face { font-family: f } @media print { html.dark { x: 2 } p { x: 3 } }', {
      roots,
      leftOut: (error) => errors.push(error.message),
    })
    expect(css).toBe(`a${W} { x: 1 } @media print { p${W} { x: 3 } }`)
    expect(errors).toHaveLength(2)
  })
})

describe('the roots', () => {
  // Chromium styles everything under an element again whenever such a value of it changes: 100 ms for a long note,
  // on any class the app toggles above it.
  it('select by no part of a class or style value', () => {
    expect(EDITOR_ROOTS.filter((root) => /\[\s*(class|style)\b/.test(root))).toEqual([])
  })
})

describe('the theme', () => {
  it('sets its variables inside the editor and nowhere else', () => {
    const css = holdCss(themeStyleSheet(), { roots })
    expect(css).toContain(`:is(${TOP}, :root:not(*)), [data-theme]${W} {`)
    expect(css).toContain(`[data-theme="dark"]${W} {`)
  })
})
