import { readFileSync } from "node:fs"
import path from "node:path"

import postcss from "postcss"
import { describe, expect, it } from "vitest"

const root = postcss.parse(readFileSync(path.resolve(__dirname, "..", "globals.css"), "utf8"))

const inLayer = (node: postcss.Node): boolean => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "atrule" && (parent as postcss.AtRule).name === "layer") return true
  }
  return false
}

describe("globals.css focus ring", () => {
  // An unlayered declaration beats every Tailwind utility, whatever the
  // specificity, so an unlayered ring offset would silently ignore
  // `focus-visible:outline-offset-*` on an inset list row and its ring would be
  // clipped by the list's overflow-hidden well. A browser would be needed to
  // see it, so the cascade is read from the source.
  it("keeps outline-offset on focus rules out of the unlayered cascade", () => {
    const offenders: string[] = []
    root.walkRules((rule) => {
      if (!rule.selector.includes(":focus-visible") || inLayer(rule)) return
      rule.walkDecls("outline-offset", () => {
        offenders.push(rule.selector)
      })
    })
    expect(offenders).toEqual([])
  })

  it("still gives .focus-outline a 2px default offset, in a layer", () => {
    const offsets: string[] = []
    root.walkRules((rule) => {
      if (!rule.selectors.includes(".focus-outline:focus-visible") || !inLayer(rule)) return
      rule.walkDecls("outline-offset", (decl) => {
        offsets.push(decl.value)
      })
    })
    expect(offsets).toEqual(["2px"])
  })

  it("keeps the 2px outline unlayered so it still beats outline-none", () => {
    let outline: string | undefined
    root.walkRules((rule) => {
      if (rule.selector !== ".focus-outline:focus-visible" || inLayer(rule)) return
      rule.walkDecls("outline", (decl) => {
        outline = decl.value
      })
    })
    expect(outline).toBe("2px solid var(--system-blue)")
  })

  // A click on a trigger puts focus on the menu's list, which fills a surface that scrolls: its ring was cut off there.
  it("rings a menu's items and not the list that holds them", () => {
    const menu = document.createElement("div")
    menu.innerHTML = '<div role="menu" tabindex="-1" class="menu"><div role="menuitem" tabindex="-1" class="menu-item"></div></div>'
    const ringed = (selector: string) => {
      const el = menu.querySelector(selector)!
      let hit = false
      root.walkRules((rule) => {
        const draws = rule.nodes.some((node) => node.type === "decl" && node.prop.startsWith("outline") && node.value !== "none")
        if (draws && rule.selectors.some((one) => one.includes(":focus-visible")) && el.matches(rule.selector.replaceAll(":focus-visible", ""))) hit = true
      })
      return hit
    }
    expect(ringed(".menu-item")).toBe(true)
    expect(ringed(".menu")).toBe(false)
  })
})
