import { describe, expect, it } from "vitest"
import { recentRows, resultRows, rowTarget } from "../rows"
import { searchResult } from "./fixtures"

describe("what Enter opens", () => {
  it("opens a chat through its session path, not the chat page the gateway lists it at", () => {
    const [row] = resultRows([searchResult({ kind: "session", id: "s 1/a", url: "/", title: "A chat" })])
    expect(rowTarget(row!)).toEqual({ id: "session-s 1/a", label: "A chat", href: "/?session=s%201%2Fa", type: "session" })
  })

  it("opens every other kind at the address the gateway gave it", () => {
    const rows = resultRows([
      searchResult({ kind: "todo", id: "AAA-1", url: "/todos/AAA-1" }),
      searchResult({ kind: "note", id: "n-1", url: "/notes/n-1" }),
      searchResult({ kind: "employee", id: "e-1", url: "/org" }),
    ])
    expect(rows.map(row => rowTarget(row).href)).toEqual(["/todos/AAA-1", "/notes/n-1", "/org"])
  })

  it("repairs a recent chat saved while the chat page was its address, and leaves other recents alone", () => {
    const [stale, fresh, todo] = recentRows([
      { id: "session-s-1", label: "Old", href: "/", type: "session" },
      { id: "session-s-2", label: "New", href: "/?session=s-2", type: "session" },
      { id: "todo-AAA-1", label: "Todo", href: "/todos/AAA-1", type: "todo" },
    ])
    expect(rowTarget(stale!).href).toBe("/?session=s-1")
    expect(rowTarget(fresh!).href).toBe("/?session=s-2")
    expect(rowTarget(todo!).href).toBe("/todos/AAA-1")
  })
})
