/** An app on the page of a note: room for it, and edges to resize it by. What fills it is the screen's (apps.ts). */
import { CaptionedBlockComponent, SelectedStyle } from '@blocksuite/affine/components/caption'
import { BlockSelection } from '@blocksuite/affine/std'
import { appPlace } from '@hundredfold/gateway-events'
import { computed, signal } from '@preact/signals-core'
import { html, nothing } from 'lit'
import { styleMap, type StyleInfo } from 'lit/directives/style-map.js'
import { NoteAppsIdentifier, type NoteAppActions, type NoteAppView } from './apps'
import { APP_PLACE, AppKeys } from './keys'
import type { AppBlockModel } from './model'
import { step } from './move'
import { drawnSize, resized, type Edge, type Size } from './size'

const EDGES: readonly Edge[] = ['right', 'bottom', 'corner']
const PRESSES = ['pointerdown', 'mousedown', 'click', 'dblclick'] as const

export class AppBlockComponent extends CaptionedBlockComponent<AppBlockModel> {
  /** Made once, so that drawing the block again never moves the app's frame, which would start it afresh. */
  readonly place = document.createElement('div')
  private readonly inUse$ = signal(false)
  /** The size while an edge of it is held. */
  private readonly dragged$ = signal<Partial<Size> | null>(null)
  private stopShowing: (() => void) | undefined

  protected override get selectedStyle() { return SelectedStyle.Border }
  protected override set selectedStyle(_) {}
  // Room for the caret beside it, as at a picture.
  protected override get useZeroWidth() { return true }
  protected override set useZeroWidth(_) {}
  protected override get blockContainerStyles(): StyleInfo { return { margin: '14px 0' } }
  protected override set blockContainerStyles(_) {}

  get frame(): HTMLIFrameElement | null {
    return this.place.querySelector('iframe[data-app-frame]')
  }

  private get keys(): AppKeys {
    return this.std.get(AppKeys)
  }

  private select(): void {
    this.std.selection.setGroup('note', [this.std.selection.create(BlockSelection, { blockId: this.blockId })])
  }

  /** The box has the focus instead of the app. Firefox leaves it in a frame that is only told to let go of it. */
  private takeFocus(): void {
    this.place.focus({ preventScroll: true })
  }

  leave(): void {
    if (!this.isConnected) return
    this.takeFocus()
    this.keys.back()
    this.std.event.active = true
    this.select()
  }

  private using(inUse: boolean): void {
    this.inUse$.value = inUse
    if (!inUse) return
    this.keys.taken(this)
    // No words or blocks stay selected behind the app, for a key to act on later. An editor that is active takes the focus off what
    // has it as it clears words, and that is the app by now: so it is not active meanwhile, and the browser's own selection goes here.
    const { event, selection } = this.std
    const { active } = event
    event.active = false
    selection.clear(['text', 'block'])
    document.getSelection()?.removeAllRanges()
    event.active = active
  }

  /** A change to the note, as one step to undo. */
  private edit(change: () => void): void {
    if (this.store.readonly) return
    this.store.captureSync()
    change()
  }

  private actions(): NoteAppActions {
    return {
      using: (inUse) => this.using(inUse),
      leave: () => this.leave(),
      change: (props) => this.edit(() => this.store.updateBlock(this.model, props)),
      canMove: (by) => step(this.store, this.model, by) !== null,
      move: (by) => void this.move(by),
      remove: () => {
        this.edit(() => this.store.deleteBlock(this.model))
        // The menu it was chosen from is gone with it, and what is typed next is the note's.
        this.std.host.focus({ preventScroll: true })
        this.std.event.active = true
      },
    }
  }

  /** Moved, it is drawn anew. It is selected there and has the focus, and is brought on to the screen. */
  private async move(by: -1 | 1): Promise<void> {
    const { std, store, model } = this
    const to = step(store, model, by)
    if (!to) return
    this.edit(() => store.moveBlocks([model], to.parent, to.beside, to.before))
    await std.host.updateComplete
    const moved = std.view.getBlock(model.id)
    if (!(moved instanceof AppBlockComponent)) return
    moved.leave()
    moved.scrollIntoView({ block: 'nearest' })
  }

  private view() {
    const { app$, path$, part$ } = this.model.props
    return computed<NoteAppView>(() => ({
      block: this.blockId,
      place: appPlace(app$.value, path$.value, part$.value),
      readOnly: this.store.readonly$.value,
      inUse: this.inUse$.value,
    }))
  }

  override connectedCallback() {
    super.connectedCallback()
    this.contentEditable = 'false'
    this.place.className = APP_PLACE
    this.place.tabIndex = -1
    this.stopShowing = this.std.getOptional(NoteAppsIdentifier)?.show(this.place, this.view(), this.actions())
    // Somebody else changed it: it is pressed again before it is used again. What is typed meanwhile goes nowhere.
    this.disposables.add(this.store.slots.blockUpdated.subscribe((change) => {
      if (change.type === 'update' && change.id === this.blockId && !change.isLocal && this.inUse$.peek()) this.takeFocus()
    }))
    for (const type of PRESSES) this.disposables.addFromEvent(this.place, type, (event) => this.pressed(event))
    this.bindHotKey({ Enter: () => this.enter() })
  }

  override disconnectedCallback() {
    super.disconnectedCallback()
    this.stopShowing?.()
    // Moved or taken out while it was in use: what is typed next is for nothing, and not for the dashboard's shortcuts.
    if (this.inUse$.peek() && this.std.host.isConnected) this.std.host.parentElement?.closest<HTMLElement>('[tabindex]')?.focus({ preventScroll: true })
    this.inUse$.value = false
    this.keys.back(this)
  }

  /** A press in the box is its own, and none to put the caret by. One on its bar selects the block. */
  private pressed(event: Event): void {
    event.stopPropagation()
    if (event.type === 'click' && !(event.target as Element).closest('button, a, [role="menu"]')) this.select()
  }

  /** Into the app, from its selected block. */
  private enter(): boolean {
    if (!this.selected$.peek()) return false
    // In a note that can only be read, Enter is for this alone.
    if (!this.frame) return this.store.readonly
    // Not within the key press, when Firefox moves no focus into a frame.
    setTimeout(() => this.frame?.focus())
    return true
  }

  /** Drawn here alone until the edge is let go, and then written once. A finger that turns out to be scrolling changes nothing. */
  private resize(edge: Edge, event: PointerEvent): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget as HTMLElement
    handle.setPointerCapture(event.pointerId)
    const drawn = this.place.getBoundingClientRect()
    const room = this.getBoundingClientRect().width
    const stored = drawnSize(this.model.props.width, this.model.props.height).width
    const move = (now: PointerEvent) => {
      const by = { x: now.clientX - event.clientX, y: now.clientY - event.clientY }
      this.dragged$.value = by.x || by.y ? resized(edge, drawn, by, room, stored) : null
    }
    const cancel = () => { this.dragged$.value = null }
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointercancel', cancel)
      const size = this.dragged$.peek()
      if (size) this.edit(() => this.store.updateBlock(this.model, size))
      this.dragged$.value = null
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointercancel', cancel)
    handle.addEventListener('lostpointercapture', end, { once: true })
  }

  override renderBlock(): unknown {
    const { width$, height$ } = this.model.props
    const held = this.dragged$.value
    const { width, height } = drawnSize(held?.width ?? width$.value, held?.height ?? height$.value)
    const edge = (name: Edge) => html`<div class="note-app-edge" data-edge=${name} @pointerdown=${(event: PointerEvent) => this.resize(name, event)}></div>`
    return html`<div class="note-app-room" ?data-in-use=${this.inUse$.value} style=${styleMap({ width: width ? `${width}px` : '100%', height: `${height}px` })}>
      ${this.place}
      ${this.store.readonly$.value ? nothing : EDGES.map(edge)}
    </div>`
  }
}
