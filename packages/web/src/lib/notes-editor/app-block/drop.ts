/** Dropping an app on the page of a note: a line shows between which blocks it would stand. */
import { DropIndicator, FileDropExtension } from '@blocksuite/affine/components/drop-indicator'
import { Point, Rect } from '@blocksuite/affine/global/gfx'
import { calcDropTarget, getClosestBlockComponentByPoint } from '@blocksuite/affine/shared/utils'
import type { BlockComponent, BlockStdScope } from '@blocksuite/affine/std'
import type { BlockModel } from '@blocksuite/affine/store'
import type { AppPlace } from '@hundredfold/gateway-events'
import { goToApp, putAppOnPage, type Where } from './insert'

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

/** As thick as the editor's own. */
const LINE = 3

const isCard = (block: BlockComponent) => block.model.flavour === 'affine:note'

/** How far a height is from a block. */
const away = (block: Element, y: number) => {
  const { top, bottom } = block.getBoundingClientRect()
  return Math.max(top - y, y - bottom, 0)
}

const nearest = <T extends Element>(blocks: readonly T[], y: number): T | undefined => [...blocks].sort((a, b) => away(a, y) - away(b, y))[0]

/** The block it would stand beside: the one under it, or the nearest in height where it is in the margin or below the words. */
function blockAt(card: BlockComponent, { x, y }: Spot): BlockComponent | undefined {
  const found = getClosestBlockComponentByPoint(new Point(x, y), { container: card, rect: Rect.fromDOM(card) })
  return found && card.contains(found) && !isCard(found) ? found : nearest(card.childBlocks, y)
}

interface Target {
  line: Rect
  beside: BlockModel
  where: Where
}

function targetAt(host: HTMLElement, at: Spot): Target | undefined {
  const card = nearest([...host.querySelectorAll<BlockComponent>('affine-note')], at.y)
  const block = card && blockAt(card, at)
  if (card && !block) {
    const { left, top, width } = card.getBoundingClientRect()
    return { line: new Rect(left, top, left + width, top + LINE), beside: card.model, where: 'inside' }
  }
  const target = block && calcDropTarget(new Point(at.x, at.y), block.model, block, [], 1, false)
  return target ? { line: target.rect, beside: target.modelState.model, where: target.placement === 'before' ? 'before' : 'after' } : undefined
}

/** The editor draws a line under whatever is dragged over it, as if it would take it. It takes files, in a note that can be edited. */
function lineForFilesOnly(std: BlockStdScope, host: HTMLElement): void {
  const { indicator } = std.get(FileDropExtension)
  host.addEventListener('dragover', ({ dataTransfer }) => {
    indicator.style.display = dataTransfer?.types.includes('Files') && !std.store.readonly ? '' : 'none'
  }, { capture: true })
}

export type AppDropMaker = (std: BlockStdScope, host: HTMLElement) => NoteAppDrop & { stop(): void }

export const appDropOnPage: AppDropMaker = (std, host) => {
  const line = new DropIndicator()
  host.ownerDocument.body.append(line)
  const out = () => { line.rect = null }
  return {
    over(at) {
      line.rect = targetAt(host, at)?.line ?? null
    },
    out,
    drop(at, place) {
      const target = targetAt(host, at)
      out()
      const made = target && putAppOnPage(std, place, target.beside, target.where)
      if (made) void goToApp(std, made)
    },
    stop: () => line.remove(),
  }
}

/** What may be dropped on the note, and where it says so. Without a maker it takes no app. */
export function watchDrops(std: BlockStdScope, host: HTMLElement, takesApps: AppDropMaker | null): { apps: NoteAppDrop | null; stop(): void } {
  lineForFilesOnly(std, host)
  const apps = takesApps?.(std, host) ?? null
  return { apps, stop: () => apps?.stop() }
}
