import { describe, expect, it } from 'vitest'
import { holdTemplateStyles } from '../../../../vite.notes-editor-styles'

const source = (name: string) => `/x/node_modules/@blocksuite/${name}`
const onThePage = source('affine-block-paragraph/src/paragraph-block.ts')

describe('the build over a component\u2019s template', () => {
  it('hands what each <style> says to the holder, its values with it', () => {
    const code = 'html`<style>.a { color: ${this.c} }</style><p></p><style>\n  ${rules}\n</style>`'
    const out = holdTemplateStyles(code, onThePage)!
    expect(out).toContain('<style>${__heldInTemplate(`.a { color: ${this.c} }`)}</style><p></p>')
    expect(out).toContain('<style>${__heldInTemplate(`\n  ${rules}\n`)}</style>')
    expect(out).toMatch(/^import \{ heldInTemplate as __heldInTemplate \} from "[^"]*styles\/registry\.ts";\n/)
  })

  it('leaves a file with none, and one whose style a shadow root holds', () => {
    expect(holdTemplateStyles('html`<p></p>`', onThePage)).toBeUndefined()
    expect(holdTemplateStyles('html`<style>p{}</style>`', source('affine-components/src/toolbar/tooltip.ts'))).toBeUndefined()
  })

  it('fails on a <style> in a file that is in neither list, or one it cannot follow', () => {
    expect(() => holdTemplateStyles('html`<style>p{}</style>`', source('affine-new/src/a.ts'))).toThrow(/nobody has looked at/)
    expect(() => holdTemplateStyles('html`<style media="print">p{}</style>`', onThePage)).toThrow(/cannot be held/)
  })
})
