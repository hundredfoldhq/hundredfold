import { useCallback, useEffect, useImperativeHandle, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react"
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchRef } from "react-zoom-pan-pinch"
import type { ImageViewerHandle, ImageViewerStageProps, Swipe } from "./image-viewer"

/*
 * The one place react-zoom-pan-pinch is imported, so the library is a chunk of its own that loads with the first
 * picture shown (see image-viewer.tsx). It does the gestures: wheel and trackpad zoom around the pointer, pinch, drag,
 * and + / - / 0 and the arrows while the stage has focus. This file configures it, adds what it has no name for (fit,
 * actual size, a double tap that survives a touch screen, a swipe at fit), and reports the zoom to the caller.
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
/** A press that moved less than this is a tap; two taps this close in time and place are a double tap. */
const TAP_SLOP = 10
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_DISTANCE = 30
/** The zoom a double tap goes to from fit. */
const DOUBLE_TAP_SCALE = 2
/** How long a double tap waits, so the mouse events a browser sends after a tap have passed before the zoom starts. */
const COMPAT_MOUSE_DELAY_MS = 60
/**
 * A double tap snaps rather than glides. A third quick tap would cancel a glide where it stood (the library stops its
 * animation on any new press), leaving the picture at some zoom between fit and 2x.
 */
const TOGGLE_ANIMATION_MS = 0
/** What an arrow key moves a zoomed picture by, in pixels. */
const PAN_STEP = 50

type Point = { x: number; y: number }
type Api = RefObject<ReactZoomPanPinchRef | null>
type Handle = RefObject<ImageViewerHandle>

const isZoomed = (scale: number) => scale > 1 + FIT_EPSILON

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
  const handle = useRef<ImageViewerHandle>({ zoomIn() {}, zoomOut() {}, fit() {}, actualSize() {}, toggle() {} })
  handle.current = {
    zoomIn: () => void api.current?.zoomIn(ZOOM_STEP, ANIMATION_MS),
    zoomOut: () => void api.current?.zoomOut(ZOOM_STEP, ANIMATION_MS),
    fit: () => void api.current?.resetTransform(ANIMATION_MS),
    actualSize: () => {
      const target = actualScale()
      const point = centre()
      if (isZoomed(target)) void api.current?.zoomToPoint(target, point.x, point.y, ANIMATION_MS)
    },
    toggle: (at) => {
      const point = at ?? centre()
      if (isZoomed(scaleRef.current)) void api.current?.resetTransform(TOGGLE_ANIMATION_MS)
      else void api.current?.zoomToPoint(DOUBLE_TAP_SCALE, point.x, point.y, TOGGLE_ANIMATION_MS)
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
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [keys, api, handle, scaleRef])
}

type Press = { id: number; x: number; y: number; zoomed: boolean; multi: boolean }
type StageEvent = ReactPointerEvent<HTMLDivElement>

/** Whether `point` is a second tap of the pair `previous` started. */
function completesDoubleTap(previous: { at: number; x: number; y: number } | null, point: Point, now: number): boolean {
  return previous !== null && now - previous.at < DOUBLE_TAP_MS && Math.hypot(point.x - previous.x, point.y - previous.y) < DOUBLE_TAP_DISTANCE
}

/**
 * Pointer events on the stage, beside the library's: a double tap (or double click) toggles between fit and 2x, and a
 * one-finger drag at fit is a swipe the caller may take. The library's own double tap is off: the mouse events a
 * browser sends after a tap reach it just as its zoom animation starts, and cancel it.
 */
function usePointerGestures(scaleRef: RefObject<number>, handle: Handle, onSwipe: ((swipe: Swipe) => void) | undefined) {
  const press = useRef<Press | null>(null)
  const pointers = useRef(new Set<number>())
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const tap = (point: Point) => {
    const now = performance.now()
    if (!completesDoubleTap(lastTap.current, point, now)) {
      lastTap.current = { at: now, ...point }
      return
    }
    lastTap.current = null
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => handle.current.toggle(point), COMPAT_MOUSE_DELAY_MS)
  }
  const onPointerDown = (event: StageEvent) => {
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
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, zoomed: isZoomed(scaleRef.current), multi: false }
  }
  const onPointerUp = (event: StageEvent) => {
    pointers.current.delete(event.pointerId)
    const start = press.current
    if (!start || start.id !== event.pointerId) return
    press.current = null
    if (start.multi) return
    const deltaX = event.clientX - start.x
    const deltaY = event.clientY - start.y
    if (Math.hypot(deltaX, deltaY) < TAP_SLOP) return tap({ x: event.clientX, y: event.clientY })
    const swipe = onSwipe && !start.zoomed ? classifySwipe(deltaX, deltaY) : null
    if (swipe) onSwipe?.(swipe)
  }
  const onPointerCancel = (event: StageEvent) => {
    pointers.current.delete(event.pointerId)
    if (press.current?.id === event.pointerId) press.current = null
  }
  return { onPointerDown, onPointerUp, onPointerCancel }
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
    toggle: (at) => handle.current.toggle(at),
  }), [handle])
}

export default function ImageViewerStage({ src, alt, keys, label, stageTestId, imageTestId, handleRef, onScaleChange, onSwipe, onError }: ImageViewerStageProps) {
  const api = useRef<ReactZoomPanPinchRef | null>(null)
  const image = useRef<HTMLImageElement | null>(null)
  const frame = useRef<HTMLDivElement | null>(null)
  const [maxScale, setMaxScale] = useState(DEFAULT_MAX_SCALE)
  const { scale, scaleRef, report } = useScale(onScaleChange)
  const { handle, actualScale } = useViewerHandle(api, frame, image, scaleRef)
  usePublishedHandle(handleRef, handle)
  useWindowKeys(keys, api, handle, scaleRef)
  const gestures = usePointerGestures(scaleRef, handle, onSwipe)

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
            onLoad={() => setMaxScale(Math.min(HARD_MAX_SCALE, Math.max(DEFAULT_MAX_SCALE, Math.ceil(actualScale() * 2))))}
            className="block max-h-full max-w-full select-none object-contain"
          />
        </TransformComponent>
      </TransformWrapper>
    </div>
  )
}
