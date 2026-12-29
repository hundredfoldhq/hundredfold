import { lazy, Suspense, type Ref } from "react"
import { ZoomFit, ZoomIn, ZoomOut } from "@/components/ui/icon"
import { DialogLoadBoundary } from "@/components/ui/dialog-loading"
import { cn } from "@/lib/utils"

/*
 * The one way a picture is viewed in the app: a stage that zooms and pans, and the controls for it. The gestures come
 * from react-zoom-pan-pinch, which is loaded as a chunk of its own the first time a picture is shown (the stage is in
 * image-viewer-stage.tsx, the only file that imports it). This file is what the rest of the app imports, and holds no
 * library code, so a screen that never shows a picture never fetches it.
 *
 * Every picture is an `<img>`, never a document: an SVG shown here cannot run script.
 */

export type Swipe = "down" | "left" | "right"

/** What the controls call on a stage. */
export interface ImageViewerHandle {
  zoomIn: () => void
  zoomOut: () => void
  /** Back to fit: the whole picture in the frame, centred. */
  fit: () => void
  /** One picture pixel per screen pixel, around the centre of the frame; from there, back to fit. A picture already shown at its own size stays put. */
  actualSize: () => void
  /** The zoom at which one picture pixel is one screen pixel (1 when the picture is no bigger than its frame). */
  actualScale: () => number
  /** Fit, or 2x around `at` (client coordinates; the centre of the frame by default) when already at fit. */
  toggle: (at?: { x: number; y: number }) => void
}

export interface ImageViewerStageProps {
  src: string
  alt: string
  /**
   * Where + / - / 0 are heard. `element` is for anything sharing the screen (a tab beside a chat): only while the
   * stage has focus. `window` is for a modal that owns the keyboard while it is up.
   */
  keys: "element" | "window"
  /** The accessible name of the focusable stage. */
  label?: string
  stageTestId?: string
  imageTestId?: string
  /** Receives the controls' handle, for buttons outside the stage. */
  handleRef?: Ref<ImageViewerHandle>
  /** Called with the zoom, 1 being fit, each time it changes. */
  onScaleChange?: (scale: number) => void
  /** Called with the zoom that is the picture's own size, once the picture has loaded. */
  onActualScaleChange?: (scale: number) => void
  /** A one-finger drag at fit that travelled past the threshold. Without it such a drag just springs back. */
  onSwipe?: (swipe: Swipe) => void
  onError?: () => void
}

const loadStage = () => import("./image-viewer-stage")
const Stage = lazy(loadStage)

/** Starts fetching the viewer code, for a caller that knows a picture is about to be shown. */
export function preloadImageViewer(): void {
  void loadStage().catch(() => {})
}

/**
 * The stage fills its positioned parent (give the parent `relative` and a size). Until the viewer code lands the stage
 * is empty; if it cannot be fetched (a stale chunk after a deploy, offline) the caller's `onError` is told once, as for
 * a picture that failed to load.
 */
export function ImageViewer(props: ImageViewerStageProps) {
  return (
    <DialogLoadBoundary what="The image viewer" onFailed={() => props.onError?.()}>
      <Suspense fallback={null}>
        <Stage {...props} />
      </Suspense>
    </DialogLoadBoundary>
  )
}

export const CONTROL_BUTTON =
  "focus-outline grid size-10 flex-none max-[359px]:size-9 place-items-center rounded-full text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40"

/** What the actual-size button draws: the ratio it sets, in words, since no pictogram says "one picture pixel per screen pixel". */
function ActualSizeGlyph() {
  return <span aria-hidden className="text-[12px] font-semibold leading-none tracking-tight tabular-nums">1:1</span>
}

/**
 * Zoom out, zoom in, fit, actual size (1:1). `handle` is null until the viewer code has loaded, which leaves them
 * disabled; `zoom` is what the stage last reported, and `actualScale` the zoom that is the picture's own size (what
 * the stage reports once the picture has loaded). A picture shown whole at its own size has no larger size to go to,
 * so the 1:1 button is off for it; it is pressed while the picture is at that size, and a second press is back to fit.
 */
export function ImageZoomControls({
  handle,
  zoom,
  actualScale = 2,
  testIdPrefix,
  className,
}: {
  handle: ImageViewerHandle | null
  zoom: number
  actualScale?: number
  testIdPrefix: string
  className?: string
}) {
  const zoomed = zoom > 1.01
  const hasActualSize = actualScale > 1.01
  const atActualSize = hasActualSize && Math.abs(zoom - actualScale) < 0.02 * actualScale
  const actualTitle = !hasActualSize ? "Already shown at its own size" : atActualSize ? "Back to fit" : "Actual size (1:1)"

  return (
    <div
      role="toolbar"
      aria-label="Zoom"
      data-testid={`${testIdPrefix}-zoom-controls`}
      className={cn("flex w-fit flex-none items-center gap-0.5", className)}
    >
      <button type="button" data-testid={`${testIdPrefix}-zoom-out`} aria-label="Zoom out" title="Zoom out" disabled={!handle || !zoomed} onClick={() => handle?.zoomOut()} className={CONTROL_BUTTON}>
        <ZoomOut size={16} aria-hidden />
      </button>
      <button type="button" data-testid={`${testIdPrefix}-zoom-in`} aria-label="Zoom in" title="Zoom in" disabled={!handle} onClick={() => handle?.zoomIn()} className={CONTROL_BUTTON}>
        <ZoomIn size={16} aria-hidden />
      </button>
      <button type="button" data-testid={`${testIdPrefix}-zoom-fit`} aria-label="Fit to window" title="Fit to window" disabled={!handle || !zoomed} onClick={() => handle?.fit()} className={CONTROL_BUTTON}>
        <ZoomFit size={16} aria-hidden />
      </button>
      <button
        type="button"
        data-testid={`${testIdPrefix}-zoom-actual`}
        aria-label="Actual size"
        aria-pressed={atActualSize}
        title={actualTitle}
        disabled={!handle || !hasActualSize}
        onClick={() => handle?.actualSize()}
        className={cn(CONTROL_BUTTON, atActualSize && "bg-[var(--fill-secondary)] text-[var(--text-primary)]")}
      >
        <ActualSizeGlyph />
      </button>
    </div>
  )
}
