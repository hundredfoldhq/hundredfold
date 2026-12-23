import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react"
import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from "@/components/ui/icon"
import { ImageViewer, ImageZoomControls, preloadImageViewer, type ImageViewerHandle } from "@/components/ui/image-viewer"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { newTabHref, useGatewayMediaSrc } from "@/lib/use-gateway-media-src"
import { useOpenGatewayFile } from "@/components/chat/file-open-context"
import { SaveLink } from "@/components/save-link"
import { isInstalledApp } from "@/lib/app-shell"
import { gatewayFileRef } from "@/lib/gateway-file"
import { rememberGallery } from "@/lib/gateway-gallery"

export interface ImageLightboxItem {
  id: string
  url: string
  name: string
}

export interface ImageLightboxProps {
  image: ImageLightboxItem
  gallery: ImageLightboxItem[]
  onNavigate: (image: ImageLightboxItem) => void
  onClose: () => void
  onError?: () => void
  closeLabel?: string
  downloadLabel?: string
  openInNewTabLabel?: string
}

/**
 * Shows a picture someone tapped. A picture the gateway holds is never a modal: it opens in the in-app viewer, as a
 * `view:` tab beside the chat where the layout has one and as the viewer's full-screen route anywhere else (the
 * phone, a page outside the chat), and the lightbox closes at once, so its callers need not know. The pictures shown
 * with it are filed first (lib/gateway-gallery.ts), so the viewer steps through them from the one that was tapped.
 *
 * A picture with no gateway address (a `data:` URL, another site's image) has no viewer to go to: the viewer only
 * fetches a registered gateway file (lib/gateway-file.ts), and a tab id naming any address would undo that. Those,
 * and the rare place with no router to open the viewer in, keep the full-screen lightbox below.
 */
export function ImageLightbox(props: ImageLightboxProps) {
  const { image, onClose } = props
  const openFile = useOpenGatewayFile()
  const file = gatewayFileRef(image.url, image.name, 'image/*')
  // Once the lightbox is showing it stays the lightbox: stepping through a gallery inside it does not leave it.
  const [modal, setModal] = useState(file === null)
  // Which picture has been handed to the viewer. A ref survives StrictMode's doubled effects, so one tap is one tab.
  const handedOff = useRef<string | null>(null)

  useEffect(() => {
    if (modal || !file || handedOff.current === file.url) return
    handedOff.current = file.url
    rememberGallery(props.gallery.flatMap((item) => gatewayFileRef(item.url, item.name, 'image/*') ?? []))
    if (openFile(file)) onClose()
    else setModal(true)
  }, [file, modal, onClose, openFile, props.gallery])

  if (modal || !file) return <LightboxDialog {...props} />
  return null
}

function LightboxDialog({
  image,
  gallery,
  onNavigate,
  onClose,
  onError,
  closeLabel = "Close preview",
  downloadLabel,
  openInNewTabLabel,
}: ImageLightboxProps) {
  const pressedBackdrop = useRef(false)
  const media = useGatewayMediaSrc(image.url)
  const failureReported = useRef<string | null>(null)
  const [handle, setHandle] = useState<ImageViewerHandle | null>(null)
  const [zoom, setZoom] = useState(1)
  const [actualScale, setActualScale] = useState<number | undefined>(undefined)
  useEffect(() => preloadImageViewer(), [])
  useEffect(() => setActualScale(undefined), [image.id])

  // A native fetch that fails is the same event as the picture failing to load.
  useEffect(() => {
    if (!media.failed || failureReported.current === image.url) return
    failureReported.current = image.url
    onError?.()
  }, [media.failed, image.url, onError])

  // Each picture starts at fit: the stage is keyed by it, and the zoom the controls show starts over with it.
  useEffect(() => setZoom(1), [image.id])

  const navigate = useCallback((direction: -1 | 1) => {
    if (gallery.length < 2) return
    const current = gallery.findIndex((candidate) => candidate.id === image.id)
    const next = (current + direction + gallery.length) % gallery.length
    onNavigate(gallery[next])
  }, [gallery, image.id, onNavigate])

  const current = gallery.findIndex((candidate) => candidate.id === image.id)
  const position = gallery.length > 1 && current >= 0 ? { index: current + 1, count: gallery.length } : null

  // Zoomed in, the arrows move the picture (the stage's); at fit they step through the gallery.
  const zoomed = zoom > 1.01
  useEffect(() => {
    if (gallery.length < 2 || zoomed) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
      event.preventDefault()
      navigate(event.key === "ArrowLeft" ? -1 : 1)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [gallery.length, navigate, zoomed])

  // The stage fills the screen, so a tap beside the picture (not on it) is a tap on the backdrop.
  const closeOutsidePicture = (event: ReactMouseEvent<HTMLDivElement>) => {
    const picture = event.currentTarget.querySelector("img")?.getBoundingClientRect()
    if (!picture) return
    const inside = event.clientX >= picture.left && event.clientX <= picture.right && event.clientY >= picture.top && event.clientY <= picture.bottom
    if (!inside) onClose()
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        data-testid="attachment-lightbox"
        onPointerDown={(event) => { pressedBackdrop.current = event.target === event.currentTarget }}
        onClick={(event) => { if (pressedBackdrop.current && event.target === event.currentTarget) onClose() }}
        material="none"
        className="inset-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 items-center justify-center overflow-hidden rounded-none p-0 sm:max-w-none"
        style={{ left: 0, top: 0, transform: "none", maxWidth: "none" }}
      >
        <DialogTitle className="sr-only">{image.name}</DialogTitle>
        <div
          onClick={closeOutsidePicture}
          className="absolute inset-x-3 bottom-[calc(max(16px,env(safe-area-inset-bottom))+76px)] top-3 sm:inset-x-20"
        >
          {media.src && <ImageViewer
            key={image.id}
            src={media.src}
            alt={image.name}
            keys="window"
            label={`${image.name}, zoom with + and -`}
            imageTestId="attachment-lightbox-image"
            handleRef={setHandle}
            onScaleChange={setZoom}
            onActualScaleChange={setActualScale}
            onSwipe={(swipe) => {
              if (swipe === "down") onClose()
              else navigate(swipe === "left" ? 1 : -1)
            }}
            onError={onError}
          />}
        </div>
        {gallery.length > 1 && (
          <>
            <button
              type="button"
              data-testid="attachment-lightbox-prev"
              aria-label="Previous image"
              onClick={() => navigate(-1)}
              className="focus-outline absolute left-3 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-[var(--material-thick-opaque)] text-[var(--text-secondary)] shadow-[var(--shadow-overlay)] outline-none transition-transform duration-150 ease-out hover:text-[var(--text-primary)] active:scale-[0.96] sm:left-6"
            >
              <ChevronLeft size={19} aria-hidden />
            </button>
            <button
              type="button"
              data-testid="attachment-lightbox-next"
              aria-label="Next image"
              onClick={() => navigate(1)}
              className="focus-outline absolute right-3 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-[var(--material-thick-opaque)] text-[var(--text-secondary)] shadow-[var(--shadow-overlay)] outline-none transition-transform duration-150 ease-out hover:text-[var(--text-primary)] active:scale-[0.96] sm:right-6"
            >
              <ChevronRight size={19} aria-hidden />
            </button>
          </>
        )}
        <div
          className="absolute bottom-[max(16px,env(safe-area-inset-bottom))] left-1/2 flex w-fit max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-1 rounded-full py-1.5 pl-4 pr-1.5 max-[359px]:gap-0 max-[359px]:pl-1.5"
          style={{ background: "var(--material-thick-opaque)", boxShadow: "var(--shadow-overlay)" }}
        >
          {position && (
            <span data-testid="attachment-lightbox-position" aria-label={`Image ${position.index} of ${position.count}`} className="flex-none pr-2 text-[13px] tabular-nums text-[var(--text-secondary)] max-[359px]:hidden">
              {position.index} / {position.count}
            </span>
          )}
          <span className="hidden min-w-0 truncate pr-2 text-[13px] font-medium text-[var(--text-primary)] min-[440px]:block">{image.name}</span>
          <ImageZoomControls handle={handle} zoom={zoom} actualScale={actualScale} testIdPrefix="attachment-lightbox" />
          <OpenInTab image={image} href={newTabHref(image.url, media)} label={openInNewTabLabel} onOpened={onClose} />
          <SaveLink
            href={media.src ?? image.url}
            file={gatewayFileRef(image.url, image.name, 'image/*')}
            label={downloadLabel ?? `Download ${image.name}`}
            downloadName={image.name}
            className={TOOL_BUTTON}
          >
            <Download size={16} aria-hidden />
          </SaveLink>
          <button
            type="button"
            aria-label={closeLabel}
            onClick={onClose}
            className="focus-outline grid size-10 flex-none max-[359px]:size-9 place-items-center rounded-full text-[var(--text-secondary)] outline-none transition-transform duration-150 ease-out hover:bg-[var(--fill-secondary)] active:scale-[0.96]"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const TOOL_BUTTON = "focus-outline grid size-10 flex-none max-[359px]:size-9 place-items-center rounded-full text-[var(--text-secondary)] outline-none transition-transform duration-150 ease-out hover:bg-[var(--fill-secondary)] active:scale-[0.96]"

/**
 * Opens the picture where the reader works, inside the app: as a tab beside the chat that showed it when the chat
 * layout can, else as the full-screen viewer (a phone, a page outside the chat). A modified or middle click on a
 * browser's link is the reader asking for a browser tab, and the link does that. Where a gateway address has no
 * browser tab to give (a Todo attachment, the native shell) it is a button.
 */
function OpenInTab({ image, href, label, onOpened }: { image: ImageLightboxItem; href: string | undefined; label?: string; onOpened: () => void }) {
  const openFile = useOpenGatewayFile()
  const file = gatewayFileRef(image.url, image.name, 'image/*')
  if (!file) return null
  const title = label ?? "Open in a tab"
  const open = (event: Parameters<typeof openFile>[1]) => {
    if (openFile(file, event)) onOpened()
  }
  const icon = <ExternalLink size={16} aria-hidden />
  if (!href || isInstalledApp()) {
    return (
      <button type="button" data-testid="attachment-lightbox-new-tab" aria-label={label ?? `Open ${image.name} in a tab`} title={title} onClick={open} className={TOOL_BUTTON}>
        {icon}
      </button>
    )
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="attachment-lightbox-new-tab"
      aria-label={label ?? `Open ${image.name} in a tab`}
      title={title}
      onClick={open}
      className={TOOL_BUTTON}
    >
      {icon}
    </a>
  )
}
