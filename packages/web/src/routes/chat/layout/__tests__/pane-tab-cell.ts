/** The pill a strip's tab sits in: it carries the tab's look, its flags and its pin and close buttons. */
export const cellOf = (tab: Element): HTMLElement => {
  const cell = tab.closest<HTMLElement>('[data-pane-tab-cell]')
  if (!cell) throw new Error('the tab is not in a cell')
  return cell
}

/**
 * A strip tab's pin, unpin or close button, found by its label. They are pointer shortcuts hidden from assistive
 * tech (pane-tab-controls.tsx), which have no accessible name, so a role query cannot find them.
 */
export function tabButton(label: string | RegExp, scope: ParentNode = document): HTMLButtonElement {
  const match = [...scope.querySelectorAll<HTMLButtonElement>('button[aria-label]')].filter((button) => {
    const name = button.getAttribute('aria-label') ?? ''
    return typeof label === 'string' ? name === label : label.test(name)
  })
  if (match.length !== 1) throw new Error(`expected one button labelled ${String(label)}, found ${match.length}`)
  return match[0]
}
