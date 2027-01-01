import { describe, expect, it } from "vitest"
import { APP_PATH_MAX, appLine, appPlace, isAppId, isAppPart, isAppPath, isAppSize, readAppLine, type AppPlace } from "./note-apps.js"

const long = `/${"a".repeat(APP_PATH_MAX - 1)}`

describe("what a plain app, path, part and size are", () => {
  it("takes an app's id of 2 to 39 small letters, digits and hyphens, the first no hyphen", () => {
    for (const id of ["ab", "meal-prep", "0x", "a".repeat(39)]) expect(isAppId(id), id).toBe(true)
    for (const id of ["a", "a".repeat(40), "-meal", "Meal", "meal_prep", "meal prep", "meal/prep", "..", "", "meal\n", 12, null, undefined, ["ab"]]) {
      expect(isAppId(id), JSON.stringify(id)).toBe(false)
    }
  })

  it("takes a path of plain names below `/`", () => {
    for (const path of ["/", "/freezer", "/a/b/c", "/A.b_c~d-e", "/a.", long]) expect(isAppPath(path), path).toBe(true)
    const refused = [
      "", "freezer", "//", "/freezer/", "/a//b", "/.", "/..", "/../x", "/a/../b", "/.hidden", "/a/.b", "/a b", "/a?b", "/a#b",
      "/a%2e", "/a\\b", "/a:b", "/a\n", "/é", "https://example.test/a", `${long}a`, 1, null, undefined,
    ]
    for (const path of refused) expect(isAppPath(path), JSON.stringify(path)).toBe(false)
  })

  it("takes the page or the panel, and a size from 0 to 10,000", () => {
    expect([isAppPart("page"), isAppPart("panel")]).toEqual([true, true])
    for (const part of ["", "Page", "widget", null, undefined]) expect(isAppPart(part), String(part)).toBe(false)
    for (const size of [0, 1, 360.5, 10_000]) expect(isAppSize(size), String(size)).toBe(true)
    for (const size of [-1, 10_000.5, Infinity, -Infinity, NaN, "360", null, undefined]) expect(isAppSize(size), String(size)).toBe(false)
  })
})

describe("the app a block's values name", () => {
  it("is at `/` with no path and the page with no part", () => {
    expect(appPlace("meal-prep")).toEqual({ app: "meal-prep", path: "/", part: "page" })
    expect(appPlace("meal-prep", "/freezer", "panel")).toEqual({ app: "meal-prep", path: "/freezer", part: "panel" })
  })

  it("is none where one of them is not plain", () => {
    for (const [app, path, part] of [[undefined], ["Meal"], ["meal-prep", "/.."], ["meal-prep", null], ["meal-prep", "/", "widget"]]) {
      expect(appPlace(app, path, part), JSON.stringify([app, path, part])).toBeNull()
    }
  })
})

describe("the line that names an app", () => {
  const places: Array<[string, AppPlace]> = [
    ["meal-prep", { app: "meal-prep", path: "/", part: "page" }],
    ["meal-prep/freezer", { app: "meal-prep", path: "/freezer", part: "page" }],
    ["meal-prep panel", { app: "meal-prep", path: "/", part: "panel" }],
    ["meal-prep/freezer/top panel", { app: "meal-prep", path: "/freezer/top", part: "panel" }],
  ]

  it("is read back as it is written", () => {
    for (const [line, place] of places) {
      expect(readAppLine(line), line).toEqual(place)
      expect(appLine(place), line).toBe(line)
    }
    expect(readAppLine("  meal-prep  ")).toEqual(places[0]![1])
  })

  it("is no other words", () => {
    const words = [
      "", "a", "Meal-prep", "meal prep", "meal-prep/", "meal-prep/..", "meal-prep/a/../b", "meal-prep/.env", "meal-prep?x=1",
      "meal-prep#a", "meal-prep page", "meal-prep  panel", "https://example.test/", "meal-prep\nmeal-prep", `meal-prep${long}a`,
      "-meal", "constructor()",
    ]
    for (const line of words) expect(readAppLine(line), JSON.stringify(line)).toBeNull()
  })
})
