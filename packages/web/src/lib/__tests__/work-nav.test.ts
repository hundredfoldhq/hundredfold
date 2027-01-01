import { describe, expect, it } from "vitest"
import { staticPagesFor } from "@/components/global-search/static-pages"
import { APP_PAGES } from "@/components/shell/tabs/app-tabs"
import { matchAppRoute } from "@/lib/app-routes"
import { navigationFor } from "@/lib/nav"

/** The Work page is listed only while work grants are on: rail, phone and palette. */
describe("the Work page's entries", () => {
  const ids = (enabled: boolean) => {
    const navigation = navigationFor(false, false, {}, [], { work: enabled })
    return {
      rail: navigation.sidebarItems.map((item) => item.id),
      more: navigation.moreItems.map((item) => item.id),
      palette: staticPagesFor(false, false, { work: enabled }).map((page) => page.href),
    }
  }

  it("are absent while the feature is off", () => {
    const off = ids(false)
    expect(off.rail).not.toContain("work")
    expect(off.more).not.toContain("work")
    expect(off.palette).not.toContain("/work")
  })

  it("follow Auto-Dispatch while it is on", () => {
    const on = ids(true)
    expect(on.rail[on.rail.indexOf("auto-dispatch") + 1]).toBe("work")
    expect(on.more[on.more.indexOf("auto-dispatch") + 1]).toBe("work")
    expect(on.palette[on.palette.indexOf("/auto-dispatch") + 1]).toBe("/work")
  })

  it("can be pinned to the phone's bar", () => {
    expect(navigationFor(false, false, { bottomBar: ["chat", "work"] }, [], { work: true }).mobileItems.map((item) => item.id)).toEqual(["chat", "work", "more"])
  })

  it("open as a page of its own, at /work", () => {
    expect(matchAppRoute("/work")).toMatchObject({ id: "work", availability: "work-grants-enabled" })
    expect(APP_PAGES.find((page) => page.id === "work")!.matchPath("/work")).toEqual({ state: {} })
  })
})
