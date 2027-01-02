/**
 * What is typed while the note has the focus and no caret is no shortcut of the dashboard's. That is so with a block selected, when the
 * focus is on the editor itself, and once a person is done with an app in the note, when it is on the app's box. The dashboard goes by
 * whether a field has the focus, and neither is one. It listens at the window, and the editor at the document, which hears it first.
 */
import { LifeCycleWatcher } from '@blocksuite/affine/std'
import { APP_PLACE } from './app-block/keys'

const isTyped = (event: KeyboardEvent) => event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey

export class TypedKeys extends LifeCycleWatcher {
  static override readonly key = 'note-typed-keys'

  private stop: (() => void) | undefined

  override mounted(): void {
    const { host } = this.std
    const typed = (event: KeyboardEvent) => {
      const at = event.target
      if (isTyped(event) && (at === host || (at instanceof Element && at.matches(`.${APP_PLACE}`) && host.contains(at)))) event.stopPropagation()
    }
    host.ownerDocument.addEventListener('keydown', typed)
    this.stop = () => host.ownerDocument.removeEventListener('keydown', typed)
  }

  override unmounted(): void {
    this.stop?.()
  }
}
