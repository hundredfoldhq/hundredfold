/** The pill a strip's tab sits in: it carries the tab's look, its flags and its pin and close buttons. */
export const cellOf = (tab: Element): HTMLElement => {
  const cell = tab.closest<HTMLElement>('[data-pane-tab-cell]')
  if (!cell) throw new Error('the tab is not in a cell')
  return cell
}
