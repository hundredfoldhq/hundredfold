import { describe, expect, it } from "vitest"
import { AppsApiError } from "@/apps/api"
import type { AppRow } from "@/apps/types"
import { hasNoApps, whyNot, whyStopped } from "./why-not"

const row = (more: Partial<AppRow> = {}) => ({ id: "meal-prep", name: "Meal prep", enabled: true, status: "ok", ...more }) as AppRow
const asked = (more: Partial<Parameters<typeof whyNot>[0]> = {}) => whyNot({ plain: true, row: row(), known: true, error: null, ...more })
const refused = (status: number) => new AppsApiError("no", status)

describe("why an app in a note is not running", () => {
  it("says nothing of one that can be drawn", () => expect(asked()).toBeNull())

  it.each([
    ["what the note says is not plain", { plain: false }, { says: "This app can’t be shown." }],
    ["the reader has no apps", { row: undefined, error: refused(403) }, { says: "You can’t use custom apps here." }],
    ["it is not there", { row: undefined }, { says: "This app is not installed." }],
    ["it is not known yet", { row: undefined, known: false }, { says: "" }],
    ["it is off", { row: row({ enabled: false }) }, { says: "This app is off.", offer: "settings" }],
    ["it could not be built", { row: row({ status: "error", error: "Line 3" }) }, { says: "This app could not load.", more: "Line 3" }],
  ])("where %s", (_, more, why) => expect(asked(more)).toEqual(why))

  it("tells a reader without apps from a list that could not be read just then", () => {
    expect([401, 403, 404, 500].map((status) => hasNoApps(refused(status)))).toEqual([true, true, true, false])
    expect(hasNoApps(new TypeError("offline"))).toBe(false)
  })

  it("says why one that ran was stopped, and offers to start it where that can help", () => {
    expect(whyStopped("late")).toEqual({ says: "This app could not load.", offer: "start" })
    expect(whyStopped("left")).toMatchObject({ says: "This app was stopped.", offer: "start" })
    expect(whyStopped("keyboard")).toMatchObject({ says: "This app was stopped.", offer: "start" })
    expect(whyStopped("address")).toMatchObject({ says: "This app can’t run at this address." })
    expect(whyStopped("address").offer).toBeUndefined()
  })
})
