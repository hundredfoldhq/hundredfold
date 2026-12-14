import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { loadSettings } from "@/lib/settings"
import { SettingsProvider, useSettings } from "@/routes/settings-provider"

vi.mock("@/hooks/use-onboarding", () => ({ useOnboarding: () => ({ data: undefined }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark", setTheme: () => {} }) }))

// The transparency setting went with the glass identity: nothing draws differently for it. A browser that
// saved it still loads the rest of its settings, and the key is neither kept nor acted on.

function Probe() {
  const { settings, setTextScale } = useSettings()
  return (
    <>
      <output data-testid="scale">{settings.textScale}</output>
      <output data-testid="company">{settings.companyName}</output>
      <button type="button" onClick={() => setTextScale(1.25)}>Larger</button>
    </>
  )
}

const root = document.documentElement

beforeEach(() => localStorage.clear())
afterEach(() => {
  localStorage.clear()
  root.removeAttribute("data-transparency")
})

describe("settings saved with the retired transparency key", () => {
  it("still load, without the key", () => {
    for (const transparency of ["reduced", "full", "clear", 1, null]) {
      localStorage.setItem("hundredfold-settings", JSON.stringify({ transparency, textScale: 1.1, companyName: "Sample Co" }))
      const loaded = loadSettings()
      expect(loaded.textScale).toBe(1.1)
      expect(loaded.companyName).toBe("Sample Co")
      expect("transparency" in loaded).toBe(false)
    }
  })

  it("never mark the root, and the key is not written back on the next save", async () => {
    localStorage.setItem("hundredfold-settings", JSON.stringify({ transparency: "reduced", companyName: "Sample Co" }))
    render(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>,
    )

    expect((await screen.findByTestId("company")).textContent).toBe("Sample Co")
    expect(root.hasAttribute("data-transparency")).toBe(false)

    screen.getByRole("button", { name: "Larger" }).click()
    await waitFor(() => expect(JSON.parse(localStorage.getItem("hundredfold-settings") ?? "{}").textScale).toBe(1.25))
    expect(JSON.parse(localStorage.getItem("hundredfold-settings") ?? "{}")).not.toHaveProperty("transparency")
    expect(root.hasAttribute("data-transparency")).toBe(false)
  })
})

describe("the blocking bootstrap in index.html", () => {
  const html = readFileSync(resolve(__dirname, "../../../../index.html"), "utf8")
  const script = /<script>(\(function\(\)\{try\{var t=localStorage[\s\S]*?)<\/script>/.exec(html)?.[1] ?? ""

  afterEach(() => {
    root.removeAttribute("data-theme")
    root.style.removeProperty("--text-scale")
  })

  it("applies the text scale and leaves the root unmarked whatever transparency was saved", () => {
    expect(script).not.toBe("")
    localStorage.setItem("hundredfold-settings", JSON.stringify({ transparency: "reduced", textScale: 1.1 }))

    new Function(script)()

    expect(root.style.getPropertyValue("--text-scale")).toBe("1.1")
    expect(root.hasAttribute("data-transparency")).toBe(false)
  })
})
