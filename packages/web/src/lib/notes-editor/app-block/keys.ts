/**
 * Whose the keys are. The editor hears them for the whole page, wherever the focus is, and would take one for the note while an app
 * in it is being used. So it is given none from the moment an app is in use until the person is back in the note: by a press in it, by
 * the focus coming to it, or by Escape. An app that is taken down or moved holds them no longer. Escape is the way back only until
 * the person is somewhere else in the dashboard: there it is not the app's.
 */
import { LifeCycleWatcher } from '@blocksuite/affine/std'
import { signal, type ReadonlySignal } from '@preact/signals-core'

/** What a person does with the keyboard, as the editor names it. */
const KEYS = new Set(['keyDown', 'keyUp', 'keyPress', 'beforeInput', 'compositionStart', 'compositionUpdate', 'compositionEnd', 'copy', 'cut', 'paste'])

export const APP_PLACE = 'note-app-place'

/** An app in the note, as much of it as is asked here. */
export interface UsedApp {
  /** Its frame, while it has one. */
  readonly frame: HTMLElement | null
  readonly blockId: string
  readonly inUse$: ReadonlySignal<boolean>
  /** The person is back in the note. */
  leave(): void
  /** Somebody else has come between: it is no longer in use, and the person is not in the note either. */
  stop(): void
}

const placeOf = (target: EventTarget | null) => (target instanceof Element ? target.closest(`.${APP_PLACE}`) : null)

/** In an app's box, and not on the box itself, which has the focus for the note once the person has come out of the app. */
const isInside = (target: EventTarget | null) => {
  const place = placeOf(target)
  return place !== null && place !== target
}

/** The app itself, or the stops for Tab at its edges: no part of the note. */
const isApp = (target: EventTarget | null) => target instanceof Element && placeOf(target) !== null && target.matches(`iframe, [data-app-edge], .${APP_PLACE}`)

export class AppKeys extends LifeCycleWatcher {
  static override readonly key = 'note-app-keys'

  /** The one that has the keys. */
  readonly used$ = signal<UsedApp | null>(null)
  /** The person has been nowhere else since. */
  private near = false
  private stop: (() => void) | undefined

  taken(app: UsedApp): void {
    this.used$.value = app
    this.near = true
  }

  /** The note's again, or those of no app any more. Given an app, only if it was that one's. */
  back(app = this.used$.peek()): void {
    if (this.used$.peek() === app) this.used$.value = null
  }

  /** Whether a key is an app's and not the note's: one is in use, or was until somebody else came between, or it has a button's focus. */
  holds(event: Event): boolean {
    return isInside(event.target) || Boolean(this.used$.peek()?.frame)
  }

  override mounted(): void {
    const { event: dispatcher, host } = this.std
    const run = dispatcher.run
    dispatcher.run = (name, context, runners) => {
      if (KEYS.has(name) && this.refuses(context.get('defaultState').event)) return
      run.call(dispatcher, name, context, runners)
    }
    const focused = (event: Event) => { if (!isApp(event.target)) this.back() }
    const pressed = () => this.back()
    const page = host.ownerDocument
    const elsewhere = (event: Event) => { if (event.target instanceof Node && !host.contains(event.target)) this.near = false }
    host.addEventListener('focusin', focused, true)
    host.addEventListener('pointerdown', pressed, true)
    for (const type of ['focusin', 'pointerdown']) page.addEventListener(type, elsewhere, true)
    this.stop = () => {
      host.removeEventListener('focusin', focused, true)
      host.removeEventListener('pointerdown', pressed, true)
      for (const type of ['focusin', 'pointerdown']) page.removeEventListener(type, elsewhere, true)
    }
  }

  override unmounted(): void {
    this.stop?.()
    this.used$.value = null
  }

  private refuses(event: Event): boolean {
    // A button in an app's bar, or what else the screen draws in its box.
    if (isInside(event.target)) return true
    const used = this.used$.peek()
    if (!used?.frame) {
      this.used$.value = null
      return false
    }
    if (event.type === 'keydown' && (event as KeyboardEvent).key === 'Escape' && this.near) used.leave()
    return true
  }
}
