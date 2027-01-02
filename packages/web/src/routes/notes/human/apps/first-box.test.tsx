import { render } from "@testing-library/react"
import { beforeEach, describe, expect, it } from "vitest"
import { setAppDirectory } from "@/apps/directory"
import type { AppRow } from "@/apps/types"
import { NoteWords } from "../words"

const fence = (words: string, lang = "app") => `\`\`\`${lang}\n${words}\n\`\`\``
const boxes = (markdown: string, apps?: { width: number; height: number }[]) => {
  const { container } = render(<NoteWords markdown={markdown} apps={apps} />)
  const drawn = [...container.querySelectorAll<HTMLElement>("[data-note-app-first]")]
  return { container, drawn: drawn.map(({ textContent, style }) => [textContent, style.width, style.height]) }
}

beforeEach(() => setAppDirectory([{ id: "meal-prep", name: "Meal prep", icon: { svg: false } } as AppRow]))

describe("an app in the first drawing of a note", () => {
  it("is its bar at its size, each with the size told for it", () => {
    const { container, drawn } = boxes(`Words.\n\n${fence("meal-prep")}\n\n- One\n\n  ${fence("meal-prep/freezer").replaceAll("\n", "\n  ")}\n\nEnd.`, [{ width: 0, height: 300 }, { width: 320, height: 240 }])
    expect(drawn).toEqual([["Meal prep", "calc(100% + 9px)", "300px"], ["Meal prep", "320px", "240px"]])
    expect(container.querySelector("button, iframe, pre")).toBeNull()
  })

  it("is drawn within the limits, and at its first height where no size is told", () => {
    expect(boxes(fence("meal-prep"), [{ width: 9, height: 9_000 }]).drawn).toEqual([["Meal prep", "240px", "2400px"]])
    expect(boxes(fence("meal-prep")).drawn).toEqual([["Meal prep", "calc(100% + 9px)", "360px"]])
  })

  it("is not taken from code that names no app, which has no size of its own", () => {
    const { container, drawn } = boxes(`${fence("two words here")}\n\n${fence("meal-prep", "text")}\n\n${fence("meal-prep")}`, [{ width: 320, height: 240 }])
    expect(drawn).toEqual([["Meal prep", "320px", "240px"]])
    expect(container.querySelectorAll("pre")).toHaveLength(2)
  })

  it("is not taken from somebody's own code in a language called app", () => {
    const { container, drawn } = boxes(`${fence("meal-prep", "app code")}\n\n${fence("meal-prep\n")}\n\n${fence("meal-prep")}`, [{ width: 320, height: 240 }])
    expect(drawn).toEqual([["Meal prep", "320px", "240px"]])
    expect(container.querySelectorAll("pre")).toHaveLength(2)
  })

  it("says no more than that it is an app where the reader knows no such app", () => {
    expect(boxes(fence("other")).drawn[0]![0]).toBe("Custom app")
  })
})
