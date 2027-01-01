import { beforeEach, describe, expect, it, vi } from "vitest"
import { undoChange, type NoteChange, type Undone } from "../api"
import { takeBack } from "../undo-changes"

vi.mock("../api", () => ({ undoChange: vi.fn() }))

const changes = ["first", "second", "third"].map((id) => ({ id }) as NoteChange)
const done = (more: Partial<Undone> = {}): Undone => ({ changeId: "u", left: [], exact: true, ...more })
const answers = vi.mocked(undoChange)

describe("taking back what a notice counted", () => {
  beforeEach(() => { answers.mockReset() })

  it("takes them back newest first, saying how far it is", async () => {
    answers.mockResolvedValue(done())
    const steps: string[] = []
    const outcome = await takeBack("n", changes, (step, total) => steps.push(`${step}/${total}`))
    expect(answers.mock.calls.map(([, id]) => id)).toEqual(["third", "second", "first"])
    expect(steps).toEqual(["1/3", "2/3", "3/3"])
    expect(outcome).toEqual({ taken: ["third", "second", "first"], total: 3, stopped: undefined, notes: [] })
  })

  it("stops at the first refusal, with the way back", async () => {
    answers.mockResolvedValueOnce(done()).mockResolvedValueOnce({ error: "Too big.", refused: "large", version: "v1" })
    const outcome = await takeBack("n", changes, () => {})
    expect(answers).toHaveBeenCalledTimes(2)
    expect(outcome).toMatchObject({ taken: ["third"], total: 3, stopped: { why: "Too big.", version: "v1" } })
  })

  it("stops where a request fails", async () => {
    answers.mockRejectedValue(new Error("The note is deleted."))
    expect(await takeBack("n", changes, () => {})).toMatchObject({ taken: [], stopped: { why: "The note is deleted.", version: null } })
  })

  it("says what is not as it was", async () => {
    answers.mockResolvedValueOnce(done({ left: [{ block: "a", what: "kept" }], exact: false })).mockResolvedValue(done({ left: [{ block: "a", what: "back" }] }))
    expect((await takeBack("n", changes, () => {})).notes).toEqual([
      "Part of it could not be taken back.", "Some of the text that is back may have been deleted since.",
    ])
    answers.mockReset()
    answers.mockResolvedValue(done({ exact: false }))
    expect((await takeBack("n", changes, () => {})).notes).toEqual(["Some formatting or places may not be as they were."])
  })
})
