import { FRAME_PAGE, FRAME_SANDBOX } from './protocol'
import { mountAppFrame, type FrameSpec, type MountedFrame } from './mount'

/** Makes a sandboxed frame for an app inside `container`. The sandbox is set before the frame has any document. */
export function createAppFrame(container: HTMLElement, spec: FrameSpec, title: string): MountedFrame & { element: HTMLIFrameElement } {
  const element = document.createElement('iframe')
  element.setAttribute('sandbox', FRAME_SANDBOX)
  element.setAttribute('allow', 'clipboard-write')
  element.setAttribute('data-app-frame', spec.appId)
  element.title = title
  element.className = 'block h-full w-full flex-1 border-0'
  const mounted = mountAppFrame(element, spec)
  element.src = FRAME_PAGE
  container.appendChild(element)
  return {
    element,
    setPath: mounted.setPath,
    dispose() {
      mounted.dispose()
      element.remove()
    },
  }
}
