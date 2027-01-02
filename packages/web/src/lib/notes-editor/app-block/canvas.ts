/** All that only a canvas needs for its apps (see `canvas-parts.ts` above this folder). */
import { ViewExtensionProvider, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { STILL } from './block'
import { appOnCanvas, CanvasAppBlockComponent } from './canvas-block'
import { AppPaste, appsByHandle } from './canvas-put'
import { appInUse } from './canvas-use'

export { appDropOnCanvas } from './canvas-put'

export class AppCanvasViewExtension extends ViewExtensionProvider {
  override name = 'note-app-on-canvas'

  override effect() {
    super.effect()
    if (!customElements.get('note-app-on-canvas')) customElements.define('note-app-on-canvas', CanvasAppBlockComponent)
  }

  override setup(context: ViewExtensionContext) {
    super.setup(context)
    context.register([appOnCanvas, AppPaste])
  }
}

export function appsOnCanvas(std: BlockStdScope, host: HTMLElement): () => void {
  if (std.store.readonly) host.dataset[STILL] = ''
  const stops = [appInUse(std), appsByHandle(std)]
  return () => { for (const stop of stops) stop() }
}
