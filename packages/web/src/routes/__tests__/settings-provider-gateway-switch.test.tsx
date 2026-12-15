import { act, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { switchProfileBoundStorage } from "@/lib/native-gateway-layout"

const useOnboarding = vi.fn()

vi.mock("@/hooks/use-onboarding", () => ({
  useOnboarding: () => useOnboarding(),
}))

import { SettingsProvider, useSettings } from "../settings-provider"

function Names() {
  const { settings } = useSettings()
  return (
    <span data-testid="names">
      {settings.portalName ?? "no portal"} / {settings.companyName ?? "no company"} / {settings.textScale}
    </span>
  )
}

beforeEach(() => {
  localStorage.clear()
  useOnboarding.mockReset()
  // The gateway being opened has not answered yet, and has no names of its own when it does.
  useOnboarding.mockReturnValue({ data: undefined })
})

describe("SettingsProvider across a gateway switch", () => {
  it("drops the names of the gateway that was left and keeps the person's settings", () => {
    localStorage.setItem("hundredfold-settings", JSON.stringify({ portalName: "Alpha", companyName: "Alpha Works", textScale: 1.1 }))
    render(
      <SettingsProvider>
        <Names />
      </SettingsProvider>,
    )
    expect(screen.getByTestId("names").textContent).toBe("Alpha / Alpha Works / 1.1")

    act(() => switchProfileBoundStorage(localStorage, "native:a", "native:b"))
    expect(screen.getByTestId("names").textContent).toBe("no portal / no company / 1.1")

    act(() => switchProfileBoundStorage(localStorage, "native:b", "native:a"))
    expect(screen.getByTestId("names").textContent).toBe("Alpha / Alpha Works / 1.1")
  })
})
