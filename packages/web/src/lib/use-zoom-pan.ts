import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react"
import { MIN_ZOOM, clampZoom, midpoint, panAroundPoint, pointDistance, type Point } from "@/lib/zoom-pan"

type Gesture =
  | { kind: "drag"; pointerId: number; start: Point; zoom: number; pan: Point }
  | {
      kind: "pinch"
      pointerIds: [number, number]
      startDistance: number
      startMidpoint: Point
      startZoom: number
      startPan: Point
      imageCenter: Point
    }

/** How far a one-finger drag at fit has to travel to count as a swipe. */
export const SWIPE_THRESHOLD = 88

export type Swipe = "down" | "left" | "right"

export interface ZoomPanOptions {
  /** A drag at fit that travelled past the threshold. Without it, a drag at fit just springs back. */
  onSwipe?: (swipe: Swipe) => void
  /**
   * Where + / - / 0 are heard. `window` is for a modal that owns the keyboard while it is up; `element` is for
   * anything sharing the screen (a tab beside a chat), which must only hear keys while it has focus.
   */
  keys?: "window" | "element"
}

function centreOf(element: Element): Point {
  const bounds = element.getBoundingClientRect()
  return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
}

function releaseCapture(element: Element, pointerId: number) {
  try {
    element.releasePointerCapture?.(pointerId)
  } catch {
    // Capture may already be gone after a synthetic gesture or interrupted touch.
  }
}

type View = { zoom: number; pan: Point }
type SetView = { setZoom: (zoom: number) => void; setPan: (pan: Point) => void; setDragging: (dragging: boolean) => void }

/** + / - / 0. Returns the handler; with `window`, also listens there while mounted. */
function useZoomKeys(keys: "window" | "element", adjustZoom: (delta: number) => void, reset: () => void) {
  const onKey = useCallback((event: Pick<KeyboardEvent, "key" | "preventDefault" | "ctrlKey" | "metaKey" | "altKey">) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === "+" || event.key === "=") adjustZoom(0.5)
    else if (event.key === "-" || event.key === "_") adjustZoom(-0.5)
    else if (event.key === "0") reset()
    else return
    event.preventDefault()
  }, [adjustZoom, reset])

  useEffect(() => {
    if (keys !== "window") return
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [keys, onKey])

  return onKey
}

/** Ctrl-wheel (and a trackpad pinch, which arrives as one) zooms around the pointer and keeps the page from zooming. */
function useWheelZoom(image: HTMLImageElement | null, view: { current: View }, set: SetView) {
  const { setZoom, setPan } = set
  useEffect(() => {
    if (!image) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      const { zoom: startZoom, pan: startPan } = view.current
      const point = { x: event.clientX, y: event.clientY }
      const nextZoom = clampZoom(startZoom * Math.exp(-event.deltaY * 0.002))
      setPan(panAroundPoint({ startPan, startZoom, nextZoom, startPoint: point, nextPoint: point, imageCenter: centreOf(image) }))
      setZoom(nextZoom)
    }
    image.addEventListener("wheel", onWheel, { passive: false })
    return () => image.removeEventListener("wheel", onWheel)
  }, [image, view, setZoom, setPan])
}

function startGesture(pointers: Map<number, Point>, pointer: { id: number; point: Point }, view: View, image: Element): Gesture {
  const active = [...pointers.entries()]
  if (active.length < 2) return { kind: "drag", pointerId: pointer.id, start: pointer.point, zoom: view.zoom, pan: view.pan }
  const [[firstId, first], [secondId, second]] = active
  return {
    kind: "pinch",
    pointerIds: [firstId, secondId],
    startDistance: Math.max(1, pointDistance(first, second)),
    startMidpoint: midpoint(first, second),
    startZoom: view.zoom,
    startPan: view.pan,
    imageCenter: centreOf(image),
  }
}

function moveGesture(current: Gesture, pointers: Map<number, Point>, pointerId: number, set: SetView) {
  if (current.kind === "drag") {
    const now = pointers.get(pointerId)
    if (current.pointerId !== pointerId || !now) return
    set.setPan({ x: current.pan.x + now.x - current.start.x, y: current.pan.y + now.y - current.start.y })
    return
  }
  const first = pointers.get(current.pointerIds[0])
  const second = pointers.get(current.pointerIds[1])
  if (!first || !second) return
  const nextZoom = clampZoom(current.startZoom * pointDistance(first, second) / current.startDistance)
  set.setZoom(nextZoom)
  set.setPan(panAroundPoint({
    startPan: current.startPan,
    startZoom: current.startZoom,
    nextZoom,
    startPoint: current.startMidpoint,
    nextPoint: midpoint(first, second),
    imageCenter: current.imageCenter,
  }))
}

/** A drag that ended at fit: a swipe past the threshold, else it springs back to centre. */
function endDragAtFit(current: Extract<Gesture, { kind: "drag" }>, end: Point, onSwipe: ((swipe: Swipe) => void) | undefined, set: SetView) {
  const deltaX = end.x - current.start.x
  const deltaY = end.y - current.start.y
  if (onSwipe && deltaY > SWIPE_THRESHOLD && Math.abs(deltaY) > Math.abs(deltaX)) onSwipe("down")
  else if (onSwipe && Math.abs(deltaX) > SWIPE_THRESHOLD && Math.abs(deltaX) > Math.abs(deltaY)) onSwipe(deltaX < 0 ? "left" : "right")
  else set.setPan({ x: 0, y: 0 })
}

/** One finger pans (or swipes, at fit); two pinch around their midpoint. */
function usePointerZoom(view: { current: View }, set: SetView, onSwipe: ((swipe: Swipe) => void) | undefined) {
  const pointers = useRef(new Map<number, Point>())
  const gesture = useRef<Gesture | null>(null)
  const clear = useCallback(() => {
    pointers.current.clear()
    gesture.current = null
  }, [])
  const end = (event: ReactPointerEvent<HTMLImageElement>) => {
    pointers.current.delete(event.pointerId)
    gesture.current = null
    set.setDragging(false)
  }
  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLImageElement>) => {
      const point = { x: event.clientX, y: event.clientY }
      pointers.current.set(event.pointerId, point)
      set.setDragging(true)
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        // Synthetic pointers have no browser capture target; their events still reach this image.
      }
      gesture.current = startGesture(pointers.current, { id: event.pointerId, point }, view.current, event.currentTarget)
      if (gesture.current.kind === "pinch") event.preventDefault()
    },
    onPointerMove: (event: ReactPointerEvent<HTMLImageElement>) => {
      if (!pointers.current.has(event.pointerId)) return
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (gesture.current) moveGesture(gesture.current, pointers.current, event.pointerId, set)
    },
    onPointerUp: (event: ReactPointerEvent<HTMLImageElement>) => {
      const current = gesture.current
      if (current?.kind === "drag" && current.pointerId === event.pointerId && current.zoom === MIN_ZOOM) {
        endDragAtFit(current, { x: event.clientX, y: event.clientY }, onSwipe, set)
      }
      end(event)
      releaseCapture(event.currentTarget, event.pointerId)
    },
    onPointerCancel: (event: ReactPointerEvent<HTMLImageElement>) => {
      end(event)
      if (view.current.zoom === MIN_ZOOM) set.setPan({ x: 0, y: 0 })
    },
  }
  return { handlers, clear }
}

/**
 * Zoom and pan for one picture: pinch, ctrl-wheel (a trackpad pinch arrives as one), + / - / 0, double-click, and a
 * drag to pan once zoomed. The arithmetic is lib/zoom-pan.ts; this is the one place that turns input into it, so the
 * lightbox and the file viewer zoom the same way.
 *
 * Spread `imageProps` on the `<img>` and give it `imageRef`; with `keys: "element"`, spread `keyProps` on a focusable
 * box around it.
 */
export function useZoomPan({ onSwipe, keys = "element" }: ZoomPanOptions = {}) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  // Native listeners and gestures read the latest view through this rather than re-binding on every frame.
  const view = useRef<View>({ zoom, pan })
  view.current = { zoom, pan }
  const set = useMemo<SetView>(() => ({ setZoom, setPan, setDragging }), [])
  const pointer = usePointerZoom(view, set, onSwipe)
  const { clear } = pointer

  const reset = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setDragging(false)
    clear()
  }, [clear])
  const adjustZoom = useCallback((delta: number) => setZoom((current) => clampZoom(current + delta)), [])
  const toggleZoom = useCallback(() => setZoom((current) => current === 1 ? 2 : 1), [])

  // Back at fit there is nowhere to pan to.
  useEffect(() => {
    if (zoom === MIN_ZOOM) setPan({ x: 0, y: 0 })
  }, [zoom])

  const onKey = useZoomKeys(keys, adjustZoom, reset)
  useWheelZoom(image, view, set)

  return {
    zoom,
    pan,
    dragging,
    reset,
    toggleZoom,
    imageRef: setImage,
    keyProps: { tabIndex: 0, onKeyDown: (event: ReactKeyboardEvent) => onKey(event) },
    imageProps: {
      "data-zoom": String(zoom),
      draggable: false,
      onDoubleClick: toggleZoom,
      ...pointer.handlers,
      style: { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, touchAction: "none" as const },
    },
  }
}
