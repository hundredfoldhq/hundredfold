import { useCallback, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react"
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchRef } from "react-zoom-pan-pinch"
import type { ImageViewerHandle, ImageViewerStageProps, Swipe } from "./image-viewer"

/*
 * The one place react-zoom-pan-pinch is imported, so the library is a chunk of its own that loads with the first
 * picture shown (see image-viewer.tsx). It does the gestures: wheel and trackpad zoom around the pointer, pinch, drag,
 * and + / - / 0 and the arrows while the stage has focus. This file configures it, adds what it has no name for (fit,
 * actual size, a single tap or click that zooms and survives a touch screen, a swipe at fit), and reports the zoom to
 * the caller.
 */

/** Zoom ceiling when the picture is no bigger than its frame. A larger picture raises it to reach 1:1 and beyond. */
const DEFAULT_MAX_SCALE = 8
const HARD_MAX_SCALE = 64
/** What + / - and the zoom buttons add to or take from the zoom. */
const ZOOM_STEP = 0.5
const ANIMATION_MS = 150
const FIT_EPSILON = 0.01
/** How far a one-finger drag at fit has to travel to count as a swipe. */
const SWIPE_THRESHOLD = 88
/** A press that moved less than this is a tap (or a click); a press that moved further is a drag. */
const TAP_SLOP = 10
/** The zoom a tap goes to from fit. */
const TAP_SCALE = 2
/** How long a tap waits, so the mouse events a browser sends after a tap have passed before the zoom starts. */
const COMPAT_MOUSE_DELAY_MS = 60
/**
 * A tap snaps rather than glides. A quick second tap would cancel a glide where it stood (the library stops its
 * animation on any new press), leaving the picture at some zoom between fit and 2x.
 */
const TOGGLE_ANIMATION_MS = 0
/** What an arrow key moves a zoomed picture by, in pixels. */
const PAN_STEP = 50

type Point = { x: number; y: number }
type Api = RefObject<ReactZoomPanPinchRef | null>
type Handle = RefObject<ImageViewerHandle>

const isZoomed = (scale: number) => scale > 1 + FIT_EPSILON
const isActual = (scale: number, actual: number) => Math.abs(scale - actual) < 0.02 * actual

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
}

function classifySwipe(deltaX: number, deltaY: number): Swipe | null {
  if (deltaY > SWIPE_THRESHOLD && Math.abs(deltaY) > Math.abs(deltaX)) return "down"
  if (Math.abs(deltaX) > SWIPE_THRESHOLD && Math.abs(deltaX) > Math.abs(deltaY)) return deltaX < 0 ? "left" : "right"
  return null
}

/** The handle the zoom controls call, from the library's own controls and the picture's measurements. */
function useViewerHandle(api: Api, frame: RefObject<HTMLDivElement | null>, image: RefObject<HTMLImageElement | null>, scaleRef: RefObject<number>) {
  /** The zoom at which one picture pixel is one screen pixel, from the box the picture is drawn in at fit. */
  const actualScale = useCallback(() => {
    const element = image.current
    if (!element || !element.offsetWidth || !element.naturalWidth) return 1
    return Math.max(1, element.naturalWidth / element.offsetWidth)
  }, [image])
  const centre = useCallback((): Point => {
    const bounds = frame.current?.getBoundingClientRect()
    return bounds ? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 } : { x: 0, y: 0 }
  }, [frame])
  const handle = useRef<ImageViewerHandle>({ zoomIn() {}, zoomOut() {}, fit() {}, actualSize() {}, actualScale: () => 1, toggle() {} })
  handle.current = {
    zoomIn: () => void api.current?.zoomIn(ZOOM_STEP, ANIMATION_MS),
    zoomOut: () => void api.current?.zoomOut(ZOOM_STEP, ANIMATION_MS),
    fit: () => void api.current?.resetTransform(ANIMATION_MS),
    // One picture pixel per screen pixel; from there it goes back to fit. A picture shown whole already is at its own size.
    actualSize: () => {
      const target = actualScale()
      if (!isZoomed(target)) return
      if (isActual(scaleRef.current, target)) return void api.current?.resetTransform(ANIMATION_MS)
      const point = centre()
      void api.current?.zoomToPoint(target, point.x, point.y, ANIMATION_MS)
    },
    actualScale,
    toggle: (at) => {
      const point = at ?? centre()
      if (isZoomed(scaleRef.current)) void api.current?.resetTransform(TOGGLE_ANIMATION_MS)
      else void api.current?.zoomToPoint(TAP_SCALE, point.x, point.y, TOGGLE_ANIMATION_MS)
    },
  }
  return { handle, actualScale }
}

type KeyAction = (handle: ImageViewerHandle, pan: (x: number, y: number) => void) => void

const ZOOM_KEYS: Record<string, "zoomIn" | "zoomOut" | "fit"> = { "+": "zoomIn", "=": "zoomIn", "-": "zoomOut", _: "zoomOut", "0": "fit" }
const PAN_KEYS: Record<string, Point> = {
  ArrowLeft: { x: PAN_STEP, y: 0 },
  ArrowRight: { x: -PAN_STEP, y: 0 },
  ArrowUp: { x: 0, y: PAN_STEP },
  ArrowDown: { x: 0, y: -PAN_STEP },
}

/** A key a modal's window hears, as what to do with the picture; null for any other key. */
function windowKeyAction(key: string, zoomed: boolean): KeyAction | null {
  // Escape undoes a zoom first, and only at fit is it the caller's (a modal closes with it).
  if (key === "Escape") return zoomed ? (handle) => handle.fit() : null
  const zoom = ZOOM_KEYS[key]
  if (zoom) return (handle) => handle[zoom]()
  // At fit an arrow belongs to the caller (a gallery steps with it); zoomed in it moves the picture.
  const pan = zoomed ? PAN_KEYS[key] : undefined
  return pan ? (_handle, panBy) => panBy(pan.x, pan.y) : null
}

function isPlainKey(event: KeyboardEvent): boolean {
  return !(event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || isEditable(event.target))
}

/**
 * A modal owns the keyboard while it is up, so it listens on the window; anything sharing the screen (a tab beside a
 * chat) uses the library's own handler, which hears keys only while the stage has focus.
 */
function useWindowKeys(keys: "element" | "window", api: Api, handle: Handle, scaleRef: RefObject<number>) {
  useEffect(() => {
    if (keys !== "window") return
    const onKeyDown = (event: KeyboardEvent) => {
      const action = isPlainKey(event) ? windowKeyAction(event.key, isZoomed(scaleRef.current)) : null
      if (!action) return
      action(handle.current, (x, y) => void api.current?.panBy(x, y, 100))
      event.preventDefault()
      // A zoomed picture takes the Escape that would otherwise close the modal around it.
      if (event.key === "Escape") event.stopPropagation()
    }
    // Capture, so that the Escape a zoomed picture takes never reaches the dialog's own handler.
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [keys, api, handle, scaleRef])
}

/** Whether a screen point is on the picture as drawn. The library gives its picture `pointer-events: none`, so a press never names the `<img>` itself. */
function pointIsOn(element: HTMLElement | null, x: number, y: number): boolean {
  const box = element?.getBoundingClientRect()
  return box !== undefined && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
}

type Press = { id: number; x: number; y: number; zoomed: boolean; multi: boolean; onImage: boolean }
type StageEvent = ReactPointerEvent<HTMLDivElement>

/**
 * Pointer events on the stage, beside the library's: a tap or click on the picture toggles between fit and 2x, and a
 * one-finger drag at fit is a swipe the caller may take. A press that travels past the slop is a drag (the library
 * pans with it) and never a tap; a press on the empty frame around the picture is not a tap on the picture. The
 * library's own double tap is off: the mouse events a browser sends after a tap reach it just as its zoom animation
 * starts, and cancel it.
 */
function usePointerGestures(scaleRef: RefObject<number>, handle: Handle, image: RefObject<HTMLImageElement | null>, onSwipe: ((swipe: Swipe) => void) | undefined) {
  const press = useRef<Press | null>(null)
  const pointers = useRef(new Set<number>())
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const tap = (point: Point) => {
    // A tap while the last one's zoom has yet to start is the same click twice, not a toggle back.
    if (timer.current !== undefined) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      handle.current.toggle(point)
    }, COMPAT_MOUSE_DELAY_MS)
  }
  const onPointerDown = (event: StageEvent) => {
    // Only the primary button (or a touch or pen) presses the picture: a right click is the context menu's, a middle click the browser's.
    if (event.button !== 0) return
    // Keep the gesture's events coming when the pointer leaves the stage, so a drag released outside still ends.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      // Synthetic pointers have no browser capture target; their events still reach the stage.
    }
    pointers.current.add(event.pointerId)
    if (pointers.current.size > 1) {
      if (press.current) press.current.multi = true
      return
    }
    const onImage = pointIsOn(image.current, event.clientX, event.clientY)
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, zoomed: isZoomed(scaleRef.current), multi: false, onImage }
  }
  const onPointerUp = (event: StageEvent) => {
    pointers.current.delete(event.pointerId)
    const start = press.current
    if (!start || start.id !== event.pointerId) return
    press.current = null
    if (start.multi) return
    const deltaX = event.clientX - start.x
    const deltaY = event.clientY - start.y
    if (Math.hypot(deltaX, deltaY) < TAP_SLOP) return start.onImage ? tap({ x: event.clientX, y: event.clientY }) : undefined
    const swipe = onSwipe && !start.zoomed ? classifySwipe(deltaX, deltaY) : null
    if (swipe) onSwipe?.(swipe)
  }
  const onPointerCancel = (event: StageEvent) => {
    pointers.current.delete(event.pointerId)
    if (press.current?.id === event.pointerId) press.current = null
  }
  return { onPointerDown, onPointerUp, onPointerCancel }
}

/** Where the stage has the keyboard rather than a modal's window, Escape puts a zoomed picture back at fit. */
function escapeToFit(scaleRef: RefObject<number>, handle: Handle) {
  return (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !isZoomed(scaleRef.current) || !isPlainKey(event.nativeEvent)) return
    handle.current.fit()
    event.preventDefault()
    event.stopPropagation()
  }
}

/** The zoom the stage last reported, for rendering and (through the ref) for handlers that must not re-bind per frame. */
function useScale(onScaleChange: ((scale: number) => void) | undefined) {
  const [scale, setScale] = useState(1)
  const scaleRef = useRef(1)
  const report = (next: number) => {
    const rounded = Math.round(next * 100) / 100
    scaleRef.current = rounded
    setScale(rounded)
    onScaleChange?.(rounded)
  }
  return { scale, scaleRef, report }
}

/** Gives the caller's controls a handle that always calls the latest handlers. */
function usePublishedHandle(handleRef: ImageViewerStageProps["handleRef"], handle: Handle) {
  useImperativeHandle(handleRef, () => ({
    zoomIn: () => handle.current.zoomIn(),
    zoomOut: () => handle.current.zoomOut(),
    fit: () => handle.current.fit(),
    actualSize: () => handle.current.actualSize(),
    actualScale: () => handle.current.actualScale(),
    toggle: (at) => handle.current.toggle(at),
  }), [handle])
}

/** What a loaded picture tells the stage: a larger one raises the zoom ceiling to reach 1:1 and beyond, and the caller is told where 1:1 is. */
function useImageLoad(frame: RefObject<HTMLDivElement | null>, image: RefObject<HTMLImageElement | null>, actualScale: () => number, setMaxScale: (max: number) => void, onActualScaleChange: ((scale: number) => void) | undefined) {
  const measure = () => {
    setMaxScale(Math.min(HARD_MAX_SCALE, Math.max(DEFAULT_MAX_SCALE, Math.ceil(actualScale() * 2))))
    onActualScaleChange?.(actualScale())
  }
  // Where 1:1 is depends on how big the frame draws the picture, so it is measured again when the frame is resized
  // (a window, a split pane, a rotated phone), once the picture is in.
  const latest = useRef(measure)
  latest.current = measure
  useEffect(() => {
    const element = frame.current
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => { if (image.current?.naturalWidth) latest.current() })
    observer.observe(element)
    return () => observer.disconnect()
  }, [frame, image])
  return measure
}

export default function ImageViewerStage({ src, alt, keys, label, stageTestId, imageTestId, handleRef, onScaleChange, onActualScaleChange, onSwipe, onError }: ImageViewerStageProps) {
  const api = useRef<ReactZoomPanPinchRef | null>(null)
  const image = useRef<HTMLImageElement | null>(null)
  const frame = useRef<HTMLDivElement | null>(null)
  const [maxScale, setMaxScale] = useState(DEFAULT_MAX_SCALE)
  const { scale, scaleRef, report } = useScale(onScaleChange)
  const { handle, actualScale } = useViewerHandle(api, frame, image, scaleRef)
  usePublishedHandle(handleRef, handle)
  useWindowKeys(keys, api, handle, scaleRef)
  const onLoad = useImageLoad(frame, image, actualScale, setMaxScale, onActualScaleChange)
  const gestures = { ...usePointerGestures(scaleRef, handle, image, onSwipe), onKeyDown: escapeToFit(scaleRef, handle) }

  return (
    <div ref={frame} className="absolute inset-0">
      <TransformWrapper
        ref={api}
        minScale={1}
        maxScale={maxScale}
        limitToBounds
        centerOnInit
        wheel={{ step: 0.005 }}
        doubleClick={{ disabled: true }}
        keyboard={{ disabled: keys !== "element", zoomStep: ZOOM_STEP, panStep: PAN_STEP, animationTime: 100 }}
        onTransform={(_ref, state) => report(state.scale)}
      >
        <TransformComponent
          wrapperClass={`focus-outline outline-none ${isZoomed(scale) ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
          wrapperStyle={{ width: "100%", height: "100%", touchAction: "none" }}
          contentStyle={{ width: "100%", height: "100%", display: "flex", flexWrap: "nowrap", alignItems: "center", justifyContent: "center" }}
          wrapperProps={{ role: "group", "aria-label": label, ...(stageTestId ? { "data-testid": stageTestId } : {}), ...gestures }}
        >
          {/* Always an <img>, never a document: an SVG here cannot run script. */}
          <img
            ref={image}
            data-testid={imageTestId}
            data-zoom={String(scale)}
            src={src}
            alt={alt}
            decoding="async"
            draggable={false}
            onError={onError}
            onLoad={onLoad}
            className="block max-h-full max-w-full select-none object-contain"
          />
        </TransformComponent>
      </TransformWrapper>
    </div>
  )
}
