/**
 * What `@blocksuite/affine-block-code` does with a language that fails to load: says so while the block is shown, and
 * not once it has been taken away, when the highlighter it was loading into is gone with it.
 */
export function errorWhileShown(block: Node): (error: unknown) => void {
  return (error) => {
    if (block.isConnected) console.error(error)
  }
}
