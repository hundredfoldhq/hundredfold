import { describe, expect, it } from "vitest"
import { BOTTOM_BAR_PLACES, navigationFor, type NavItem } from "../nav"
import { listedItems, mergeOrder, navigationOrderOf, reorderedList } from "../nav-order"

const ids = (items: { id: string }[]) => items.map((item) => item.id)
const named = (...names: string[]) => names.map((id) => ({ id }))

describe("mergeOrder", () => {
  it("puts listed items first, in list order, and appends the rest in the order they came in", () => {
    expect(ids(mergeOrder(named("a", "b", "c", "d"), ["c", "a"]))).toEqual(["c", "a", "b", "d"])
  })

  it("skips an id nothing has, and takes a repeated one once", () => {
    expect(ids(mergeOrder(named("a", "b"), ["nope", "b", "b"]))).toEqual(["b", "a"])
  })

  it("leaves the order alone with no list", () => {
    expect(ids(mergeOrder(named("a", "b")))).toEqual(["a", "b"])
  })

  it("places an app id where the list has it once the app exists, and skips it until then", () => {
    const list = ["chat", "app:meal-prep", "todos"]
    expect(ids(mergeOrder(named("chat", "todos"), list))).toEqual(["chat", "todos"])
    expect(ids(mergeOrder(named("chat", "todos", "app:meal-prep"), list))).toEqual(list)
  })
})

describe("listedItems", () => {
  it("gives only what the list names", () => {
    expect(ids(listedItems(named("a", "b", "c"), ["c", "gone", "a"]))).toEqual(["c", "a"])
  })
})

describe("reorderedList", () => {
  it("writes the shown order when there was no list", () => {
    expect(reorderedList(undefined, ["b", "a"])).toEqual(["b", "a"])
  })

  it("keeps an id that is not shown behind the one it followed", () => {
    expect(reorderedList(["chat", "todos", "app:meal-prep", "org"], ["org", "chat", "todos"])).toEqual(["org", "chat", "todos", "app:meal-prep"])
  })

  it("keeps an id that led the list at the head", () => {
    expect(reorderedList(["app:meal-prep", "chat", "todos"], ["todos", "chat"])).toEqual(["app:meal-prep", "todos", "chat"])
  })
})

describe("navigationOrderOf", () => {
  it("reads lists of names, and takes anything else a hand edit left as no list", () => {
    expect(navigationOrderOf({ sidebar: ["chat", 7, "todos"], bottomBar: "chat", more: [] })).toEqual({ sidebar: ["chat", "todos"] })
    expect(navigationOrderOf(undefined)).toEqual({})
    expect(navigationOrderOf(null)).toEqual({})
  })
})

const PAGES_AFTER_ORG = ["cron", "limits", "statistics", "auto-dispatch", "hooks", "logs", "skills"]

describe("navigationFor with no lists", () => {
  const navigation = navigationFor(true, true)

  it("draws the rail as before: Chat, Consoles, Calendar, then the pages", () => {
    expect(ids(navigation.sidebarItems)).toEqual(["chat", "consoles", "calendar", "todos", "notes", "org", ...PAGES_AFTER_ORG, "settings"])
  })

  it("keeps the bar at Chat, Todos, Calendar and More", () => {
    expect(ids(navigation.mobileItems)).toEqual(["chat", "todos", "calendar", "more"])
  })

  it("lists More as before: Consoles first, Settings last", () => {
    expect(ids(navigation.moreItems)).toEqual(["consoles", "notes", "org", ...PAGES_AFTER_ORG, "settings"])
  })

  it("is what empty lists give too", () => {
    expect(navigationFor(true, true, navigationOrderOf({ sidebar: [], bottomBar: [], more: [] }))).toEqual(navigation)
  })
})

describe("navigationFor with the operator's lists", () => {
  it("orders the rail, sections included, with unlisted items after", () => {
    const rail = navigationFor(false, true, { sidebar: ["todos", "calendar", "settings"] }).sidebarItems
    expect(ids(rail)).toEqual(["todos", "calendar", "settings", "chat", "consoles", "org", ...PAGES_AFTER_ORG])
  })

  it("puts the first four of the bar list on the bar, More last, and a fifth on More", () => {
    const navigation = navigationFor(true, true, { bottomBar: ["org", "chat", "consoles", "settings", "todos"] })
    expect(BOTTOM_BAR_PLACES).toBe(4)
    expect(ids(navigation.mobileItems)).toEqual(["org", "chat", "consoles", "settings", "more"])
    expect(ids(navigation.pinnedItems)).toEqual(["org", "chat", "consoles", "settings", "todos"])
    expect(ids(navigation.moreItems)).toEqual(["todos", "calendar", "notes", ...PAGES_AFTER_ORG])
  })

  it("does not fill the bar with what is not listed, and counts only items that exist", () => {
    const navigation = navigationFor(false, false, { bottomBar: ["app:meal-prep", "calendar", "todos"] })
    expect(ids(navigation.mobileItems)).toEqual(["todos", "more"])
    expect(ids(navigation.moreItems)).toContain("chat")
  })

  it("orders More, and keeps the bar's items off it", () => {
    const navigation = navigationFor(false, false, { more: ["settings", "todos", "org"] })
    expect(ids(navigation.moreItems)).toEqual(["settings", "org", "consoles", ...PAGES_AFTER_ORG])
  })

  it("has the pages of More as the bar's overflow", () => {
    const navigation = navigationFor(false, false, { bottomBar: ["org"] })
    const overflow: NavItem[] = navigation.moreItems.filter((item) => item.id !== "consoles")
    expect(navigation.overflowItems).toEqual(overflow)
    expect(navigation.overflowHrefs).toContain("/")
  })
})
