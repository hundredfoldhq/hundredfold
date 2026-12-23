import { describe, expect, it } from "vitest"
import { VERBS, commandFilter, isCommandQuery, verbForCommand } from "../verbs"

/* The layering rule, as a grammar. The command list is entered by a leading ">"
 * and by nothing else, so a plain query is never read as a command — which is
 * what makes "find wins" structural rather than a tiebreak. Nothing in the
 * grammar ever names a verb: a verb is chosen by picking its command. */

describe("isCommandQuery", () => {
  it("leaves a plain query alone, even when it opens with a verb word", () => {
    expect(isCommandQuery("run the migration")).toBe(false)
    expect(isCommandQuery("assign")).toBe(false)
    expect(isCommandQuery("new")).toBe(false)
    expect(isCommandQuery("")).toBe(false)
    // A ">" that is not the first character is a character, not a mode.
    expect(isCommandQuery("a > b")).toBe(false)
  })

  it("enters the command list on a leading '>'", () => {
    expect(isCommandQuery(">")).toBe(true)
    expect(isCommandQuery(">new chat")).toBe(true)
  })
})

describe("commandFilter", () => {
  it("is the text after the '>', as typed", () => {
    expect(commandFilter(">")).toBe("")
    expect(commandFilter(">new chat")).toBe("new chat")
    expect(commandFilter("> padded ")).toBe(" padded ")
    expect(commandFilter("plain")).toBe("plain")
  })
})

describe("the verbs", () => {
  it("name the object kind each acts on, and only `run` confirms", () => {
    expect(VERBS.map(verb => verb.object)).toEqual(["todo", "todo", "cron", undefined])
    expect(VERBS.filter(verb => verb.confirms).map(verb => verb.name)).toEqual(["run"])
  })

  it("are found by the command that opens them, and nothing else is", () => {
    expect(VERBS.map(verb => verb.commandId)).toEqual(["todo-assign", "todo-move", "cron-run", "todo-new"])
    expect(verbForCommand("todo-new")?.name).toBe("new")
    expect(verbForCommand("new-chat")).toBeUndefined()
  })
})
