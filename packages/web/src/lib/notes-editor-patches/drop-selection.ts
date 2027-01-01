/** What `@blocksuite/std` does where it takes the browser's selection away. */
export function dropSelection(selection: Selection): void {
  selection.removeAllRanges()
}
