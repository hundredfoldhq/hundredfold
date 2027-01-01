import { mountAppFrame, type FrameSpec, type MountedFrame } from './mount'
import { makeSeat } from './seat'

/** Makes a sandboxed frame for an app inside `container`. */
export function createAppFrame(container: HTMLElement, spec: FrameSpec, title: string): MountedFrame & { element: HTMLIFrameElement } {
  const seat = makeSeat(title, { seated: () => mounted.seated(), loaded: () => mounted.loaded() })
  const { element } = seat
  element.setAttribute('data-app-frame', spec.appId)
  element.className = 'block h-full w-full flex-1 border-0'
  const mounted = mountAppFrame(seat, spec)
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
