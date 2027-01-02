/** An app copied as text is the Markdown that names it, and what is pasted holds no app that is not plain. */
import { BlockHtmlAdapterExtension, MixTextAdapter } from '@blocksuite/affine/shared/adapters'
import { ClipboardAdapterConfigIdentifier } from '@blocksuite/affine/std'
import type { BlockSnapshot, ExtensionType, FromSliceSnapshotPayload, TransformerMiddleware } from '@blocksuite/affine/store'
import { APP_BLOCK, appLine, appPlace, isAppSize, type AppPlace } from '@hundredfold/gateway-events'
import { addressesForWords } from '../note-links'

export const placeIn = ({ props }: BlockSnapshot): AppPlace | null => appPlace(props.app, props.path, props.part)

const markdown = (place: AppPlace) => `\`\`\`app\n${appLine(place)}\n\`\`\``

const words = (insert: string) => ({ '$blocksuite:internal:text$': true, delta: [{ insert }] })

/** An app as a line of words, for what copies words alone. */
function named(block: BlockSnapshot): BlockSnapshot {
  const place = block.flavour === APP_BLOCK ? placeIn(block) : null
  if (!place) return { ...block, children: block.children.map(named) }
  return { ...block, flavour: 'affine:paragraph', props: { type: 'text', text: words(markdown(place)) } }
}

class NoteTextAdapter extends MixTextAdapter {
  override fromSliceSnapshot(payload: FromSliceSnapshotPayload) {
    return super.fromSliceSnapshot({ ...payload, snapshot: { ...payload.snapshot, content: addressesForWords(payload.snapshot.content.map(named)) } })
  }
}

/** The same as HTML. Without any, what is copied has no copy of the block itself either, and pasting it back gives words. */
export const appAsHtml = BlockHtmlAdapterExtension({
  flavour: APP_BLOCK,
  toMatch: () => false,
  fromMatch: ({ node }) => node.flavour === APP_BLOCK,
  toBlockSnapshot: {},
  fromBlockSnapshot: {
    enter: ({ node }, { walkerContext }) => {
      const place = placeIn(node)
      if (!place) return
      walkerContext.openNode({ type: 'element', tagName: 'pre', properties: {}, children: [{ type: 'text', value: markdown(place) }] }, 'children').closeNode()
    },
  },
})

/** In the place of the editor's own, which copies nothing for a block with no words in it. */
export const appAsText: ExtensionType = {
  setup: (di) => di.override(ClipboardAdapterConfigIdentifier('text/plain'), () => ({ mimeType: 'text/plain', adapter: NoteTextAdapter, priority: 70 })),
}

const isPlain = (block: BlockSnapshot): boolean =>
  block.flavour !== APP_BLOCK || (placeIn(block) !== null && [block.props.width, block.props.height].every((size) => size === undefined || isAppSize(size)))

const withPlainApps = (blocks: BlockSnapshot[]): BlockSnapshot[] =>
  blocks.filter(isPlain).map((block) => ({ ...block, children: withPlainApps(block.children) }))

/** Leaves the others out before anything is in the note. The rest of what was pasted is there. */
export const plainAppsOnly: TransformerMiddleware = ({ slots }) => {
  const importing = slots.beforeImport.subscribe((payload) => {
    if (payload.type === 'slice') payload.snapshot.content = withPlainApps(payload.snapshot.content)
    // A card that is pasted on the canvas comes by itself, with what is in it.
    if (payload.type === 'block') payload.snapshot.children = withPlainApps(payload.snapshot.children)
  })
  return () => importing.unsubscribe()
}
