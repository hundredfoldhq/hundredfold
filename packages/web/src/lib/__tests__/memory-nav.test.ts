import { describe, expect, it } from "vitest"
import { staticPagesFor } from "@/components/global-search/static-pages"
import { navigationFor } from "@/lib/nav"

/** Memory and Work are each listed by their own switch, in the rail, on the phone and in the palette. */
describe("the Memory page's entries", () => {
  const listed = (work: boolean, memory: boolean) => {
    const navigation = navigationFor(false, false, {}, [], { work, memory })
    return [
      navigation.sidebarItems.map((item) => item.href),
      navigation.moreItems.map((item) => item.href),
      staticPagesFor(false, false, { work, memory }).map((page) => page.href),
    ]
  }

  it.each([[false, false], [false, true], [true, false], [true, true]])("with work grants %s and memory %s", (work, memory) => {
    for (const hrefs of listed(work, memory)) {
      expect(hrefs.includes("/memory")).toBe(memory)
      expect(hrefs.includes("/work")).toBe(work)
      if (memory) expect(hrefs[hrefs.indexOf("/limits") + 1]).toBe("/memory")
      if (work) expect(hrefs[hrefs.indexOf("/auto-dispatch") + 1]).toBe("/work")
    }
  })

  it("can be pinned to the phone's bar", () => {
    expect(navigationFor(false, false, { bottomBar: ["chat", "memory"] }, [], { memory: true }).mobileItems.map((item) => item.id)).toEqual(["chat", "memory", "more"])
  })
})
