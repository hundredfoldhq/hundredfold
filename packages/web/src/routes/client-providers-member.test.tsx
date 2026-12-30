import { fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { ClientProviders } from "./client-providers"

/** A signed-in member gets their own app; nothing of the operator's shell (plugins, the socket bridge) mounts for them. */
let principal: { kind: string } | null = null
const passThrough = vi.hoisted(() => ({ children }: { children: ReactNode }) => children)

vi.mock("@/routes/providers", () => ({ ThemeProvider: passThrough }))
vi.mock("@/routes/auth-provider", () => ({ AuthProvider: passThrough, AuthGate: passThrough, useAuth: () => ({ principal }), useAuthOptional: () => ({ principal }) }))
vi.mock("@/routes/settings-provider", () => ({ SettingsProvider: passThrough, DocumentTitle: () => null, useSettings: () => ({ settings: {} }) }))
vi.mock("@/hooks/use-gateway", () => ({ GatewayProvider: passThrough, useGateway: () => ({ connected: false, subscribe: () => () => {} }) }))
vi.mock("@/hooks/use-query-invalidation", () => ({ useQueryInvalidation: () => {} }))
vi.mock("@/components/brand-favicon", () => ({ BrandFavicon: () => null }))
vi.mock("@/routes/member/member-root", () => ({ default: () => <div data-testid="member-app" /> }))

describe("ClientProviders by principal", () => {
  it("mounts only the member app for a member", async () => {
    principal = { kind: "member" }
    render(<MemoryRouter><ClientProviders><div data-testid="operator-routes" /></ClientProviders></MemoryRouter>)
    expect(await screen.findByTestId("member-app")).toBeTruthy()
    expect(screen.queryByTestId("operator-routes")).toBeNull()
  })

  it("mounts the operator's app, and no member app, for the operator and when there is no principal", async () => {
    for (const p of [{ kind: "operator" }, null]) {
      principal = p
      const { unmount } = render(<MemoryRouter><ClientProviders><div data-testid="operator-routes" /></ClientProviders></MemoryRouter>)
      expect(screen.getByTestId("operator-routes")).toBeTruthy()
      expect(screen.queryByTestId("member-app")).toBeNull()
      unmount()
    }
  })
})

describe("ClientProviders and a held key", () => {
  it("has the app-wide guard on: a held Enter presses nothing focus moved to", async () => {
    const [opener, confirm] = [0, 1].map(() => document.body.appendChild(document.createElement("button")))
    fireEvent.keyDown(opener!, { key: "Enter" })
    await vi.waitFor(() => expect(fireEvent.keyDown(confirm!, { key: "Enter", repeat: true })).toBe(false))
    opener!.remove()
    confirm!.remove()
  })
})
