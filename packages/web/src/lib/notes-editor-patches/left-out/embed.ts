/**
 * Stands in for the cards that show another site or another document inside a note, which a note does not have.
 * The same few names serve the toolbar and keyboard actions that would turn blocks into a linked document: asked
 * for a title, there is none, so they stop there.
 */

export const promptDocTitle = () => Promise.resolve(null)
export const getTitleFromSelectedModels = () => ''
export const notifyDocCreated = () => {}
export const convertSelectedBlocksToLinkedDoc = () => Promise.resolve()

export const isExternalEmbedBlockComponent = () => false

/** The size of an embedded frame dragged on to the canvas. There are none to drag. */
export const EMBED_IFRAME_DEFAULT_WIDTH_IN_SURFACE = 0
export const EMBED_IFRAME_DEFAULT_HEIGHT_IN_SURFACE = 0
