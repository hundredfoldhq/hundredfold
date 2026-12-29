import "@/test/preload-dialogs"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { NativeGatewayProfilesSnapshot } from "@/lib/native-gateway-profiles"
import { NO_KEYRING_NOTICE, resetCredentialStorageNotice } from "@/lib/native-credential-storage"
import { NativePairingDialog, NativePairingScreen } from "./native-pairing-screen"

const pairAndInstall = vi.fn()
const pairProfile = vi.fn()
const select = vi.fn()
const remove = vi.fn()
const retry = vi.fn()
let snapshot: NativeGatewayProfilesSnapshot | undefined

vi.mock("@/lib/native-gateway-bootstrap", () => ({
  pairAndInstallNativeGateway: (...args: unknown[]) => pairAndInstall(...args),
  pairNativeGatewayProfile: (...args: unknown[]) => pairProfile(...args),
  nativeGatewayProfiles: () => (snapshot
    ? { subscribe: () => () => {}, snapshot: () => snapshot, select, remove, retry }
    : undefined),
}))

const alpha = { id: "alpha", origin: "http://127.0.0.1:7799", name: "Alpha", deviceId: "device:alpha" }
const beta = { id: "beta", origin: "http://127.0.0.1:7800", name: "Beta", deviceId: "device:beta" }

describe("NativePairingScreen", () => {
  beforeEach(() => {
    snapshot = undefined
    for (const spy of [pairAndInstall, pairProfile, select, remove, retry]) spy.mockReset()
  })

  it("pairs an explicit gateway origin and code", async () => {
    pairAndInstall.mockResolvedValue("http://127.0.0.1:7779")
    const onPaired = vi.fn()
    render(<NativePairingScreen onPaired={onPaired} />)
    fireEvent.change(screen.getByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    fireEvent.click(screen.getByRole("button", { name: "Pair gateway" }))
    await waitFor(() => expect(onPaired).toHaveBeenCalledWith("http://127.0.0.1:7779"))
    expect(pairAndInstall).toHaveBeenCalledWith("http://127.0.0.1:7779", "ABCD-EFGH")
  })

  it("shows the shell's own reason when pairing rejects with a { code, message } object", async () => {
    pairAndInstall.mockRejectedValue({ code: "pair-rejected", message: "The pairing code is invalid or expired" })
    render(<NativePairingScreen />)
    fireEvent.change(screen.getByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    fireEvent.click(screen.getByRole("button", { name: "Pair gateway" }))
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The pairing code is invalid or expired"))
  })

  it("rejects a malformed gateway address in the form and says what formats are accepted", async () => {
    render(<NativePairingScreen />)
    fireEvent.change(screen.getByLabelText("Gateway origin"), { target: { value: "not a url" } })
    fireEvent.change(screen.getByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    fireEvent.click(screen.getByRole("button", { name: "Pair gateway" }))
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Invalid gateway address.*https:\/\/gateway\.example\.com/))
    expect(pairAndInstall).not.toHaveBeenCalled()
  })

  it("accepts a bare gateway domain and passes it for normalisation", async () => {
    pairAndInstall.mockResolvedValue("https://gateway.example.com")
    render(<NativePairingScreen />)
    fireEvent.change(screen.getByLabelText("Gateway origin"), { target: { value: "gateway.example.com" } })
    fireEvent.change(screen.getByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    fireEvent.click(screen.getByRole("button", { name: "Pair gateway" }))
    await waitFor(() => expect(pairAndInstall).toHaveBeenCalledWith("gateway.example.com", "ABCD-EFGH"))
  })

  it("keeps the generic message only for a rejection that carries none", async () => {
    pairAndInstall.mockRejectedValue(undefined)
    render(<NativePairingScreen />)
    fireEvent.change(screen.getByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    fireEvent.click(screen.getByRole("button", { name: "Pair gateway" }))
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The gateway did not answer"))
  })

  it("offers the other paired gateways when the remembered one stopped answering", async () => {
    snapshot = {
      profiles: [alpha, beta],
      activeId: alpha.id,
      generation: 1,
      status: "unreachable",
      failedProfileId: alpha.id,
      error: "connection refused",
      activeReachable: false,
    }
    select.mockResolvedValue(undefined)
    render(<NativePairingScreen />)

    expect(screen.getByRole("heading", { name: "Cannot reach Alpha" })).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toContain("connection refused")
    expect(screen.getByLabelText("Gateway origin")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Use" }))
    await waitFor(() => expect(select).toHaveBeenCalledWith(beta.id))

    fireEvent.click(screen.getByRole("button", { name: "Remove Beta" }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith(beta.id))
  })

  it("names the connecting state of the gateway being switched to, not by the spinner alone", async () => {
    snapshot = {
      profiles: [alpha, beta],
      activeId: alpha.id,
      generation: 1,
      status: "unreachable",
      failedProfileId: alpha.id,
      activeReachable: false,
    }
    select.mockReturnValue(new Promise(() => {}))
    render(<NativePairingScreen />)

    fireEvent.click(screen.getByRole("button", { name: "Use" }))
    expect(await screen.findByRole("img", { name: "Connecting to Beta" })).toBeTruthy()
  })

  it("retries the active gateway rather than switching away from it", async () => {
    snapshot = {
      profiles: [alpha],
      activeId: alpha.id,
      generation: 1,
      status: "unreachable",
      failedProfileId: alpha.id,
      activeReachable: false,
    }
    retry.mockResolvedValue(undefined)
    render(<NativePairingScreen />)

    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    await waitFor(() => expect(retry).toHaveBeenCalled())
    expect(select).not.toHaveBeenCalled()
  })

  it("keeps naming the unreachable active gateway after a switch to another one fails", () => {
    snapshot = {
      profiles: [alpha, beta],
      activeId: alpha.id,
      generation: 1,
      status: "unreachable",
      // The later failed switch overwrote the record of alpha's own failure.
      failedProfileId: beta.id,
      error: "connection refused",
      activeReachable: false,
    }
    render(<NativePairingScreen />)

    expect(screen.getByRole("heading", { name: "Cannot reach Alpha" })).toBeTruthy()
  })

  it("says why no workspace is open when the saved one is no longer paired, and lists the others to choose from", () => {
    snapshot = {
      profiles: [alpha, beta],
      generation: 0,
      status: "ready",
      activeReachable: false,
      notice: "The workspace you last used is no longer paired. Choose a workspace to continue.",
    }
    render(<NativePairingScreen />)

    expect(screen.getByRole("status").textContent).toContain("no longer paired")
    expect(screen.getByText("Alpha")).toBeTruthy()
    expect(screen.getByText("Beta")).toBeTruthy()
  })

  it("waits on the connecting state while the remembered gateway is being checked", () => {
    snapshot = { profiles: [alpha], activeId: alpha.id, generation: 0, status: "checking", activeReachable: false }
    render(<NativePairingScreen />)
    expect(screen.getByText("Connecting to Alpha...")).toBeTruthy()
    expect(screen.queryByLabelText("Pair code")).toBeNull()
  })

  it("says it is starting the gateway rather than only connecting", () => {
    snapshot = { profiles: [alpha], activeId: alpha.id, generation: 0, status: "starting", activeReachable: false }
    render(<NativePairingScreen />)
    expect(screen.getByRole("status").textContent).toBe("Starting Alpha on this computer...")
    expect(screen.queryByLabelText("Pair code")).toBeNull()
  })

  it("leaves the other paired gateways within reach while it starts one", async () => {
    snapshot = { profiles: [alpha, beta], activeId: alpha.id, generation: 0, status: "starting", activeReachable: false }
    select.mockResolvedValue(undefined)
    render(<NativePairingScreen />)
    expect(screen.queryByText("Alpha")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Use" }))
    await waitFor(() => expect(select).toHaveBeenCalledWith(beta.id))
  })

  it("says why the gateway was not started, with a way to try again", async () => {
    snapshot = {
      profiles: [alpha],
      activeId: alpha.id,
      generation: 0,
      status: "unreachable",
      activeReachable: false,
      startError: "Could not find Node.js 22.14 or newer (23.6 on version 23) to run Hundredfold.",
    }
    retry.mockResolvedValue(undefined)
    render(<NativePairingScreen />)

    expect(screen.getByRole("alert").textContent).toContain("Could not find Node.js 22.14 or newer (23.6 on version 23)")
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1))
  })
})

describe("NativePairingScreen while Try again starts the gateway", () => {
  it("leaves the others usable, and the retry ending does not end the choice made meanwhile", async () => {
    for (const spy of [select, retry]) spy.mockReset()
    const failed: NativeGatewayProfilesSnapshot = {
      profiles: [alpha, beta], activeId: alpha.id, generation: 0, status: "unreachable", activeReachable: false, startError: "It did not start.",
    }
    snapshot = failed
    let endRetry!: (error: Error) => void
    retry.mockReturnValue(new Promise((_, reject) => { endRetry = reject }))
    select.mockReturnValue(new Promise(() => {}))
    const { rerender } = render(<NativePairingScreen />)
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    snapshot = { ...failed, status: "starting", startError: undefined }
    rerender(<NativePairingScreen />)

    const use = screen.getByRole<HTMLButtonElement>("button", { name: "Use" })
    expect(use.disabled).toBe(false)
    fireEvent.click(use)
    expect(select).toHaveBeenCalledWith(beta.id)
    expect(screen.getByRole("img", { name: "Connecting to Beta" })).toBeTruthy()

    await act(async () => endRetry(new Error("too late")))
    expect(screen.getByRole("img", { name: "Connecting to Beta" })).toBeTruthy()
    snapshot = failed
    rerender(<NativePairingScreen />)
    expect(screen.queryByText("too late")).toBeNull()
  })
})

describe("NativePairingScreen on a phone", () => {
  beforeEach(() => {
    snapshot = undefined
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15")
  })
  afterEach(() => vi.restoreAllMocks())

  it("starts with an empty origin and asks for an HTTPS address, not this device's loopback", () => {
    render(<NativePairingScreen />)
    const origin = screen.getByLabelText("Gateway origin") as HTMLInputElement
    expect(origin.value).toBe("")
    expect(origin.placeholder).toMatch(/^https:\/\//)
    expect(document.body.textContent).not.toMatch(/127\.0\.0\.1|Mac\b/)
    expect(document.body.textContent).toContain("HTTPS address")
  })

  it("does not pair until an origin is typed", () => {
    render(<NativePairingScreen />)
    fireEvent.change(screen.getByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    expect((screen.getByRole("button", { name: "Pair gateway" }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe("NativePairingDialog", () => {
  beforeEach(() => { pairProfile.mockReset() })
  afterEach(() => vi.restoreAllMocks())

  async function openDialog() {
    render(<NativePairingDialog open onOpenChange={() => {}} />)
    fireEvent.change(await screen.findByLabelText("Pair code"), { target: { value: "ABCD-EFGH" } })
    fireEvent.click(screen.getByRole("button", { name: "Pair gateway" }))
  }

  it("shows the shell's own reason when pairing rejects with a { code, message } object", async () => {
    pairProfile.mockRejectedValue({ code: "insecure-origin", message: "HTTP gateways are allowed only on literal loopback addresses" })
    await openDialog()
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("HTTP gateways are allowed only on literal loopback addresses"))
  })

  it("falls back to Pairing failed when the rejection carries no message", async () => {
    pairProfile.mockRejectedValue({ code: "x" })
    await openDialog()
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Pairing failed"))
  })

  it("starts empty on a phone", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130 Mobile")
    render(<NativePairingDialog open onOpenChange={() => {}} />)
    expect(((await screen.findByLabelText("Gateway origin")) as HTMLInputElement).value).toBe("")
  })
})

describe("the pairing UI says where a pairing is kept", () => {
  afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__; resetCredentialStorageNotice() })
  beforeEach(() => {
    resetCredentialStorageNotice()
    snapshot = undefined
  })

  function linuxShell(persistent: boolean) {
    window.__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", platform: "linux", credentialStoreStatus: async () => ({ persistent }) } as never
  }

  it("tells the person on the pairing screen, once, when the system has no keyring", async () => {
    linuxShell(false)
    render(<NativePairingScreen />)
    expect((await screen.findAllByTestId("credential-storage-notice"))).toHaveLength(1)
    expect(screen.getByTestId("credential-storage-notice").textContent).toBe(NO_KEYRING_NOTICE)
  })

  it("tells the person in the Add gateway dialog too", async () => {
    linuxShell(false)
    render(<NativePairingDialog open onOpenChange={() => {}} />)
    expect((await screen.findByTestId("credential-storage-notice")).textContent).toBe(NO_KEYRING_NOTICE)
  })

  it("says nothing when the pairing will be kept", async () => {
    linuxShell(true)
    render(<NativePairingScreen />)
    await screen.findByRole("button", { name: "Pair gateway" })
    expect(screen.queryByTestId("credential-storage-notice")).toBeNull()
  })
})
