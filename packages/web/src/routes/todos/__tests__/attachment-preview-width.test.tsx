import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { installGatewayTransport } from "@/lib/gateway-transport"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { AttachmentTile, useAttachmentPreview } from "../task-page/attachment-preview"
import { mediaResponse } from "@/test/media-response"

vi.mock("@/lib/api", () => ({
  api: {
    workItemAttachmentUrl: (id: string, attachmentId: string) => `/api/work-items/${id}/attachments/${attachmentId}`,
  },
}))

const clip: WorkItemAttachmentWire = {
  id: "att-1",
  workItemId: "TST-1",
  commentId: null,
  filename: "clip.mp4",
  mime: "video/mp4",
  bytes: 2048,
  sha256: "0".repeat(64),
  storagePath: "attachments/clip.mp4",
  uploadedBy: "employee",
  createdAt: "2026-01-01T00:00:00.000Z",
}

function VideoPreview() {
  const preview = useAttachmentPreview()
  return (
    <>
      <AttachmentTile attachment={clip} preview={preview} gallery={[clip]} testId="attachment-tile" />
      {preview.lightbox}
    </>
  )
}

describe("AttachmentVideoDialog width", () => {
  it("beats the dialog's own sm:max-w-lg cap so the box can reach 960px", () => {
    render(<VideoPreview />)
    fireEvent.click(screen.getByTestId("attachment-tile"))
    const classes = screen.getByTestId("attachment-video-dialog").className.split(/\s+/)
    // DialogContent's base class caps every dialog at `sm:max-w-lg` (512px), and a
    // bare `max-w-none` is a different utility — it leaves the `sm:` variant in the
    // merged class list and loses to it above 640px. Only an `sm:` override makes
    // tailwind-merge drop the cap.
    expect(classes).toContain("sm:max-w-none")
    expect(classes).not.toContain("sm:max-w-lg")
  })

  it("hands the player the gateway address, not a blob of the whole video fetched first", async () => {
    const request = vi.fn(async (path: string) => mediaResponse(path.includes("poster") ? "image/jpeg" : "video/mp4"))
    const restore = installGatewayTransport({
      profile: { id: "native:https://gw.example", origin: "https://gw.example" },
      httpUrl: (path) => `https://gw.example${path}`,
      socketUrl: (path) => `wss://gw.example${path}`,
      openSocket: vi.fn(),
      request,
      navigate: vi.fn(),
    })
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/1")
    try {
      render(<VideoPreview />)
      fireEvent.click(screen.getByTestId("attachment-tile"))
      const original = "/api/work-items/TST-1/attachments/att-1"
      await waitFor(() => expect(request).toHaveBeenCalledWith(`${original}?poster=1`, {}))
      // Only posters (the tile's and the player's) are fetched: no whole video, and no blob handed to the player.
      expect(request.mock.calls.map(([path]) => path).filter((path) => !path.endsWith("?poster=1"))).toEqual([])
      expect(request).not.toHaveBeenCalledWith(original, expect.anything())
    } finally {
      restore()
      delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    }
  })
})
