/** Dropping an app on the page of a note: a line shows between which blocks it would stand. */
import { DropIndicator, FileDropExtension } from '@blocksuite/affine/components/drop-indicator'
import { Point, Rect } from '@blocksuite/affine/global/gfx'
import { calcDropTarget, getClosestBlockComponentByPoint } from '@blocksuite/affine/shared/utils'
import type { BlockComponent, BlockStdScope } from '@blocksuite/affine/std'
import type { AppPlace } from '@hundredfold/gateway-events'
import { goToApp, putAppOnPage } from './insert'

export interface Spot {
  x: number
  y: number
}

export interface NoteAppDrop {
  /** An app is held over the note there. */
  over(at: Spot): void
  /** It is held there no longer. */
  out(): void
  /** It is let go there. */
  drop(at: Spot, place: AppPlace): void
}

const isCard = (block: BlockComponent) => block.model.flavour === 'affine:note'

/** How far a height is from a block. */
const away = (block: Element, y: number) => {
  const { top, bottom } = block.getBoundingClientRect()
  return Math.max(top - y, y - bottom, 0)
}

const nearest = <T extends Element>(blocks: readonly T[], y: number): T | undefined => [...blocks].sort((a, b) => away(a, y) - away(b, y))[0]

/** The block it would stand beside: the one under it, or the nearest in height where it is in the margin or below the words. */
function blockAt(host: HTMLElement, { x, y }: Spot): BlockComponent | undefined {
  const card = nearest([...host.querySelectorAll<BlockComponent>('affine-note')], y)
  if (!card) return undefined
  const found = getClosestBlockComponentByPoint(new Point(x, y), { container: card, rect: Rect.fromDOM(card) })
  return found && card.contains(found) && !isCard(found) ? found : nearest(card.childBlocks, y)
}

function targetAt(host: HTMLElement, at: Spot) {
  const block = blockAt(host, at)
  return block && calcDropTarget(new Point(at.x, at.y), block.model, block, [], 1, false)
}

/** The editor draws a line under whatever is dragged over it, as if it would take it. It takes files, in a note that can be edited. */
function lineForFilesOnly(std: BlockStdScope, host: HTMLElement): void {
  const { indicator } = std.get(FileDropExtension)
  host.addEventListener('dragover', ({ dataTransfer }) => {
    indicator.style.display = dataTransfer?.types.includes('Files') && !std.store.readonly ? '' : 'none'
  }, { capture: true })
}

function appDrop(std: BlockStdScope, host: HTMLElement): NoteAppDrop & { stop(): void } {
  const line = new DropIndicator()
  host.ownerDocument.body.append(line)
  const out = () => { line.rect = null }
  return {
    over(at) {
      line.rect = targetAt(host, at)?.rect ?? null
    },
    out,
    drop(at, place) {
      const target = targetAt(host, at)
      out()
      const made = putAppOnPage(std, place, target?.modelState.model ?? null, target?.placement === 'before' ? 'before' : 'after')
      if (made) void goToApp(std, made)
    },
    stop: () => line.remove(),
  }
}

/** What may be dropped on the note, and where it says so. `apps` is null where it takes none. */
export function watchDrops(std: BlockStdScope, host: HTMLElement, takesApps: boolean): { apps: NoteAppDrop | null; stop(): void } {
  lineForFilesOnly(std, host)
  const apps = takesApps ? appDrop(std, host) : null
  return { apps, stop: () => apps?.stop() }
}
