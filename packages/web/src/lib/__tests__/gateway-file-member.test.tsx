import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { setRequestSource } from "../auth"
import { createMemberSource } from "../member-source"
import { probeGatewayFile } from "../gateway-file-probe"
import { gatewayFileRef } from "../gateway-file"
import { useGatewayMediaSrc } from "../use-gateway-media-src"
import { installGatewayTransport, type GatewayTransport } from "../gateway-transport"

const MEMBER_ATTACHMENT = "/api/member/todos/TSK-1/attachments/wia_0123456789ab"
const asked: string[] = []

function transport(): GatewayTransport {
  return {
    profile: { id: "browser:http://localhost", origin: "http://localhost" },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error("unused") },
    request: async (path) => {
      asked.push(path)
      return new Response("# Notes", { status: 200, headers: { "content-type": "text/markdown" } })
    },
    navigate: () => {},
  }
}

let restore: (() => void) | null = null

beforeEach(() => {
  asked.length = 0
  restore = installGatewayTransport(transport())
  setRequestSource(createMemberSource())
})

afterEach(() => {
  setRequestSource(null)
  restore?.()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
  vi.restoreAllMocks()
})

describe("a member opening a Todo attachment", () => {
  it("reads the bytes the viewer asks for through the member source, which would refuse a route it does not map", async () => {
    const ref = gatewayFileRef(MEMBER_ATTACHMENT, "notes.md")
    expect(ref).not.toBeNull()
    const probe = await probeGatewayFile(ref!, new AbortController().signal)
    expect(probe).toMatchObject({ status: "ready", kind: "markdown", text: "# Notes" })
    expect(asked).toEqual([MEMBER_ATTACHMENT])
  })

  it("loads a thumbnail through the transport in the native shell", async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/member")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    const { result } = renderHook(() => useGatewayMediaSrc(MEMBER_ATTACHMENT))
    await waitFor(() => expect(result.current.src).toBe("blob:test/member"))
    expect(result.current.failed).toBe(false)
    expect(asked).toEqual([MEMBER_ATTACHMENT])
  })
})
