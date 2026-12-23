import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"

const baker = { name: "baker", displayName: "Baker", department: "kitchen", rank: "employee", engine: "claude", model: "sonnet", persona: "Bakes.", emoji: "🥐" }
const porter = { ...baker, name: "porter", displayName: "Porter", emoji: undefined }

vi.mock("@/lib/api", () => ({
  api: {
    getOrg: vi.fn(async () => ({ departments: ["kitchen"], employees: [baker, porter], hierarchy: { root: null, sorted: [], warnings: [] } })),
    getSessionsForGroup: vi.fn(async () => []),
  },
}))
vi.mock("@/hooks/use-onboarding", () => ({ useOnboarding: () => ({ data: undefined }) }))

import { emojiForName } from "@/lib/emoji-pool"
import { SettingsProvider } from "@/routes/settings-provider"
import { EmployeeDetail } from "@/components/org/employee-detail"
import { TabLead } from "@/routes/chat/layout/pane-tab-face"
import { AgentEmojiProvider } from "../agent-emoji"
import { EmployeeAvatar } from "../employee-avatar"

function mount(children: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SettingsProvider>
        <AgentEmojiProvider>{children}</AgentEmojiProvider>
      </SettingsProvider>
    </QueryClientProvider>,
  )
}

const pick = (emoji: string) => localStorage.setItem("hundredfold-settings", JSON.stringify({ employeeOverrides: { baker: { emoji } } }))
const shown = (id: string) => screen.getByTestId(id).textContent

function Everywhere({ name }: { name: string }) {
  return (
    <>
      <span data-testid="avatar"><EmployeeAvatar name={name} /></span>
      <span data-testid="tab"><TabLead tabId="session-1" employee={name} active /></span>
    </>
  )
}

beforeEach(() => localStorage.clear())

describe("an agent's emoji", () => {
  it("is the one its YAML sets, on an avatar and on a chat's tab", async () => {
    mount(<Everywhere name="baker" />)
    await waitFor(() => expect(shown("avatar")).toBe("🥐"))
    expect(shown("tab")).toBe("🥐")
  })

  it("is the operator's pick over the YAML one", async () => {
    pick("🚀")
    mount(<Everywhere name="baker" />)
    await waitFor(() => expect(shown("avatar")).toBe("🚀"))
    expect(shown("tab")).toBe("🚀")
  })

  it("comes from the name for an agent whose YAML sets none", async () => {
    mount(<><Everywhere name="porter" /><span data-testid="other"><EmployeeAvatar name="baker" /></span></>)
    await waitFor(() => expect(shown("other")).toBe("🥐"))
    expect(shown("avatar")).toBe(emojiForName("porter"))
  })

  it("goes back to the YAML one when the operator's pick is cleared", async () => {
    pick("🚀")
    mount(<EmployeeDetail name="baker" unwritten={baker as never} />)
    const avatar = await screen.findByRole("button", { name: "🚀" })
    fireEvent.click(avatar)
    fireEvent.click(screen.getByRole("button", { name: "Use the default" }))

    await waitFor(() => expect(within(avatar).getByText("🥐")).toBeTruthy())
    expect(JSON.parse(localStorage.getItem("hundredfold-settings")!).employeeOverrides.baker.emoji).toBeUndefined()
    fireEvent.click(avatar)
    expect(screen.queryByRole("button", { name: "Use the default" })).toBeNull()
  })
})
