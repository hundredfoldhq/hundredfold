import "@/test/preload-dialogs"
import { StrictMode, useState, type ReactNode } from "react"
import { render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { ImageLightbox, type ImageLightboxItem } from "../image-lightbox"
import { ViewTabOpenContext, type OpenViewTab } from "@/components/chat/file-open-context"
import { viewTabId } from "@/routes/chat/layout/view-tab"
import { clearGalleries, galleryOf, rememberGallery } from "@/lib/gateway-gallery"

/* A picture the gateway holds never opens in a modal: the lightbox hands it to the in-app viewer (a `view:` tab
 * beside the chat where the layout has one, else the viewer's full-screen route) and closes. A picture with no
 * gateway address (a `data:` URL, another site's image) has no viewer to go to and keeps the lightbox. */

const shot: ImageLightboxItem = { id: "a", url: "/api/files/shot-a", name: "shot-a.png" }
const second: ImageLightboxItem = { id: "b", url: "/api/files/shot-b", name: "shot-b.png" }
const third: ImageLightboxItem = { id: "c", url: "/api/files/shot-c", name: "shot-c.png" }
const inline: ImageLightboxItem = { id: "d", url: "data:image/png;base64,iVBORw0KGgo=", name: "pasted.png" }
const external: ImageLightboxItem = { id: "e", url: "https://images.example.com/cat.png", name: "cat.png" }

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

/** The lightbox as its callers mount it: shown while their state holds an image, gone once `onClose` clears it. */
function Caller({ image, gallery, onClose, onNavigate = vi.fn() }: {
  image: ImageLightboxItem
  gallery: ImageLightboxItem[]
  onClose: () => void
  onNavigate?: (image: ImageLightboxItem) => void
}) {
  const [open, setOpen] = useState(true)
  if (!open) return <span data-testid="caller-closed" />
  return (
    <ImageLightbox
      image={image}
      gallery={gallery}
      onNavigate={onNavigate}
      onClose={() => { setOpen(false); onClose() }}
    />
  )
}

function inApp(ui: ReactNode, layout: OpenViewTab | null) {
  return render(
    <MemoryRouter initialEntries={["/chat/s1"]}>
      <ViewTabOpenContext.Provider value={layout}>{ui}</ViewTabOpenContext.Provider>
      <Where />
    </MemoryRouter>,
  )
}

afterEach(() => { vi.restoreAllMocks(); clearGalleries() })

describe("ImageLightbox for a gateway picture", () => {
  it("opens it as a view: tab where the layout has an opener, closes, and shows no dialog", () => {
    const opened: string[] = []
    const layout = vi.fn<OpenViewTab>((file) => { opened.push(viewTabId(file)); return true })
    const onClose = vi.fn()
    inApp(<Caller image={shot} gallery={[shot]} onClose={onClose} />, layout)

    expect(opened).toEqual([viewTabId({ url: "/api/files/shot-a", name: "shot-a.png" })])
    expect(opened[0].startsWith("view:")).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/chat/s1")
  })

  it("pushes the viewer route where no layout takes it (a phone, a page outside the chat)", () => {
    const onClose = vi.fn()
    inApp(<Caller image={shot} gallery={[shot]} onClose={onClose} />, null)

    expect(screen.getByTestId("where").textContent).toBe("/view?src=%2Fapi%2Ffiles%2Fshot-a&name=shot-a.png")
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("pushes the viewer route when the layout declines the tab", () => {
    const layout = vi.fn<OpenViewTab>(() => false)
    inApp(<Caller image={shot} gallery={[shot]} onClose={vi.fn()} />, layout)
    expect(layout).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("where").textContent).toContain("/view?src=%2Fapi%2Ffiles%2Fshot-a")
  })

  it("opens once under StrictMode's doubled effects: one tab, one history entry, one close", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    const onClose = vi.fn()
    inApp(<StrictMode><Caller image={shot} gallery={[shot]} onClose={onClose} /></StrictMode>, layout)
    expect(layout).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("opens only the picture tapped, and files the others with it so the viewer steps through them", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    const onNavigate = vi.fn()
    inApp(<Caller image={second} gallery={[shot, second, third]} onClose={vi.fn()} onNavigate={onNavigate} />, layout)

    expect(layout).toHaveBeenCalledTimes(1)
    expect(layout).toHaveBeenCalledWith({ url: "/api/files/shot-b", name: "shot-b.png" }, null)
    expect(onNavigate).not.toHaveBeenCalled()
    expect(screen.queryByTestId("attachment-lightbox-prev")).toBeNull()
    expect(galleryOf({ url: "/api/files/shot-b", name: "shot-b.png" }).map((file) => file.name)).toEqual(["shot-a.png", "shot-b.png", "shot-c.png"])
  })

  it("files no gallery for a lone picture, and drops an earlier group it was in", () => {
    rememberGallery([{ url: "/api/files/shot-a", name: "shot-a.png" }, { url: "/api/files/shot-b", name: "shot-b.png" }])
    inApp(<Caller image={shot} gallery={[shot]} onClose={vi.fn()} />, vi.fn<OpenViewTab>(() => true))
    expect(galleryOf({ url: "/api/files/shot-a", name: "shot-a.png" })).toHaveLength(1)
  })

  it("keeps the lightbox where there is no router to open the viewer in", () => {
    const onClose = vi.fn()
    render(<Caller image={shot} gallery={[shot]} onClose={onClose} />)
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe("ImageLightbox for a picture with no gateway address", () => {
  it.each([["a data: URL", inline], ["another site's image", external]])("keeps the lightbox for %s, and opens no tab", (_label, image) => {
    const layout = vi.fn<OpenViewTab>(() => true)
    const onClose = vi.fn()
    inApp(<Caller image={image} gallery={[image]} onClose={onClose} />, layout)

    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(layout).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId("where").textContent).toBe("/chat/s1")
  })
})
