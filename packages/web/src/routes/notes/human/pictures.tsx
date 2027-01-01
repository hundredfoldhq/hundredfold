// A picture from the internet is not fetched with the note: it loads when its block is clicked, straight from where it
// is (FR-020).
import { useState, type MouseEvent } from "react"
import { ImageLightbox, type ImageLightboxItem } from "@/components/ui/image-lightbox"
import { fromInternet } from "./files"

function clicked(target: EventTarget): ImageLightboxItem | undefined {
  const block = (target as Element).closest("affine-image") as (Element & { model?: { props?: { sourceId?: string; caption?: string } } }) | null
  const url = block?.model?.props?.sourceId
  return url && fromInternet(url) ? { id: url, url, name: block.model?.props?.caption || "Picture from the internet" } : undefined
}

export function useInternetPictures() {
  const [picture, setPicture] = useState<ImageLightboxItem>()
  return {
    onClickCapture: (event: MouseEvent) => {
      const found = clicked(event.target)
      if (found) setPicture(found)
    },
    shown: picture && <ImageLightbox image={picture} gallery={[picture]} onNavigate={setPicture} onClose={() => setPicture(undefined)} />,
  }
}
