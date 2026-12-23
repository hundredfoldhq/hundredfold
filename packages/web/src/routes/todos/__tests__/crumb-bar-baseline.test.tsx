import { render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { CrumbBar } from "../task-page/crumb-bar"

/* The bar mixes 13px sans labels, 11.5px mono ids and an icon-led repeat item. Centring their boxes
 * (`items-center`) lands each font's baseline on a different line, by a margin that depends on the
 * font's metrics, so the row aligns on the text baseline instead and icons, which have none of their
 * own, sit on it. jsdom lays nothing out, so this pins the classes; the baselines themselves were
 * measured in a real browser. */

function renderBar() {
  render(
    <CrumbBar
      boardLabel="Platform"
      onBack={() => {}}
      ancestors={[{ id: "TSK-1", title: "Parent" }]}
      repeat={{ title: "Weekly check", onOpen: () => {} }}
      id="TSK-12"
      title="A Todo with a long title"
      onOpenAncestor={() => {}}
      onCopyId={() => {}}
      mobile={false}
    />,
  )
}

it("aligns the segments on the text baseline, not by centring their boxes", () => {
  renderBar()

  const row = screen.getByTestId("task-crumb-board").parentElement
  expect(row?.className).toContain("items-baseline")
  expect(row?.className).not.toContain("items-center")
  const ancestorGroup = screen.getByTestId("task-crumb-TSK-1").parentElement
  expect(ancestorGroup?.className).toContain("items-baseline")
  const repeat = screen.getByTestId("task-crumb-repeat")
  expect(repeat.className).toContain("items-baseline")
  expect(repeat.parentElement?.className).toContain("items-baseline")
})

it("sits every icon on the baseline instead of centring it on its box", () => {
  renderBar()

  const row = screen.getByTestId("task-crumb-board").parentElement as HTMLElement
  const icons = [...row.querySelectorAll("svg")]
  expect(icons.length).toBeGreaterThan(0)
  for (const icon of icons) {
    expect(icon.getAttribute("class")).toContain("self-baseline")
    expect(icon.getAttribute("class")).not.toContain("self-center")
  }
  // The icons are nudged down from the baseline to the text's cap-height centre: 1px for the
  // 11px chevrons, 1.5px for the 12px repeat icon.
  const repeatIcon = screen.getByTestId("task-crumb-repeat").querySelector("svg")
  expect(repeatIcon?.getAttribute("class")).toContain("top-[1.5px]")
  const chevrons = icons.filter((icon) => icon !== repeatIcon)
  expect(chevrons.length).toBeGreaterThan(0)
  for (const chevron of chevrons) expect(chevron.getAttribute("class")).toContain("top-px")
})
