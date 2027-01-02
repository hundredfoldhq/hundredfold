/**
 * An app on the canvas while it is in use, in a card or by itself. It stands in front of everything, and its use ends when somebody
 * else moves or resizes what it stands in, or puts something over it. A change to the app's own block ends it wherever it is (block.ts).
 */
import type { BlockStdScope, GfxBlockComponent } from '@blocksuite/affine/std'
import { GfxControllerIdentifier, type GfxModel } from '@blocksuite/affine/std/gfx'
import type { BlockModel } from '@blocksuite/affine/store'
import { effect, untracked } from '@preact/signals-core'
import { AppKeys } from './keys'

/** Above what the canvas stacks, and below the screen's own bars, which are not in it. */
const FRONT = '2147483000'

type Joined = { source?: { id?: string }; target?: { id?: string } }

/** What of the canvas a block is, or is in. */
function thingOf({ store }: BlockStdScope, id: string): (GfxModel & BlockModel) | null {
  let block = store.getModelById(id)
  for (let parent = block && store.getParent(block); block && parent && parent.flavour !== 'affine:surface' && parent !== store.root; parent = store.getParent(block)) block = parent
  return block as (GfxModel & BlockModel) | null
}

/** Where it is and how wide. A card's height follows its words. */
const place = ({ xywh, flavour }: GfxModel & BlockModel) => (JSON.parse(xywh) as number[]).slice(0, flavour === 'affine:note' ? 3 : 4).join()

export function appInUse(std: BlockStdScope): () => void {
  const gfx = std.get(GfxControllerIdentifier)
  const { used$ } = std.get(AppKeys)
  let thing: (GfxModel & BlockModel) | null = null
  let at = ''

  const stopFront = effect(() => {
    const app = used$.value
    const inUse = app?.inUse$.value
    // As it is when the use begins, and not again as it changes, which is what ends it.
    const view = untracked(() => {
      thing = app && inUse ? thingOf(std, app.blockId) : null
      at = thing ? place(thing) : ''
      return thing && (std.view.getBlock(thing.id) as GfxBlockComponent | null)
    })
    if (!view) return
    view.toZIndex = () => FRONT
    view.updateZIndex()
    return () => {
      delete (view as Partial<GfxBlockComponent>).toZIndex
      if (view.isConnected) view.updateZIndex()
    }
  })

  const covers = (id: string): boolean => {
    const other = gfx.getElementById(id) as (GfxModel & Joined) | null
    if (!other || !thing || other.id === thing.id || other.source?.id === thing.id || other.target?.id === thing.id) return false
    return gfx.layer.compare(other, thing) > 0 && other.elementBound.isIntersectWithBound(thing.elementBound)
  }
  const changed = (id: string) => {
    if (thing && (id === thing.id ? place(thing) !== at : covers(id))) used$.peek()?.stop()
  }

  const blocks = std.store.slots.blockUpdated.subscribe((change) => { if (!change.isLocal && change.type !== 'delete') changed(change.id) })
  const drawn = gfx.surface && [gfx.surface.elementAdded, gfx.surface.elementUpdated].map((changes) =>
    changes.subscribe(({ id, local }: { id: string; local: boolean }) => { if (!local) changed(id) }))
  // Another tool is picked up: the next press is for that.
  const stopTool = effect(() => {
    void gfx.tool.currentToolName$.value
    used$.peek()?.stop()
  })
  return () => {
    stopFront()
    stopTool()
    blocks.unsubscribe()
    for (const each of drawn ?? []) each.unsubscribe()
  }
}
