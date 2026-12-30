import { html } from 'lit'
import { describe, expect, it } from 'vitest'
import { markupToNode } from './markup-to-node'

describe('markupToNode', () => {
  it('returns the element, not the white space around it', () => {
    expect(markupToNode<HTMLElement>('  <p>one</p>  ').outerHTML).toBe('<p>one</p>')
  })

  it('makes an element that only a table may hold', () => {
    expect(markupToNode<HTMLElement>('<td>cell</td>').tagName).toBe('TD')
  })

  it('reads a template with its values in place', () => {
    const made = markupToNode<HTMLElement>(html`<div class="${'box'}" title="${2}"></div>`)
    expect([made.className, made.title]).toEqual(['box', '2'])
  })
})
