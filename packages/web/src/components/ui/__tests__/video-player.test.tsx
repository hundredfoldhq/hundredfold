import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { VideoPlayer } from "../video-player"
import { installGatewayTransport, type GatewayTransport } from "@/lib/gateway-transport"

describe("VideoPlayer", () => {
  it("shows a poster play affordance without fetching video bytes before play", () => {
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)

    expect(screen.getByAltText("clip.mp4 preview").getAttribute("src")).toBe("/api/files/clip?poster=1")
    expect(screen.queryByTestId("video-player-element")).toBeNull()
    expect(screen.getByLabelText("Play clip.mp4")).toBeTruthy()
    expect((screen.getByLabelText("Download clip.mp4") as HTMLAnchorElement).getAttribute("href"))
      .toBe("/api/files/clip?download=1")
  })

  it("shows an optimistic local video preview with a play affordance", () => {
    render(<VideoPlayer src="blob:http://hundredfold.local/clip" name="clip.mp4" />)

    const preview = screen.getByTestId("video-player-preview") as HTMLVideoElement
    expect(preview.getAttribute("src")).toBe("blob:http://hundredfold.local/clip")
    expect(preview.controls).toBe(false)
    expect(screen.queryByTestId("video-player-element")).toBeNull()
    expect(screen.getByLabelText("Play clip.mp4")).toBeTruthy()
  })

  it("plays the data-saver source with native controls", () => {
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))

    const video = screen.getByTestId("video-player-element") as HTMLVideoElement
    expect(video.getAttribute("src")).toBe("/api/files/clip?quality=low")
    expect(video.controls).toBe(true)
    expect(video.hasAttribute("playsinline")).toBe(true)
  })

  it("preserves time and playing state while switching to Original", () => {
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))
    const video = screen.getByTestId("video-player-element") as HTMLVideoElement
    const play = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(video, "paused", { configurable: true, get: () => false })
    Object.defineProperty(video, "play", { configurable: true, value: play })
    video.currentTime = 42

    fireEvent.change(screen.getByLabelText("Video quality"), { target: { value: "original" } })
    expect(video.getAttribute("src")).toBe("/api/files/clip")
    video.currentTime = 0
    fireEvent.loadedMetadata(video)

    expect(video.currentTime).toBe(42)
    expect(play).toHaveBeenCalledTimes(1)
  })

  it("does not autoplay a paused video after changing quality", () => {
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))
    const video = screen.getByTestId("video-player-element") as HTMLVideoElement
    const play = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(video, "paused", { configurable: true, get: () => true })
    Object.defineProperty(video, "play", { configurable: true, value: play })
    video.currentTime = 9

    fireEvent.change(screen.getByLabelText("Video quality"), { target: { value: "original" } })
    expect(video.autoplay).toBe(false)
    video.currentTime = 0
    fireEvent.loadedMetadata(video)

    expect(video.currentTime).toBe(9)
    expect(play).not.toHaveBeenCalled()
  })

  it("keeps the no-poster Play state when the poster is unavailable, and loads the video only on Play", () => {
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)
    fireEvent.error(screen.getByAltText("clip.mp4 preview"))

    expect(screen.queryByTestId("video-player-element")).toBeNull()
    expect(screen.queryByLabelText("Video quality")).toBeNull()
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))
    const video = screen.getByTestId("video-player-element") as HTMLVideoElement
    expect(video.getAttribute("preload")).toBe("metadata")
    expect(video.getAttribute("src")).toBe("/api/files/clip?quality=low")
    expect(screen.queryByLabelText("Video quality")).toBeNull()
  })

  describe("in an installed app, where a download link has nowhere to land", () => {
    const installed = () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("standalone"), media: query, addEventListener() {}, removeEventListener() {} }))
    afterEach(() => {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(navigator, "share")
      Reflect.deleteProperty(navigator, "canShare")
    })

    it("has no download link, and hands a gateway video to the share sheet where there is one", async () => {
      installed()
      const share = vi.fn(async () => {})
      Object.defineProperty(navigator, "share", { value: share, configurable: true })
      Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true })
      render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)
      expect(screen.queryByRole("link", { name: "Download clip.mp4" })).toBeNull()
      const save = screen.getByRole("button", { name: "Save clip.mp4" })
      expect(save).toBeTruthy()
    })

    it("offers nothing to save for a blob it cannot name a gateway file for", () => {
      installed()
      render(<VideoPlayer src="blob:http://hundredfold.local/clip" name="clip.mp4" />)
      expect(screen.queryByLabelText("Download clip.mp4")).toBeNull()
      expect(screen.queryByLabelText("Save clip.mp4")).toBeNull()
    })
  })
})

describe("VideoPlayer in the native shell", () => {
  let restore: (() => void) | null = null
  const nativeTransport = (request: GatewayTransport["request"]): GatewayTransport => ({
    profile: { id: "native:https://gw.example", origin: "https://gw.example" },
    httpUrl: (path) => `https://gw.example${path}`,
    socketUrl: (path) => `wss://gw.example${path}`,
    openSocket: vi.fn(),
    request,
    navigate: vi.fn(),
  })
  const bytes = (type: string) => async () => new Response(new Blob(["x"], { type }), { status: 200 })

  afterEach(() => {
    restore?.()
    restore = null
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
  })

  function native(request: GatewayTransport["request"]) {
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test/${Math.random().toString(36).slice(2)}`)
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    restore = installGatewayTransport(nativeTransport(request))
  }

  it("loads the poster through the transport, since the page origin has no gateway files", async () => {
    const request = vi.fn(bytes("image/jpeg"))
    native(request)
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)

    await waitFor(() => expect(screen.getByAltText("clip.mp4 preview").getAttribute("src")).toMatch(/^blob:/))
    expect(request).toHaveBeenCalledWith("/api/files/clip?poster=1", {})
    expect(request).not.toHaveBeenCalledWith(expect.stringContaining("quality=low"), expect.anything())
  })

  it("plays the video from a blob fetched through the transport", async () => {
    const request = vi.fn(async (path: string) => new Response(new Blob(["x"], { type: path.includes("poster") ? "image/jpeg" : "video/mp4" }), { status: 200 }))
    native(request)
    render(<VideoPlayer src="/api/files/clip" name="clip.mp4" />)
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))

    await waitFor(() => expect((screen.getByTestId("video-player-element") as HTMLVideoElement).getAttribute("src")).toMatch(/^blob:/))
    expect(request).toHaveBeenCalledWith("/api/files/clip?quality=low", {})
  })

  it("fetches nothing but the poster when the poster is a 404 (a gateway without ffmpeg), until the reader presses Play", async () => {
    const request = vi.fn(async (path: string) => (path.includes("poster")
      ? new Response("missing", { status: 404 })
      : new Response(new Blob(["x"], { type: "video/mp4" }), { status: 200 })))
    native(request)
    render(<VideoPlayer src="/api/files/missing" name="clip.mp4" />)

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/files/missing?poster=1"])
    expect(screen.queryByTestId("video-player-element")).toBeNull()
    expect(screen.queryByAltText("clip.mp4 preview")).toBeNull()
    expect(screen.queryByLabelText("Video quality")).toBeNull()

    fireEvent.click(screen.getByLabelText("Play clip.mp4"))
    await waitFor(() => expect((screen.getByTestId("video-player-element") as HTMLVideoElement).getAttribute("src")).toMatch(/^blob:/))
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/files/missing?poster=1", "/api/files/missing?quality=low"])
    expect(screen.queryByLabelText("Video quality")).toBeNull()
  })

  it("keeps the poster and shows a loading state while the video downloads, then plays it", async () => {
    let release: (r: Response) => void = () => {}
    const request = vi.fn((path: string) => (path.includes("poster")
      ? Promise.resolve(new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 }))
      : new Promise<Response>((resolve) => { release = resolve })))
    native(request)
    render(<VideoPlayer src="/api/files/slow" name="clip.mp4" />)
    await waitFor(() => expect(screen.getByAltText("clip.mp4 preview").getAttribute("src")).toMatch(/^blob:/))
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))

    expect(screen.getByTestId("video-player-loading")).toBeTruthy()
    expect(screen.getByAltText("clip.mp4 preview")).toBeTruthy()
    expect(screen.queryByTestId("video-player-element")).toBeNull()
    release(new Response(new Blob(["x"], { type: "video/mp4" }), { status: 200 }))
    await waitFor(() => expect((screen.getByTestId("video-player-element") as HTMLVideoElement).getAttribute("src")).toMatch(/^blob:/))
    expect(screen.queryByTestId("video-player-loading")).toBeNull()
  })

  it("says so when the video cannot be fetched, and fetches again on Try again", async () => {
    let fail = true
    const request = vi.fn(async (path: string) => {
      if (path.includes("poster")) return new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 })
      return fail ? new Response("boom", { status: 500 }) : new Response(new Blob(["x"], { type: "video/mp4" }), { status: 200 })
    })
    native(request)
    render(<VideoPlayer src="/api/files/flaky" name="clip.mp4" />)
    await waitFor(() => expect(screen.getByAltText("clip.mp4 preview").getAttribute("src")).toMatch(/^blob:/))
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))

    await waitFor(() => expect(screen.getByTestId("video-player-error")).toBeTruthy())
    expect(screen.queryByTestId("video-player-element")).toBeNull()
    fail = false
    fireEvent.click(screen.getByText("Try again"))
    fireEvent.click(await screen.findByLabelText("Play clip.mp4"))
    await waitFor(() => expect((screen.getByTestId("video-player-element") as HTMLVideoElement).getAttribute("src")).toMatch(/^blob:/))
  })

  it("leaves the name out of the failure notice when told the player's surroundings already show it", async () => {
    const request = vi.fn(async (path: string) =>
      path.includes("poster") ? new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 }) : new Response("boom", { status: 500 }),
    )
    native(request)
    render(<VideoPlayer src="/api/files/nameless" name="clip.mp4" nameless />)
    await waitFor(() => expect(screen.getByAltText("clip.mp4 preview").getAttribute("src")).toMatch(/^blob:/))
    fireEvent.click(screen.getByLabelText("Play clip.mp4"))
    await waitFor(() => expect(screen.getByTestId("video-player-error").textContent).toBe("Couldn't load this videoTry again"))
  })
})

