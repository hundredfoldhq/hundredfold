import { afterEach, describe, expect, it, vi } from 'vitest'

/** A registry that no other test has added to. */
async function fresh() {
  vi.resetModules()
  return import('./registry')
}

const onPage = () => [...document.querySelectorAll('[data-notes-editor]')].map((style) => style.textContent)

afterEach(() => {
  document.head.innerHTML = ''
  vi.restoreAllMocks()
})

describe('the styles on the page', () => {
  it('are there from the first editor opening to the last closing, the first one first', async () => {
    const { addHeldStyle, useHeldStyles } = await fresh()
    addHeldStyle('.a{}')
    expect(onPage()).toEqual([])
    const one = useHeldStyles('.theme{}')
    const two = useHeldStyles('.theme{}')
    addHeldStyle('.b{}')
    const all = [expect.stringContaining('.theme'), '.a{}', '.b{}']
    expect(onPage()).toEqual(all)
    one()
    expect(onPage()).toEqual(all)
    two()
    expect(onPage()).toEqual([])
    const again = useHeldStyles('.theme{}')
    expect(onPage()).toEqual(all)
    again()
  })

  it('takes a component\u2019s styles held, and leaves out with an error one it cannot hold', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { addLitStyle, useHeldStyles } = await fresh()
    addLitStyle({ cssText: 'input { color: red }' })
    addLitStyle({ cssText: '@font-face { font-family: x }' })
    // A constructed stylesheet, which Lit's own classes never put on the page.
    addLitStyle({})
    const release = useHeldStyles('')
    expect(onPage().join()).toContain('input:where(.human-note')
    expect(onPage().join()).not.toContain('@font-face')
    expect(error).toHaveBeenCalledTimes(1)
    release()
  })

  it('holds what a template puts in its own style, once for each text', async () => {
    const { heldInTemplate } = await fresh()
    const held = heldInTemplate('.a { color: red }')
    expect(held).toContain(':host *')
    expect(heldInTemplate('.a { color: red }')).toBe(held)
    expect(heldInTemplate({ toString: () => '.b { x: 1 }' })).toContain('.b:where(')
  })
})
