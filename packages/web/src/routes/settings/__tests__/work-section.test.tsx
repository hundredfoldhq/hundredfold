import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkGrants } from "@/lib/api-work-grants"
import { sampleCheck, sampleWorkGrants } from "@/routes/work/__tests__/sample"
import type { WorkGrantsConfig } from "../work/values"

/** Settings › Work over sample replies: what it shows of each machine, and what each control writes. */

const reads = vi.hoisted(() => ({ getWorkGrants: vi.fn(), checkHost: vi.fn() }))
vi.mock("@/lib/api-work-grants", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api-work-grants")>()), ...reads }))

import { WorkSettingsSection } from "../work/section"
import { budgetOf, defaultFor, inForce, joinWords, splitWords } from "../work/values"

const writes = vi.fn()

/** Holds the config the way the Settings page does: a write lands at its path. */
function Harness({ initial }: { initial: WorkGrantsConfig }) {
  const [config, setConfig] = useState<Record<string, unknown>>({ workGrants: initial })
  const write = (path: string[], value: unknown) => {
    writes(path.join("."), value)
    setConfig((previous) => {
      const next = structuredClone(previous)
      let at = next
      for (const key of path.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>
      at[path[path.length - 1]!] = value
      return next
    })
  }
  return <WorkSettingsSection config={config.workGrants as WorkGrantsConfig} onChange={write} saved={false} />
}

const NOW = Date.now()

function serve(change: (data: WorkGrants) => void = () => {}) {
  const data = sampleWorkGrants(NOW)
  change(data)
  reads.getWorkGrants.mockResolvedValue(data)
}

function renderSection(initial: WorkGrantsConfig = { enabled: true, hosts: { "atlas-1": { backend: "enforced" } } }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  )
}

const card = (name: string) => screen.findByRole("region", { name })

beforeEach(() => {
  vi.clearAllMocks()
  serve()
  reads.checkHost.mockImplementation((host: string) => Promise.resolve(sampleCheck(host)))
})

describe("Settings, Work", () => {
  it("offers only the switch while the feature is off", async () => {
    const user = userEvent.setup()
    renderSection({})
    expect((screen.getByRole("switch", { name: "Work grants" }) as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByRole("region", { name: "Machines" })).toBeNull()
    await user.click(screen.getByRole("switch", { name: "Work grants" }))
    expect(writes).toHaveBeenCalledWith("workGrants.enabled", true)
    expect(await card("atlas-1")).toBeTruthy()
  })

  it("shows a card per machine with its state, its uncovered sessions and whether containers are limited", async () => {
    serve((data) => Object.assign(data.hosts[1]!, { state: "not-working", reason: "Lingering is off for this user." }))
    renderSection()
    const atlas = await card("atlas-1")
    await waitFor(() => expect(within(atlas).getByText("Ready")).toBeTruthy())
    expect(atlas.textContent).toContain("3 running sessions are not covered yet.")
    const small = await card("atlas-2")
    expect(within(small).getByText("Containers not limited")).toBeTruthy()
    expect(within(small).getByText("Lingering is off for this user.")).toBeTruthy()
    expect(within(small).queryByText("Enforced")).toBeNull()
  })

  it("adds up the numbers and warns past the host's CPUs without refusing", async () => {
    const user = userEvent.setup()
    renderSection()
    const atlas = await card("atlas-1")
    await waitFor(() => expect(atlas.textContent).toContain("Kept free: 8 CPUs. 32 + 12 + 12 + 8 = 64."))
    const grants = within(atlas).getByRole("textbox", { name: "Grants" })
    await user.type(grants, "48{Enter}")
    expect(writes).toHaveBeenCalledWith("workGrants.hosts.atlas-1.grantCpus", 48)
    expect(atlas.textContent).toContain("48 + 12 + 12 = 72 CPUs, more than the machine\u2019s 64. The reserve is not guaranteed.")
  })

  it("leaves an emptied number to the host, and writes nothing it cannot read", async () => {
    const user = userEvent.setup()
    renderSection({ enabled: true, hosts: { "atlas-1": { backend: "enforced", grantCpus: 24 } } })
    const atlas = await card("atlas-1")
    const grants = within(atlas).getByRole("textbox", { name: "Grants" })
    await user.clear(grants)
    await user.type(grants, "lots{Enter}")
    expect(writes).not.toHaveBeenCalled()
    expect(within(atlas).getByRole("alert").textContent).toContain("a whole number")
    await user.clear(grants)
    await user.tab()
    expect(writes).toHaveBeenCalledWith("workGrants.hosts.atlas-1.grantCpus", null)
  })

  it("steps a number from the default it stands on", async () => {
    const user = userEvent.setup()
    renderSection()
    const atlas = await card("atlas-1")
    await waitFor(() => expect(atlas.textContent).toContain("of 64"))
    await user.click(within(atlas).getByRole("button", { name: "Fewer: One grant" }))
    expect(writes).toHaveBeenCalledWith("workGrants.hosts.atlas-1.grantSize", 7)
  })

  it("says the number in force when another gateway's is smaller", async () => {
    serve((data) => Object.assign(data.hosts[0]!, { gateways: 2, effective: { ...data.hosts[0]!.effective, grantCpus: 16 } }))
    renderSection()
    const atlas = await card("atlas-1")
    await waitFor(() => expect(atlas.textContent).toContain("In force: 16. Another gateway sharing this machine asks for less."))
    expect(atlas.textContent).toContain("2 gateways share this machine. The smallest of each CPU number is in force. For session and container CPUs, 0 means no limit and is not counted as the smallest.")
  })

  it("writes a command before the backend that needs it, and never the backend without one", async () => {
    const user = userEvent.setup()
    renderSection()
    const atlas = await card("atlas-1")
    await user.selectOptions(within(atlas).getByRole("combobox", { name: "How heavy work runs on atlas-1" }), "command")
    expect(writes).not.toHaveBeenCalled()
    expect(atlas.textContent).toContain("Not saved yet")
    expect(within(atlas).queryByRole("button", { name: "Check atlas-1" })).toBeNull()
    const field = within(atlas).getByPlaceholderText("remote-run --pool build")
    await user.type(field, "my-run ''{Enter}")
    expect(writes).not.toHaveBeenCalled()
    expect(atlas.textContent).toContain("a word is empty")
    await user.clear(field)
    await user.type(field, "my-run --name 'big pool' --{Enter}")
    expect(writes.mock.calls).toEqual([
      ["workGrants.hosts.atlas-1.command", ["my-run", "--name", "big pool", "--"]],
      ["workGrants.hosts.atlas-1.backend", "command"],
    ])
    await user.clear(field)
    await user.tab()
    expect(writes).toHaveBeenCalledTimes(2)
    expect(atlas.textContent).toContain("work sent elsewhere needs a command")
  })

  it("does not save a cleared command when the section is left", async () => {
    const user = userEvent.setup()
    const view = renderSection()
    const atlas = await card("atlas-1")
    await user.selectOptions(within(atlas).getByRole("combobox", { name: "How heavy work runs on atlas-1" }), "command")
    const field = within(atlas).getByPlaceholderText("remote-run --pool build")
    await user.type(field, "my-run{Enter}")
    await user.clear(field)
    await user.tab()
    view.unmount()
    expect(writes.mock.calls).toEqual([
      ["workGrants.hosts.atlas-1.command", ["my-run"]],
      ["workGrants.hosts.atlas-1.backend", "command"],
    ])
  })

  it("writes the backend at once where a command is already set", async () => {
    const user = userEvent.setup()
    renderSection({ enabled: true, hosts: { "atlas-1": { backend: "enforced", command: ["my-run"] } } })
    const atlas = await card("atlas-1")
    await user.selectOptions(within(atlas).getByRole("combobox", { name: "How heavy work runs on atlas-1" }), "command")
    expect(writes.mock.calls).toEqual([["workGrants.hosts.atlas-1.backend", "command"]])
  })

  it("warns that nothing is kept free while agent sessions have no limit", async () => {
    renderSection({ enabled: true, hosts: { "atlas-1": { backend: "enforced", sessionsCpus: 0 } } })
    const atlas = await card("atlas-1")
    await waitFor(() => expect(atlas.textContent).toContain("Agent sessions have no limit. The reserve is not guaranteed."))
    expect(atlas.textContent).not.toContain("Kept free")
  })

  it("shows a step that is only a note without a command box or a restart warning", async () => {
    const user = userEvent.setup()
    const check = sampleCheck("atlas-1")
    check.items.find((item) => item.id === "containers-limited")!.fix = { admin: true, commands: [], note: "The steps are not written yet." }
    reads.checkHost.mockResolvedValue(check)
    renderSection()
    const atlas = await card("atlas-1")
    await user.click(within(atlas).getByRole("button", { name: "Check atlas-1" }))
    const checks = await within(atlas).findByRole("list", { name: "Checks of atlas-1" })
    expect(within(checks).queryByRole("button", { name: "Copy commands" })).toBeNull()
    expect(within(checks).queryByLabelText("Commands to run")).toBeNull()
    expect(checks.textContent).toContain("Needs an administrator of this machine. Hundredfold never does it.")
    expect(checks.textContent).not.toContain("Docker restarts")
    expect(checks.textContent).toContain("The steps are not written yet.")
  })

  it("offers no list of defaults while there is none", async () => {
    serve((data) => Object.assign(data.heavy, { defaults: [] }))
    renderSection()
    await card("atlas-1")
    expect(screen.queryByRole("button", { name: /defaults/ })).toBeNull()
  })

  it("asks a machine only when told to, then shows the step an administrator runs and what it costs", async () => {
    const user = userEvent.setup()
    renderSection()
    const atlas = await card("atlas-1")
    expect(reads.checkHost).not.toHaveBeenCalled()
    await user.click(within(atlas).getByRole("button", { name: "Check atlas-1" }))
    expect(reads.checkHost).toHaveBeenCalledWith("atlas-1")
    const checks = await within(atlas).findByRole("list", { name: "Checks of atlas-1" })
    expect(checks.textContent).toContain("lingering")
    expect(checks.textContent).toContain("sudo systemctl restart docker")
    expect(checks.textContent).toContain("Hundredfold never runs it")
    expect(checks.textContent).toContain("Docker restarts once, which stops the containers that are running")
  })

  it("copies the commands of a step, and says so when it cannot", async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"))
    renderSection()
    const atlas = await card("atlas-1")
    await user.click(within(atlas).getByRole("button", { name: "Check atlas-1" }))
    const [copy] = await within(atlas).findAllByRole("button", { name: "Copy commands" })
    await user.click(copy!)
    expect(await within(atlas).findByText(/Not copied/)).toBeTruthy()
    await user.click(copy!)
    await waitFor(() => expect(copy!.textContent).toContain("Copied"))
    expect(within(atlas).queryByText(/Not copied/)).toBeNull()
    expect(writeText).toHaveBeenCalledTimes(2)
  })

  it("turns wrapping off and edits the heavy-command list", async () => {
    const user = userEvent.setup()
    renderSection()
    await card("atlas-1")
    expect(screen.getByRole("link", { name: "See the docs" }).getAttribute("href")).toContain("/docs/work-grants.md#")
    await user.click(screen.getByRole("switch", { name: "Wrap heavy commands" }))
    expect(writes).toHaveBeenCalledWith("workGrants.wrap", false)
    await user.type(screen.getByRole("textbox", { name: "Command to add" }), "make  release")
    await user.type(screen.getByRole("textbox", { name: "CPUs for it" }), "16")
    await user.click(screen.getByRole("button", { name: "Add" }))
    expect(writes).toHaveBeenCalledWith("workGrants.heavy.add", [{ match: "make release", cpus: 16 }])
    await user.click(await screen.findByRole("button", { name: /Show the 6 defaults/ }))
    await user.click(screen.getByRole("button", { name: "Take away pnpm build" }))
    expect(writes).toHaveBeenCalledWith("workGrants.heavy.remove", ["pnpm build"])
    await user.click(screen.getByRole("button", { name: "Remove make release" }))
    expect(writes).toHaveBeenLastCalledWith("workGrants.heavy.add", [])
  })
})

describe("the numbers", () => {
  it("work out the defaults the host would", () => {
    const of = (cpus: number) => (["grantCpus", "grantSize", "sessionCpus", "sessionsCpus", "containerCpus"] as const).map((key) => defaultFor(key, cpus))
    expect(of(64)).toEqual([32, 8, 4, 12, 12])
    expect(of(4)).toEqual([2, 2, 1, 1, 1])
    expect(defaultFor("grantCpus", null)).toBeNull()
  })

  it("count containers in the sum even while nothing limits them", () => {
    expect(budgetOf({}, null, 64, false)).toMatchObject({ promised: 56, free: 8, unbounded: ["containers"], atRisk: false })
  })

  it("take each share as set here, else as the host has it in force", () => {
    const effective = { grantCpus: 48, sessionsCpus: 16, containerCpus: 8 }
    expect(budgetOf({}, effective, 64, true)).toMatchObject({ parts: [48, 16, 8], promised: 72, atRisk: true })
    expect(budgetOf({ grantCpus: 24 }, effective, 64, true)).toMatchObject({ parts: [24, 16, 8], atRisk: false })
    expect(budgetOf({ sessionsCpus: 0 }, effective, 64, true)).toMatchObject({ unbounded: ["agent sessions"], atRisk: true })
  })

  it("name a number in force only when another gateway holds the host to less", () => {
    const effective = { grantCpus: 16, sessionsCpus: 12 }
    expect(inForce({}, effective, 2, "grantCpus", 64)).toBe(16)
    expect(inForce({}, effective, 2, "sessionsCpus", 64)).toBeNull()
    expect(inForce({}, effective, 1, "grantCpus", 64)).toBeNull()
    // Each gateway's wait and time limit are its own, whatever the host last answered with.
    expect(inForce({}, { waitMinutes: 5, runMinutes: 5 }, 2, "waitMinutes", 64)).toBeNull()
    expect(inForce({}, { waitMinutes: 5, runMinutes: 5 }, 2, "runMinutes", 64)).toBeNull()
  })

  it("part a command line into words and put it back", () => {
    expect(splitWords(`run --label "two words" ''`)).toEqual(["run", "--label", "two words", ""])
    expect(splitWords("run 'open")).toBeNull()
    expect(splitWords(joinWords(["a b", "it's", "c"]))).toEqual(["a b", "it's", "c"])
  })
})
