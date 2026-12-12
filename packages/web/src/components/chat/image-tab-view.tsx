import { useState } from 'react'
import { Download } from '@/components/ui/icon'
import { useGatewayMediaSrc } from '@/lib/use-gateway-media-src'
import type { ImageTabRef } from '@/routes/chat/layout/image-tab'

/**
 * A picture the gateway holds, shown in a tab of the app: the picture itself at its own size (or fitted to
 * the pane when it is larger), with the gateway's file route as its source, so it needs nothing the page has
 * not got (the session cookie in a browser, the shell's transport natively).
 */
export function ImageTabView({ image }: { image: ImageTabRef }) {
  const media = useGatewayMediaSrc(image.url)
  const [broken, setBroken] = useState(false)
  const failed = broken || media.failed
  return (
    <div data-testid="image-tab-view" className="relative flex h-full min-h-0 flex-1 flex-col overflow-auto bg-[var(--bg)]">
      {failed ? (
        <p role="alert" className="m-auto px-6 text-center text-[length:var(--text-body)] text-[var(--text-secondary)]">
          {image.name} could not be loaded.
        </p>
      ) : (
        <>
          <a
            href={media.src ?? image.url}
            download={image.name}
            title="Download"
            aria-label={`Download ${image.name}`}
            className="focus-outline sticky top-2 z-10 ml-auto mr-2 mt-2 grid size-8 shrink-0 place-items-center rounded-full border border-[var(--separator)] bg-[var(--material-thick-opaque)] text-[var(--text-tertiary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)]"
          >
            <Download size={16} aria-hidden />
          </a>
          {media.src ? (
            <img
              data-testid="image-tab-image"
              src={media.src}
              alt={image.name}
              decoding="async"
              onError={() => setBroken(true)}
              className="m-auto block max-h-full max-w-full object-contain p-3"
            />
          ) : (
            <p className="m-auto text-[length:var(--text-body)] text-[var(--text-tertiary)]">Loading image…</p>
          )}
        </>
      )}
    </div>
  )
}
