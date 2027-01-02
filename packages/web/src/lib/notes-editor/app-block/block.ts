/** An app on the page of a note, or in a card: room for it, and edges to resize it by. What fills it is the screen's (apps.ts). */
import { CaptionedBlockComponent, SelectedStyle } from '@blocksuite/affine/components/caption'
import { BlockSelection } from '@blocksuite/affine/std'
import { appPlace } from '@hundredfold/gateway-events'
import { computed, signal } from '@preact/signals-core'
import { html, nothing } from 'lit'
import { styleMap, type StyleInfo } from 'lit/directives/style-map.js'
import { NoteAppsIdentifier, type NoteAppActions, type NoteAppView } from './apps'
import { APP_PLACE, AppKeys, type UsedApp } from './keys'
import type { AppBlockModel } from './model'
import { step } from './move'
import { drawnSize, resized, type Edge, type Size } from './size'

const EDGES: readonly Edge[] = ['right', 'bottom', 'corner']
const PRESSES = ['pointerdown', 'mousedown', 'click', 'dblclick'] as const

/** How far the pointer may slip, in a press that is no drag. */
const TAP = 5

/** A canvas that is only looked at, as on a phone. */
const LOOKED_AT = '.human-note[data-canvas-view-only]'
/** A canvas nothing can be changed on, which has nothing to select (canvas.ts). */
export const STILL = 'canvasStill'
/** What in an app's box takes its own presses. */
const CONTROLS = 'button, a, [role="menu"]'

export const onControl = ({ target }: Event) => target instanceof Element && target.closest(CONTROLS) !== null

export class AppBlockComponent extends CaptionedBlockComponent<AppBlockModel> implements UsedApp {
  /** Made once, so that drawing the block again never moves the app's frame, which would start it afresh. */
  readonly place = document.createElement('div')
  readonly inUse$ = signal(false)
  /** It stands on the canvas itself, which selects, moves and resizes it. */
  protected readonly onCanvas: boolean = false
  /** The size while an edge of it is held. */
  private readonly dragged$ = signal<Partial<Size> | null>(null)
  private stopShowing: (() => void) | undefined
  private downAt = { x: 0, y: 0 }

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

  protected get keys(): AppKeys {
    return this.std.get(AppKeys)
  }

  protected select(): void {
    // On a canvas nothing can be changed on, the card it is in is not chosen first, which would let go of what was.
    if (this.store.readonly) this.std.selection.clear(['surface'])
    this.std.selection.setGroup('note', [this.std.selection.create(BlockSelection, { blockId: this.blockId })])
  }

  /** The box has the focus instead of the app. Firefox leaves it in a frame that is only told to let go of it. */
  private takeFocus(): void {
    this.place.focus({ preventScroll: true })
    if (document.activeElement === this.place) return
    // To Firefox a box that had it last before the app did has it still, until something else has.
    const between = document.createElement('span')
    between.tabIndex = -1
    between.dataset.appEdge = ''
    this.place.append(between)
    between.focus({ preventScroll: true })
    this.place.focus({ preventScroll: true })
    between.remove()
  }

  leave(): void {
    if (!this.isConnected) return
    this.takeFocus()
    this.keys.back()
    this.std.event.active = true
    this.select()
  }

  /** It is pressed again before it is used again. What is typed meanwhile goes nowhere. */
  stop(): void {
    if (this.inUse$.peek()) this.takeFocus()
  }

  /** What is selected while the app is in use: none of the note's words or blocks, for a key to act on later. */
  protected selectForUse(): void {
    this.std.selection.clear(['text', 'block'])
  }

  protected using(inUse: boolean): void {
    this.inUse$.value = inUse
    if (!inUse) return
    this.keys.taken(this)
    // An editor that is active takes the focus off what has it as it clears words, and that is the app by now: so it is not active
    // meanwhile, and the browser's own selection goes here.
    const { event } = this.std
    const { active } = event
    event.active = false
    this.selectForUse()
    document.getSelection()?.removeAllRanges()
    event.active = active
  }

  /** What is written for a change that is asked for. */
  protected changed(props: Parameters<NoteAppActions['change']>[0]): object {
    return props
  }

  /** Held in place on the canvas, until somebody unlocks it. */
  protected isLocked(): boolean {
    return false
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
      change: (props) => this.edit(() => this.store.updateBlock(this.model, this.changed(props))),
      isLocked: () => this.isLocked(),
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
  async move(by: -1 | 1): Promise<void> {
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
    const lookedAt = this.closest(LOOKED_AT) !== null
    return computed<NoteAppView>(() => ({
      block: this.blockId,
      place: appPlace(app$.value, path$.value, part$.value),
      readOnly: this.store.readonly$.value,
      inUse: this.inUse$.value,
      onCanvas: this.onCanvas,
      lookedAt,
    }))
  }

  override connectedCallback() {
    super.connectedCallback()
    this.contentEditable = 'false'
    this.place.className = APP_PLACE
    this.place.tabIndex = -1
    this.stopShowing = this.std.getOptional(NoteAppsIdentifier)?.show(this.place, this.view(), this.actions())
    // Somebody else changed it.
    this.disposables.add(this.store.slots.blockUpdated.subscribe((change) => {
      if (change.type === 'update' && change.id === this.blockId && !change.isLocal) this.stop()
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
  protected pressed(event: Event): void {
    if (this.pressedOnStill(event)) return
    event.stopPropagation()
    if (event.type === 'click' && !onControl(event)) this.select()
  }

  /** On a canvas where nothing can be changed a press uses the app at once, and a drag that starts on it is the canvas's. */
  protected pressedOnStill(event: Event): boolean {
    if (!this.store.readonly || this.closest<HTMLElement>('.human-note')?.dataset[STILL] === undefined) return false
    const { clientX: x, clientY: y } = event as MouseEvent
    if (event.type === 'pointerdown') this.downAt = { x, y }
    if (onControl(event)) {
      // On a phone its one button fills it, and a finger that starts there may be about to move the canvas.
      if (event.type === 'click' || !this.closest(LOOKED_AT)) event.stopPropagation()
    } else if (event.type === 'click' && Math.hypot(x - this.downAt.x, y - this.downAt.y) <= TAP) this.goIn()
    return true
  }

  /** Gives the app the keyboard. False where none is running. */
  goIn(): boolean {
    if (!this.frame) return false
    // Not within the press, when Firefox moves no focus into a frame.
    setTimeout(() => this.frame?.focus())
    return true
  }

  /** Into the app, from its selected block. In a note that can only be read, Enter is for this alone. */
  protected enter(): boolean {
    return this.selected$.peek() && (this.goIn() || this.store.readonly)
  }

  /** Drawn here alone until the edge is let go, and then written once. A finger that turns out to be scrolling changes nothing. */
  private resize(edge: Edge, event: PointerEvent): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget as HTMLElement
    handle.setPointerCapture(event.pointerId)
    const drawn = { width: this.place.offsetWidth, height: this.place.offsetHeight }
    const room = this.offsetWidth
    // In a card on the canvas it is drawn at the canvas's zoom, and the pointer moves on the screen.
    const zoom = this.getBoundingClientRect().width / room || 1
    const stored = drawnSize(this.model.props.width, this.model.props.height).width
    const move = (now: PointerEvent) => {
      const by = { x: (now.clientX - event.clientX) / zoom, y: (now.clientY - event.clientY) / zoom }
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
    // The editor's own ring round a selected block. In use it has another.
    const look = `note-app-room${this.selected$.value && !this.inUse$.value ? ' selected-style' : ''}`
    return html`<div class=${look} ?data-in-use=${this.inUse$.value} style=${styleMap({ width: width ? `${width}px` : '100%', height: `${height}px` })}>
      ${this.place}
      ${this.store.readonly$.value ? nothing : EDGES.map(edge)}
    </div>`
  }
}
