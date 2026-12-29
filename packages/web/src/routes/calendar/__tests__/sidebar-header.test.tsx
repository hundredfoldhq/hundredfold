import { readFileSync } from "node:fs"
import path from "node:path"
import { render } from "@testing-library/react"
import postcss from "postcss"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { SideTop } from "../sidebar-frame"

const renderTop = () => render(<MemoryRouter><SideTop /></MemoryRouter>).container.querySelector("header")!

describe("the calendar sidebar's header", () => {
  it("groups View all and Add together under the title, so they wrap as one row", () => {
    const row = renderTop()
    const actions = row.querySelector(".cal-side__actions")
    expect(actions).not.toBeNull()
    expect(actions!.querySelectorAll("a, button")).toHaveLength(2)
    expect(row.children[0].tagName).toBe("H2")
    expect(row.children[1]).toBe(actions)
  })

  // jsdom cannot lay out a real wrap, so hold the CSS that makes it wrap: the header wraps, the title keeps its full
  // width instead of shrinking, and the actions are one group that cannot shrink.
  it("wraps the actions with CSS only, leaving the title its full width", () => {
    const css = postcss.parse(readFileSync(path.resolve(__dirname, "..", "calendar.css"), "utf8"))
    const declarations = (selector: string) => {
      const found: Record<string, string> = {}
      css.walkRules((rule) => {
        if (!rule.selectors.map((part) => part.trim()).includes(selector)) return
        rule.walkDecls((decl) => { found[decl.prop] = decl.value })
      })
      return found
    }
    expect(declarations(".cal-side__top")["flex-wrap"]).toBe("wrap")
    expect(declarations(".cal-side__top h2")["min-width"]).toBe("max-content")
    expect(declarations(".cal-side__actions")["flex"]).toBe("none")
  })
})
