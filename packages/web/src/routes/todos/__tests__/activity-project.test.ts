import { describe, expect, it } from "vitest"
import type { WorkItemEventWire } from "@/lib/api"
import { fieldWords, whisperOf } from "../task-page/whisper"

const changed = (detail: Record<string, unknown>) => ({ id: "e", workItemId: "A-1", kind: "project_changed", actor: "operator", createdAt: "2026-01-01T00:00:00.000Z", detail }) as unknown as WorkItemEventWire
const web = { id: "prj_web", ref: "platform:website", name: "Website" }
const bill = { id: "prj_bill", ref: "platform:billing", name: "Billing" }

describe("a change of project in the activity feed", () => {
  it.each([
    [{ from: web, project: bill }, "moved it from Website to Billing"],
    // Either side may be null: no project, or one the reader may not be told.
    [{ from: null, project: bill }, "put it in Billing"],
    [{ from: web, project: null }, "took it out of Website"],
    [{ from: web, project: null, reason: "department_moved" }, "took it out of Website when it moved department"],
    [{ from: web, project: bill, reason: "department_moved" }, "moved it from Website to Billing when it moved department"],
    [{ from: null, project: bill, reason: "reparented" }, "put it in Billing when it moved under another Todo"],
    [{ from: web, project: null, reason: "series_project_unavailable" }, "took it out of Website because the repeating Todo's project was not available"],
    [{ from: null, project: null }, "changed its project"],
  ])("reads %j", (detail, text) => {
    expect(whisperOf(changed(detail)).text).toBe(text)
  })

  it("is summed up as the project in a folded group", () => {
    expect(fieldWords(changed({ project: bill }))).toEqual(["project"])
  })
})
