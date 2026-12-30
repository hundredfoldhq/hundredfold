/**
 * Stands in for the question the canvas's keys ask before they add to a mind map. No selection is a mind map's node
 * to them, so Tab and Enter add none. A mind map that a note already holds stays, and its shapes are shapes.
 */
export function isSingleMindMapNode(): boolean {
  return false
}
