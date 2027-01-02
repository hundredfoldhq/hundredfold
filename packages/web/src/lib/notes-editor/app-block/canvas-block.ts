/** An app straight on the canvas: selected, moved and resized as what else is there, and used from the next press on. */
import { SelectedStyle } from '@blocksuite/affine/components/caption'
import { toGfxBlockComponent } from '@blocksuite/affine/std'
import { GfxViewInteractionExtension } from '@blocksuite/affine/std/gfx'
import { APP_BLOCK } from '@hundredfold/gateway-events'
import { html } from 'lit'
import type { StyleInfo } from 'lit/directives/style-map.js'
import type { NoteAppActions } from './apps'
import { AppBlockComponent, onControl } from './block'
import { LEAST, MOST } from './size'

const onBar = ({ target }: Event) => target instanceof Element && target.closest('[data-note-app-bar]') !== null

export class CanvasAppBlockComponent extends toGfxBlockComponent(AppBlockComponent) {
  protected override readonly onCanvas = true

  // The canvas draws round what is selected on it, and has no caret to stand beside this.
  protected override get selectedStyle() { return SelectedStyle.Background }
  protected override set selectedStyle(_) {}
  protected override get useZeroWidth() { return false }
  protected override set useZeroWidth(_) {}
  protected override get blockContainerStyles(): StyleInfo { return { margin: '0', height: '100%' } }
  protected override set blockContainerStyles(_) {}

  /** What is selected on the canvas is this, and nothing beside it. */
  private get alone(): boolean {
    const { selectedIds } = this.gfx.selection
    return selectedIds.length === 1 && selectedIds[0] === this.blockId
  }

  protected override select(): void {
    this.gfx.selection.set({ elements: [this.blockId], editing: false })
  }

  /** As for a card that is being written in: no handles, and no key moves or removes it. */
  protected override selectForUse(): void {
    super.selectForUse()
    this.gfx.selection.set({ elements: [this.blockId], editing: true })
  }

  protected override using(inUse: boolean): void {
    super.using(inUse)
    if (!inUse && this.alone && this.gfx.selection.editing) this.select()
  }

  /** Its size is where the canvas keeps it, and the upper left corner stays where it is. */
  protected override changed({ width, height, ...rest }: Parameters<NoteAppActions['change']>[0]): object {
    if (!width || !height) return rest
    const [x, y] = JSON.parse(this.model.props.xywh) as number[]
    return { ...rest, xywh: `[${x},${y},${width},${height}]` }
  }

  override connectedCallback(): void {
    super.connectedCallback()
    // Something else was selected, or nothing.
    this.disposables.add(this.gfx.selection.slots.updated.subscribe(() => {
      if (!this.alone || !this.gfx.selection.editing) this.stop()
    }))
  }

  /** Put back in a card, by an undo as well, it is no longer one of the things selected on the canvas. */
  override disconnectedCallback(): void {
    super.disconnectedCallback()
    const { selection } = this.gfx
    if (this.model.parent?.flavour === 'affine:surface' || !selection.has(this.blockId)) return
    selection.set({ elements: selection.selectedIds.filter((id) => id !== this.blockId), editing: false })
  }

  /** The canvas's, but for its own buttons. In use, one on the bar is the way out, and may be the start of a drag. */
  protected override pressed(event: Event): void {
    if (this.pressedOnStill(event)) return
    if (onControl(event)) event.stopPropagation()
    else if (event.type === 'pointerdown' && this.inUse$.peek()) {
      this.stop()
      this.select()
    }
  }

  protected override isLocked(): boolean {
    return this.model.isLocked()
  }

  protected override enter(): boolean {
    return this.alone && (this.store.readonly || !this.isLocked()) && super.enter()
  }

  /** A press on the app that is selected already. */
  pressedAgain(event: PointerEvent): boolean {
    return event.button === 0 && this.alone && !this.gfx.selection.editing && !this.model.isLocked() && !onBar(event) && this.goIn()
  }

  override renderGfxBlock(): unknown {
    return html`<div class="note-app-room" ?data-in-use=${this.inUse$.value} style="width:100%;height:100%">${this.place}</div>`
  }
}

export const appOnCanvas = GfxViewInteractionExtension<CanvasAppBlockComponent>(APP_BLOCK, {
  resizeConstraint: { minWidth: LEAST.width, minHeight: LEAST.height, maxWidth: MOST.width, maxHeight: MOST.height },
  handleRotate: () => ({ beforeRotate: (context) => context.set({ rotatable: false }) }),
  handleSelection: ({ view }) => ({
    onSelect: (context) => (!context.multiSelect && view.pressedAgain(context.event)) || context.default(context),
  }),
})
