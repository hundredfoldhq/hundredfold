import { useRef, useState } from "react"
import { Download, Play } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { isInstalledApp } from "@/lib/app-shell"
import { gatewayFileRef, type GatewayFileRef } from "@/lib/gateway-file"
import { SaveLink } from "@/components/save-link"
import { useGatewayMediaSrc } from "@/lib/use-gateway-media-src"

type VideoQuality = "low" | "original"

interface PlaybackSnapshot {
  currentTime: number
  paused: boolean
}

function sourceWith(src: string, params: Record<string, string | null>): string {
  if (/^(?:blob:|data:)/.test(src)) return src
  const absolute = /^[a-z][a-z\d+.-]*:/i.test(src)
  const url = new URL(src, "http://hundredfold.local")
  for (const [key, value] of Object.entries(params)) {
    if (value === null) url.searchParams.delete(key)
    else url.searchParams.set(key, value)
  }
  return absolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`
}

function playbackSource(src: string, quality: VideoQuality): string {
  return sourceWith(src, {
    poster: null,
    download: null,
    quality: quality === "low" ? "low" : null,
  })
}

const SAVE_CLASS = "focus-outline grid size-10 place-items-center rounded-[var(--radius-md)] bg-[var(--material-thick-opaque)] text-[var(--text-primary)] shadow-[var(--shadow-overlay)] outline-none transition-transform active:scale-[0.96]"

/** A browser tab downloads the video with a plain link; an installed app hands it to the platform's Save/Share. */
function SaveVideo({ src, name, file }: { src: string; name: string; file: GatewayFileRef | null }) {
  return (
    <SaveLink
      href={sourceWith(src, { quality: null, poster: null, download: "1" })}
      file={file}
      label={isInstalledApp() ? `Save ${name}` : `Download ${name}`}
      downloadName={name}
      className={SAVE_CLASS}
    >
      <Download size={17} aria-hidden />
    </SaveLink>
  )
}

function stageOf(showVideo: boolean, media: { src?: string; failed: boolean }): "video" | "error" | "poster" {
  if (!showVideo) return "poster"
  if (media.src) return "video"
  return media.failed ? "error" : "poster"
}

/**
 * Where the poster and the playing bytes come from. The native shell cannot load a gateway path by itself (its page
 * origin is the bundle, and its CSP allows only `'self'`, `blob:` and `data:`), so both come through the transport as
 * blobs; browsers keep the plain address. The video's own bytes are fetched only once the reader plays it.
 */
function useVideoSources(src: string, quality: VideoQuality, playing: boolean, posterFailed: boolean) {
  const poster = /^(?:blob:|data:)/.test(src) ? null : sourceWith(src, { quality: null, download: null, poster: "1" })
  const posterMedia = useGatewayMediaSrc(poster ?? undefined)
  // Only Play fetches the video. A poster that cannot be had (a gateway without ffmpeg) leaves the no-poster Play state,
  // it does not start the download: in the native shell that is the whole file through the bridge.
  const showVideo = playing
  const videoMedia = useGatewayMediaSrc(showVideo ? playbackSource(src, quality) : undefined)
  const canChooseQuality = poster !== null && !posterFailed && !posterMedia.failed
  const stage = stageOf(showVideo, videoMedia)
  return { poster, posterMedia, videoMedia, showVideo, canChooseQuality, stage }
}

function VideoError({ name, nameless, onRetry }: { name: string; nameless?: boolean; onRetry: () => void }) {
  return (
    <div data-testid="video-player-error" role="alert" className="flex size-full flex-col items-center justify-center gap-2 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      <span>Couldn't load {nameless ? "this video" : name}</span>
      <button type="button" onClick={onRetry} className="focus-outline rounded-[var(--radius-md)] bg-[var(--material-thick-opaque)] px-3 py-1.5 text-[var(--text-primary)] outline-none">
        Try again
      </button>
    </div>
  )
}

interface VideoPosterProps {
  name: string
  src: string
  poster: string | null
  posterSrc: string | undefined
  posterBroken: boolean
  loading: boolean
  onPosterError: () => void
  onPlay: () => void
}

/** The preview before the video plays, and while its bytes are still coming: the poster stays under a loading note. */
function VideoPoster({ name, src, poster, posterSrc, posterBroken, loading, onPosterError, onPlay }: VideoPosterProps) {
  return (
    <>
      {poster ? (
        !posterBroken && (
          <img src={posterSrc} alt={`${name} preview`} loading="lazy" decoding="async" onError={onPosterError} className="block size-full object-cover" />
        )
      ) : (
        <video data-testid="video-player-preview" src={src} playsInline preload="metadata" aria-hidden className="block size-full bg-[var(--bg-tertiary)] object-contain" />
      )}
      {loading ? (
        <div data-testid="video-player-loading" role="status" className="absolute inset-0 grid place-items-center bg-black/30 text-[length:var(--text-caption1)] text-white">
          Loading video…
        </div>
      ) : (
        <button
          type="button"
          aria-label={`Play ${name}`}
          onClick={onPlay}
          className="focus-outline absolute left-1/2 top-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-[var(--material-thick-opaque)] text-[var(--text-primary)] shadow-[var(--shadow-overlay)] outline-none transition-transform active:scale-[0.96]"
        >
          <Play size={20} filled aria-hidden className="ml-0.5" />
        </button>
      )}
    </>
  )
}

/** A retry remounts the body, which starts every transport fetch again (a failed fetch is remembered per mount). */
export function VideoPlayer(props: {
  src: string
  name: string
  className?: string
  saveRef?: GatewayFileRef
  /** The player is in a tab that already shows the file's name, so its failure notice does not say it again. */
  nameless?: boolean
}) {
  const [attempt, setAttempt] = useState(0)
  return <VideoPlayerBody key={attempt} {...props} onRetry={() => setAttempt((n) => n + 1)} />
}

function VideoPlayerBody({ src, name, className, saveRef, nameless, onRetry }: { src: string; name: string; className?: string; saveRef?: GatewayFileRef; nameless?: boolean; onRetry: () => void }) {
  const [quality, setQuality] = useState<VideoQuality>("low")
  const [playing, setPlaying] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const restore = useRef<PlaybackSnapshot | null>(null)
  const { poster, posterMedia, videoMedia, showVideo, canChooseQuality, stage } = useVideoSources(src, quality, playing, posterFailed)

  const restorePlayback = () => {
    const video = videoRef.current
    const snapshot = restore.current
    if (!video || !snapshot) return
    video.currentTime = snapshot.currentTime
    restore.current = null
    if (!snapshot.paused) void video.play().catch(() => {})
  }

  const changeQuality = (next: VideoQuality) => {
    const video = videoRef.current
    if (video) restore.current = { currentTime: video.currentTime, paused: video.paused }
    setQuality(next)
  }

  return (
    <div
      data-testid="video-player"
      className={cn(
        "relative aspect-video w-full max-w-[560px] overflow-hidden rounded-[var(--radius-lg)] bg-[var(--bg-tertiary)] shadow-[var(--shadow-card)]",
        className,
      )}
    >
      {stage === "video" ? (
        <video
          ref={videoRef}
          data-testid="video-player-element"
          src={videoMedia.src}
          controls
          playsInline
          autoPlay={playing && restore.current === null}
          preload="metadata"
          onLoadedMetadata={restorePlayback}
          className="block size-full bg-[var(--bg-tertiary)] object-contain"
        />
      ) : stage === "error" ? (
        <VideoError name={name} nameless={nameless} onRetry={onRetry} />
      ) : (
        <VideoPoster
          name={name}
          src={src}
          poster={poster}
          posterSrc={posterFailed || posterMedia.failed ? undefined : posterMedia.src}
          posterBroken={posterFailed || posterMedia.failed}
          loading={showVideo}
          onPosterError={() => setPosterFailed(true)}
          onPlay={() => setPlaying(true)}
        />
      )}

      <div className="absolute right-2 top-2 flex items-center gap-1.5">
        {showVideo && canChooseQuality && (
          <select
            aria-label="Video quality"
            value={quality}
            onChange={(event) => changeQuality(event.target.value as VideoQuality)}
            className="focus-outline h-10 appearance-none rounded-[var(--radius-md)] bg-[var(--material-thick-opaque)] px-3 text-[12px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-overlay)] outline-none"
          >
            <option value="low">Data saver</option>
            <option value="original">Original</option>
          </select>
        )}
        <SaveVideo src={src} name={name} file={saveRef ?? gatewayFileRef(src, name)} />
      </div>
    </div>
  )
}
