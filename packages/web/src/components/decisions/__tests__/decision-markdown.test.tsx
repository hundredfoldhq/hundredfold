import { screen, waitFor, within } from "@testing-library/react"
import { beforeAll, describe, expect, it, vi } from "vitest"
import { DecisionCard } from "../decision-card"
import { decision, renderWithClient } from "./fixtures"

vi.mock("@/components/ui/employee-avatar", () => ({ EmployeeAvatar: () => <span /> }))

// The renderer is a lazy chunk; a cold import of it on a busy machine outlasts a test's waits.
beforeAll(async () => {
  await import("../decision-markdown")
}, 60_000)

const CONTEXT = [
  "**The fault:** something sometimes fails.",
  "",
  "- **Test:** 10 of 252 runs failed.",
  "- **How bad:** a retry of `sync` always worked, ~5 min or ~10.",
  "",
  "**Already merged:** see [the change](https://example.com/change).",
].join("\n")

describe("a decision's markdown", () => {
  it.each(["chat", "todo", "needs-you"] as const)("renders the context's paragraphs, lists and inline formatting on %s", async (surface) => {
    renderWithClient(<DecisionCard decision={decision({ context: CONTEXT })} surface={surface} />)
    const context = screen.getByTestId("decision-context")
    await waitFor(() => expect(within(context).getAllByRole("listitem")).toHaveLength(2))
    expect(context.querySelectorAll("p")).toHaveLength(2)
    expect([...context.querySelectorAll("strong")].map((node) => node.textContent)).toEqual(["The fault:", "Test:", "How bad:", "Already merged:"])
    expect(context.querySelector("code")?.textContent).toBe("sync")
    expect(within(context).getByRole("link", { name: "the change" }).getAttribute("href")).toBe("https://example.com/change")
    expect(context.querySelector("del")).toBeNull()
    expect(context.textContent).not.toContain("**")
  })

  it("keeps the numbers a list was written with", async () => {
    const context = "10. of 12 tenants failed.\n\nRisk: high.\n\n12. Archive them"
    renderWithClient(<DecisionCard decision={decision({ context })} surface="chat" />)
    const body = screen.getByTestId("decision-context")
    await waitFor(() => expect([...body.querySelectorAll("ol")].map((list) => list.getAttribute("start"))).toEqual(["10", "12"]))
  })

  it("drops no line of the context that reads as a definition", async () => {
    const context = "**Ready.**\n\n[Risk]: irreversible\n\n[^note]: check first"
    renderWithClient(<DecisionCard decision={decision({ context })} surface="chat" />)
    const body = screen.getByTestId("decision-context")
    await waitFor(() => expect(body.querySelector("strong")).toBeTruthy())
    expect(body.textContent).toContain("[Risk]: irreversible")
    expect(body.textContent).toContain("[^note]: check first")
  })

  it.each([
    ["an image", "![chart](https://example.com/chart.png)", "chart", "https://example.com/chart.png"],
    ["an image with no alt text", "![](https://example.com/chart.png)", "https://example.com/chart.png", "https://example.com/chart.png"],
    ["an image inside a link", "[![chart](https://example.com/chart.png)](https://example.com/report)", "chart", "https://example.com/report"],
    ["an image with no alt text inside a formatted link", "[**![](https://example.com/chart.png)**](https://example.com/report)", "https://example.com/chart.png", "https://example.com/report"],
    ["a link with no text", "[](https://example.com/report)", "https://example.com/report", "https://example.com/report"],
  ])("shows %s as one readable link and loads nothing", async (_, context, name, href) => {
    renderWithClient(<DecisionCard decision={decision({ context })} surface="chat" />)
    const body = screen.getByTestId("decision-context")
    await waitFor(() => expect(within(body).getByRole("link").getAttribute("href")).toBe(href))
    expect(body.textContent).toBe(name)
    expect(body.querySelector("img, a a")).toBeNull()
  })

  it("keeps a reference-style image as written", async () => {
    const context = "**Ready.** ![chart][one]\n\n[one]: https://example.com/chart.png"
    renderWithClient(<DecisionCard decision={decision({ context })} surface="chat" />)
    const body = screen.getByTestId("decision-context")
    await waitFor(() => expect(body.querySelector("strong")).toBeTruthy())
    expect(body.textContent).toContain("![chart][one]")
    expect(body.textContent).toContain("[one]: https://example.com/chart.png")
    expect(body.querySelector("img")).toBeNull()
  })

  it("never turns raw HTML in the context or a detail into elements", async () => {
    const html = 'Before <img src="x" onerror="alert(1)"> <script>alert(2)</script> **after**'
    renderWithClient(<DecisionCard decision={decision({ context: html, options: [{ n: 1, label: "Go", detail: html }] })} surface="chat" />)
    const card = screen.getByRole("group")
    await waitFor(() => expect(card.querySelectorAll("[data-testid=decision-context] strong, button strong")).toHaveLength(2))
    expect(card.querySelector("img, script")).toBeNull()
  })

  it("formats an option's detail inline, keeping links, lists and headings as written so the button holds no control", async () => {
    const options = [
      { n: 1, label: "Widen", detail: "**Safe:** run `check` first, see [notes](https://example.com)." },
      { n: 2, label: "Wait", detail: "10. of 12 tenants" },
    ]
    renderWithClient(<DecisionCard decision={decision({ options })} surface="chat" />)
    const first = screen.getByTestId("decision-option-1")
    await waitFor(() => expect(first.querySelector("strong")?.textContent).toBe("Safe:"))
    expect(first.querySelector("code")?.textContent).toBe("check")
    expect(first.querySelector("a, p")).toBeNull()
    expect(first.textContent).toContain("[notes](https://example.com)")
    const second = screen.getByTestId("decision-option-2")
    expect(second.querySelector("ol, li")).toBeNull()
    expect(second.textContent).toContain("10. of 12 tenants")
  })
})
