import { render, screen } from "@testing-library/react"
import type { ReactElement } from "react"
import { describe, expect, it } from "vitest"
import { LargeTitleHeader } from "../large-title-header"
import { PageScaffold } from "../page-scaffold"
import { PrimaryAction } from "../primary-action"

describe("LargeTitleHeader", () => {
  it("renders the large title in the scroll flow and the inline title in the sticky bar", () => {
    render(
      <PageScaffold header={<LargeTitleHeader title="Settings" subtitle="Portal, gateway and connectors" />}>
        <p>body</p>
      </PageScaffold>,
    )

    const large = document.querySelector(".hundredfold-large-title")
    const inline = document.querySelector(".hundredfold-inline-title")
    expect(large).toBeTruthy()
    expect(inline).toBeTruthy()
    expect(large?.textContent).toContain("Settings")
    expect(inline?.textContent).toContain("Settings")
    expect(screen.getByText("Portal, gateway and connectors")).toBeTruthy()
    expect(document.querySelector(".hundredfold-inline-title")?.contains(screen.getByText("Portal, gateway and connectors"))).toBe(false)
  })

  it("accepts a node title so a control can occupy the title slot", () => {
    render(
      <LargeTitleHeader title={<button type="button" data-testid="title-control">Home</button>} />,
    )
    expect(screen.getByTestId("title-control").textContent).toBe("Home")
    expect(document.querySelector(".hundredfold-large-title")).toBeTruthy()
  })

  // The stylesheet hides only a marked title, under reduced motion and without scroll timelines.
  it("marks a title as collapsing only where the inline bar repeats it", () => {
    const marked = (header: ReactElement, scroll?: "external") => {
      const { container, unmount } = render(
        <PageScaffold scroll={scroll} header={header}>
          <div />
        </PageScaffold>,
      )
      const result = container.querySelector(".hundredfold-large-title")?.hasAttribute("data-collapses")
      unmount()
      return result
    }

    expect(marked(<LargeTitleHeader title="Settings" />)).toBe(true)
    expect(marked(<LargeTitleHeader title={<button type="button">Home</button>} />)).toBe(false)
    expect(marked(<LargeTitleHeader title="Todos" />, "external")).toBe(false)
    expect(marked(<LargeTitleHeader title={<button type="button">Home</button>} />, "external")).toBe(false)
  })

  it("renders trailing in the sticky bar", () => {
    render(
      <LargeTitleHeader title="Plugins" trailing={<button type="button" aria-label="Rescan">go</button>} />,
    )
    expect(screen.getByRole("button", { name: "Rescan" })).toBeTruthy()
  })

  it("groups trailing controls with the primary action at the toolbar gap on an externally scrolled route", () => {
    render(
      <PageScaffold
        scroll="external"
        header={<LargeTitleHeader title="Todos" trailing={<button type="button" aria-label="Share">q</button>} />}
        primaryAction={<PrimaryAction aria-label="New todo" label="New Todo" testId="new" onClick={() => {}} />}
      >
        <div />
      </PageScaffold>,
    )
    const quick = screen.getByRole("button", { name: "Share" })
    const create = screen.getByTestId("new")
    const group = quick.parentElement
    expect(group?.contains(create)).toBe(true)
    expect(group?.className).toContain("gap-2")
    expect(document.querySelector("[data-slot='large-title-heading']")?.contains(quick)).toBe(false)
  })

  // Non-collapse is the rule for an externally scrolled route, not a shortfall
  // of one — see the `scroll="external"` clause in
  // docs/design/hundredfold-shell-contract.md.
  it("scroll=external keeps the large title: no inline bar, no scaffold scroll box", () => {
    const { container } = render(
      <PageScaffold scroll="external" header={<LargeTitleHeader title="Todos" />}>
        <div />
      </PageScaffold>,
    )
    expect(document.querySelector(".hundredfold-large-title")).toBeTruthy()
    expect(document.querySelector(".hundredfold-inline-title")).toBeNull()
    expect(container.querySelector("[data-scrollable]")).toBeNull()
  })

  it("sticky bar uses material with no hairline class", () => {
    const { container } = render(
      <PageScaffold header={<LargeTitleHeader title="More" />}>
        <p>body</p>
      </PageScaffold>,
    )
    const bar = container.querySelector("[data-slot='large-title-bar']")
    expect(bar?.className).toContain("--material-thick")
    expect(bar?.className).not.toMatch(/border/)
  })

  describe("body gap", () => {
    const gapOf = (el: Element | null) => el?.className.includes("mb-[22px]")

    it("puts the gap below the subtitle when there is one", () => {
      render(
        <PageScaffold header={<LargeTitleHeader title="Limits" subtitle="Engine usage" />}>
          <p>body</p>
        </PageScaffold>,
      )
      expect(gapOf(screen.getByText("Engine usage"))).toBe(true)
      expect(gapOf(document.querySelector(".hundredfold-large-title"))).toBeFalsy()
    })

    it("uses a spacer outside the large title when there is no subtitle", () => {
      render(
        <PageScaffold header={<LargeTitleHeader title="More" />}>
          <p>body</p>
        </PageScaffold>,
      )
      const title = document.querySelector(".hundredfold-large-title")
      const spacer = document.querySelector("[data-slot='large-title-gap']")
      // The title is display:none under reduced motion, which would take its margin with it.
      expect(spacer).toBeTruthy()
      expect(title?.contains(spacer)).toBe(false)
      expect(gapOf(title)).toBeFalsy()
    })

    it("bodyGap=false leaves the spacing to the page", () => {
      render(
        <PageScaffold header={<LargeTitleHeader title="Detail" subtitle="Sub" bodyGap={false} />}>
          <p>body</p>
        </PageScaffold>,
      )
      expect(gapOf(screen.getByText("Sub"))).toBeFalsy()
    })

    it("bodyGap=false adds no spacer either", () => {
      render(
        <PageScaffold header={<LargeTitleHeader title="Detail" bodyGap={false} />}>
          <p>body</p>
        </PageScaffold>,
      )
      expect(document.querySelector("[data-slot='large-title-gap']")).toBeNull()
    })

    it("spaces an externally scrolled route's header with the same gap, on the header itself", () => {
      render(
        <PageScaffold scroll="external" header={<LargeTitleHeader title="Todos" subtitle="3 open" />}>
          <div />
        </PageScaffold>,
      )
      // The collapsing pages' 22px, but not on the subtitle: when the trailing actions wrap under the
      // title the gap has to follow the wrapped row, so the header carries it.
      expect(gapOf(screen.getByText("3 open"))).toBeFalsy()
      const header = document.querySelector("[data-slot='large-title-header']")
      expect(header?.classList.contains("mb-[22px]")).toBe(true)
      expect(screen.getByText("3 open").classList.contains("mb-[22px]")).toBe(false)
    })

    it("bodyGap=false leaves an externally scrolled route's header without a gap", () => {
      render(
        <PageScaffold scroll="external" header={<LargeTitleHeader title="Todos" subtitle="3 open" bodyGap={false} />}>
          <div />
        </PageScaffold>,
      )
      expect(document.querySelector("[data-slot='large-title-header']")?.classList.contains("mb-3")).toBe(false)
    })
  })
})
