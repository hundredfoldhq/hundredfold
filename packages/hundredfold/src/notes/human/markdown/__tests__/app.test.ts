/**
 * A custom app in a note as an agent reads and changes it (specs/025-notes-canvas: FR-052, T045, plan.md P12): the `app`
 * block on the page, and the `app` line of the canvas block.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { addsTooMuch } from "../../agent-limits.js"
import { ChangeRecorder, undoChange } from "../../changes.js"
import { WORKS, type DrawnNote } from "../../helper-works.js"
import { searchText } from "../../live-words.js"
import { ensureSurface } from "../build.js"
import { REWRITTEN_TOO_MUCH } from "../align.js"
import { appendToNote, CanvasLineError, saveNote, writeNote } from "../index.js"
import { childIds } from "../note.js"
import { elementsOf } from "../surface.js"
import { heightFor } from "../place-card.js"
import { edit, idOf, note, options, read, save, type Stored, stored } from "./fixtures.js"
import { random } from "./random.js"

const APP = "affine:embed-app"

const apps = (doc: Y.Doc): Stored[] => [...stored(doc).values()].filter((block) => block.get("sys:flavour") === APP)
const theApp = (doc: Y.Doc, app: string): Stored => apps(doc).find((block) => block.get("prop:app") === app)!
const fence = (line: string): string => `\`\`\`app\n${line}\n\`\`\``
const canvas = (...lines: string[]): string => ["```canvas", ...lines, "```"].join("\n")
const body = (doc: Y.Doc): string => read(doc).markdown
const drawn = (doc: Y.Doc): DrawnNote => WORKS.reads.markdown(doc, "n1") as DrawnNote
const whole = (doc: Y.Doc): unknown => doc.getMap("blocks").toJSON()
const resize = (block: Stored, width: number, height: number): void => {
  block.set("prop:width", width)
  block.set("prop:height", height)
}

/** A block put straight on the canvas, as the editor puts an app there. */
function onCanvas(doc: Y.Doc, id: string, props: Record<string, unknown>): Stored {
  const surface = ensureSurface(doc)
  const block: Stored = new Y.Map<unknown>([["sys:id", id], ["sys:flavour", APP], ["sys:children", new Y.Array<string>()],
    ["prop:width", 0], ["prop:height", 360], ["prop:index", "a0"], ["prop:xywh", "[1000,0,480,360]"], ...Object.entries(props)])
  doc.transact(() => {
    stored(doc).set(id, block)
    childIds(surface).push([id])
  })
  return block
}

const sameSaveChangesNothing = (doc: Y.Doc): void => {
  let updates = 0
  const count = (): void => void updates++
  doc.on("update", count)
  save(doc, read(doc), body(doc))
  doc.off("update", count)
  expect(updates).toBe(0)
}

const refused = (work: () => unknown): CanvasLineError => {
  try {
    work()
  } catch (error) {
    if (error instanceof CanvasLineError) return error
    throw error
  }
  throw new Error("the save was taken")
}

describe("an app on the page", () => {
  it("is read back as it was written, and saved unchanged changes nothing", () => {
    for (const line of ["meal-prep", "meal-prep/freezer", "meal-prep panel", "meal-prep/steps/a1_b2.c~d panel"]) {
      const markdown = `Before\n\n${fence(line)}\n\nAfter`
      const doc = note(markdown)
      expect(apps(doc)).toHaveLength(1)
      expect(body(doc)).toBe(markdown)
      sameSaveChangesNothing(doc)
    }
  })

  it("is made as wide as the note and 360 high, holding no size on the canvas", () => {
    const [app] = apps(note(fence("meal-prep/freezer panel")))
    expect(app.toJSON()).toMatchObject({
      "prop:app": "meal-prep", "prop:path": "/freezer", "prop:part": "panel",
      "prop:width": 0, "prop:height": 360, "prop:xywh": "[0,0,0,0]",
    })
  })

  it("stays code, as written, where the line names no app in the plain way", () => {
    const lines = ["Meal prep", "meal-prep/../other", "meal-prep//x", "https://example.test/x", "meal-prep/x?y=1",
      "meal-prep/%2e%2e", "a", "meal-prep\nmore", "meal-prep\n", "", "meal-prep/<b>"]
    for (const line of lines) {
      const doc = note(fence(line))
      expect(apps(doc), line).toHaveLength(0)
      expect(body(doc), line).toBe(line ? fence(line) : "```app\n```")
      sameSaveChangesNothing(doc)
    }
  })

  it("stands in a list item and in a quote", () => {
    const item = `- Item\n\n  ${fence("meal-prep").replaceAll("\n", "\n  ")}`
    const quote = `> Said\n>\n> ${fence("meal-prep").replaceAll("\n", "\n> ")}`
    for (const markdown of [item, quote]) {
      const doc = note(markdown)
      expect(apps(doc), markdown).toHaveLength(1)
      expect(body(doc)).toBe(markdown)
      sameSaveChangesNothing(doc)
    }
  })

  it("writes somebody's code that would read as an app as `app code`, and reads that as their code", () => {
    const doc = note("```app code\nmeal-prep\n```")
    expect(apps(doc)).toHaveLength(0)
    const code = [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:code")!
    expect(code.get("prop:language")).toBe("app")
    for (const language of ["app", " app "]) {
      code.set("prop:language", language)
      expect(body(doc)).toBe("```app code\nmeal-prep\n```")
    }
    sameSaveChangesNothing(doc)
    // Reworded, it is the same block in the same language.
    edit(doc, (text) => text.replace("meal-prep", "meal-prep/freezer"))
    expect(code.get("prop:language")).toBe(" app ")
    expect(apps(doc)).toHaveLength(0)
    // Code in that language that names no app is written in it.
    expect(body(note("```app\nnot an app line\n```"))).toBe("```app\nnot an app line\n```")
  })

  it("is the same block, in its size, when an agent moves it, opens it elsewhere, or both at once", () => {
    const doc = note(`One\n\n${fence("meal-prep")}\n\nTwo\n\nThree`)
    const [app] = apps(doc)
    resize(app, 420, 240)
    const moves = [
      `One\n\nTwo\n\nThree\n\n${fence("meal-prep")}`,
      `One\n\nTwo\n\nThree\n\n${fence("meal-prep/freezer panel")}`,
      `${fence("meal-prep/shopping/this-week")}\n\nOne\n\nTwo\n\nThree`,
      `One\n\n> Two\n>\n> ${fence("meal-prep").replaceAll("\n", "\n> ")}\n\nThree`,
    ]
    for (const markdown of moves) {
      edit(doc, () => markdown)
      expect(body(doc)).toBe(markdown)
      expect(apps(doc)).toEqual([app])
      expect([app.get("prop:width"), app.get("prop:height")]).toEqual([420, 240])
    }
  })

  it("tells two of one app apart by the page they open at, then by where they stand", () => {
    const doc = note(`${fence("meal-prep")}\n\nOne\n\n${fence("meal-prep/freezer")}`)
    const freezer = apps(doc).find((block) => block.get("prop:path") === "/freezer")!
    edit(doc, () => `${fence("meal-prep/freezer")}\n\nOne`)
    expect(apps(doc)).toEqual([freezer])

    const twice = note(`${fence("meal-prep")}\n\nOne\n\n${fence("meal-prep")}\n\nTwo`)
    const [first, second] = apps(twice)
    resize(first, 300, 200)
    resize(second, 500, 400)
    edit(twice, () => `One\n\n${fence("meal-prep")}\n\nTwo`)
    expect(apps(twice)).toEqual([second])
  })

  it("is a new block once the line names another app, and goes when it is taken out", () => {
    const doc = note(`One\n\n${fence("meal-prep")}\n\nTwo`)
    const [was] = apps(doc)
    resize(was, 420, 240)
    edit(doc, (text) => text.replace("meal-prep", "timer-two"))
    const [now] = apps(doc)
    expect(now).not.toBe(was)
    expect([now.get("prop:app"), now.get("prop:width"), now.get("prop:height")]).toEqual(["timer-two", 0, 360])
    expect(body(doc)).toBe(`One\n\n${fence("timer-two")}\n\nTwo`)
    edit(doc, () => "One\n\nTwo")
    expect(apps(doc)).toHaveLength(0)
    edit(doc, () => `One\n\n${fence("meal-prep")}\n\nTwo`)
    expect(apps(doc)).toHaveLength(1)
  })

  it.each([
    ["meal-prep", "meal/prep"], ["meal-prep", "prep-meal"], ["meal-prep/a/b/c", "meal-plan/a/b/c"], ["notes-app", "notes-app-v2"],
    ["my-team-meal-prep-2026", "my-team-meal-prep-2027"],
  ])("is another app when %s is changed to %s, however alike the two read", (was, is) => {
    const doc = note(`One\n\n${fence(was)}\n\nTwo`)
    const [old] = apps(doc)
    resize(old, 420, 240)
    edit(doc, () => `One\n\n${fence(is)}\n\nTwo`)
    expect(body(doc)).toBe(`One\n\n${fence(is)}\n\nTwo`)
    expect(apps(doc)).toHaveLength(1)
    expect(apps(doc)[0]).not.toBe(old)
    expect(apps(doc)[0].get("prop:width")).toBe(0)
  })

  it.each([
    ["app", fence], ["picture", (name: string) => `![A](https://example.test/${name}.png)`],
  ])("is never matched to another %s by a guess, in a long note that is largely written again", (_what, written) => {
    const filler = (count: number, word: string) =>
      Array.from({ length: count }, (_, i) => `${word}${i} ${word}one${i} ${word}two${i} ${word}three${i}`)
    const doc = note(["Top", written("old-one"), ...filler(900, "old")].join("\n\n"))
    const before = body(doc)
    // Too much at once to be told apart: the whole save is refused.
    expect(() => edit(doc, () => ["Top", written("new-one"), ...filler(300, "brief")].join("\n\n"))).toThrow(REWRITTEN_TOO_MUCH)
    expect(body(doc)).toBe(before)
    const smaller = before.replace("old-one", "new-one")
    edit(doc, () => smaller)
    expect(body(doc)).toBe(smaller)
  }, 60_000)

  it("has no size on the canvas when it is moved on the page after somebody dragged it there", () => {
    const doc = note(`${fence("meal-prep")}\n\nOne\n\nTwo`)
    const [app] = apps(doc)
    const was = read(doc)
    const surface = ensureSurface(doc)
    const page = [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note")!
    childIds(page).delete(childIds(page).toArray().indexOf(idOf(app)), 1)
    childIds(surface).push([idOf(app)])
    app.set("prop:xywh", "[900,0,480,360]")
    save(doc, was, `One\n\nTwo\n\n${fence("meal-prep")}`)
    expect(apps(doc)).toEqual([app])
    expect(childIds(page).toArray()).toContain(idOf(app))
    expect(app.get("prop:xywh")).toBe("[0,0,0,0]")
  })

  it("is read with no path at its first page, and with no part as its page", () => {
    const doc = note(`One\n\n${fence("meal-prep/freezer panel")}`)
    const [app] = apps(doc)
    app.delete("prop:path")
    app.delete("prop:part")
    expect(body(doc)).toBe(`One\n\n${fence("meal-prep")}`)
    expect(drawn(doc).apps).toEqual([{ width: 0, height: 360 }])
    sameSaveChangesNothing(doc)
  })

  it.each([
    ["app", "Meal Prep"], ["app", null], ["app", "a".repeat(40)], ["path", "/../x"], ["path", "freezer"], ["path", null],
    ["part", "window"],
  ])("is in neither the text nor the sizes with a %s of %j, and is still there after a save", (key, value) => {
    const doc = note(`One\n\n${fence("meal-prep")}\n\n- Two\n\n  ${fence("timer-two").replaceAll("\n", "\n  ")}`)
    const bad = theApp(doc, "timer-two")
    bad.set(`prop:${key}`, value)
    expect(body(doc)).toBe(`One\n\n${fence("meal-prep")}\n\n- Two`)
    expect(drawn(doc).apps).toHaveLength(1)
    sameSaveChangesNothing(doc)
    // The line it stood under is taken out too.
    edit(doc, () => `${fence("meal-prep")}\n\nOne changed`)
    expect(apps(doc)).toContain(bad)
    expect(bad.get(`prop:${key}`)).toBe(value)
    expect(body(doc)).toBe(`${fence("meal-prep")}\n\nOne changed`)
  })

  it("has its sizes given in the order of the blocks in the text, without those on the canvas", () => {
    const markdown = [fence("app-one"), "Words", `- Item\n\n  ${fence("app-two").replaceAll("\n", "\n  ")}`, "```js\nx\n```",
      fence("app-three"), canvas("card a: On a card\\n\\n```app\\napp-four\\n```")].join("\n\n")
    const doc = note(markdown)
    resize(theApp(doc, "app-one"), 100, 160)
    resize(theApp(doc, "app-two"), 200, 260)
    resize(theApp(doc, "app-three"), 0, 560)
    resize(theApp(doc, "app-four"), 999, 999)
    onCanvas(doc, "straight", { "prop:app": "app-five" })
    expect(drawn(doc).markdown).toBe(body(doc))
    expect(drawn(doc).apps).toEqual([{ width: 100, height: 160 }, { width: 200, height: 260 }, { width: 0, height: 560 }])
    // A size that is none is the size of a new one.
    theApp(doc, "app-one").set("prop:width", "wide")
    theApp(doc, "app-one").set("prop:height", Number.NaN)
    expect(drawn(doc).apps[0]).toEqual({ width: 0, height: 360 })
  })
})

describe("the height a new card is given", () => {
  it.each(["```app", "``` app", "> ```app", "- ```app", "1. ```app", "> - ```app "])("makes room for an app opened by %j", (open) => {
    expect(heightFor(`${open}\nmeal-prep\n\`\`\``)).toBeGreaterThan(360)
  })

  it("makes none for code that is no app", () => {
    for (const open of ["```app code", "```js", "a ```app"]) expect(heightFor(`${open}\nx\n\`\`\``), open).toBeLessThan(360)
  })
})

describe("an app straight on the canvas", () => {
  const withApp = (line = "meal-prep/freezer"): { doc: Y.Doc; app: Stored } => {
    const doc = note("Words")
    const place = { "prop:app": line.split("/")[0], "prop:path": line.includes("/") ? `/${line.split("/")[1]}` : "/" }
    return { doc, app: onCanvas(doc, "app1", place) }
  }

  it("is a line of the canvas block, and counts as a canvas", () => {
    const { doc, app } = withApp()
    expect(body(doc)).toBe(`Words\n\n${canvas("app app1: meal-prep/freezer")}`)
    expect(searchText(doc).canvas).toBe(true)
    sameSaveChangesNothing(doc)
    app.set("prop:part", "panel")
    expect(body(doc)).toContain("app app1: meal-prep/freezer panel")
  })

  it("is placed as a card is, and arrows can name it", () => {
    const doc = note("Words")
    edit(doc, (text) => `${text}\n\n${canvas("card a: Beside it", "app b: meal-prep panel", "arrow a -> b: runs", "arrow page -> b")}`)
    const [app] = apps(doc)
    expect(app.toJSON()).toMatchObject({ "prop:app": "meal-prep", "prop:part": "panel", "prop:width": 0, "prop:height": 360 })
    const [x, y, w, h] = JSON.parse(app.get("prop:xywh") as string) as number[]
    expect([w, h]).toEqual([480, 360])
    expect(x).toBeGreaterThan(0)
    expect(y).toBeGreaterThanOrEqual(0)
    const arrows = [...elementsOf(doc)!.values()].filter((element) => element.get("type") === "connector")
    expect(arrows.map((arrow) => (arrow.get("target") as { id: string }).id)).toEqual([idOf(app), idOf(app)])
    // Its lasting name is its block's.
    expect(body(doc)).toContain(`app ${idOf(app)}: meal-prep panel`)
    expect(body(doc)).toContain(`-> ${idOf(app)}: runs`)
    sameSaveChangesNothing(doc)
  })

  it("comes in the order a reader sees it, among the cards", () => {
    const doc = note(`Words\n\n${canvas("card a: Card")}`)
    const card = [...stored(doc).values()].find((block) => block.get("prop:displayMode") === "edgeless")!
    card.set("prop:xywh", "[500,0,400,100]")
    const app = onCanvas(doc, "app1", { "prop:app": "meal-prep", "prop:xywh": "[0,0,480,360]" })
    const lines = (): string[] => body(doc).split("\n").filter((line) => /^(card|app) /.test(line))
    expect(lines().map((line) => line.split(" ")[0])).toEqual(["app", "card"])
    app.set("prop:xywh", "[0,900,480,360]")
    expect(lines().map((line) => line.split(" ")[0])).toEqual(["card", "app"])
  })

  it("keeps its name, place, size and arrows when its line names another app or page", () => {
    const { doc, app } = withApp()
    edit(doc, (text) => text.replace("app app1: meal-prep/freezer", "app app1: meal-prep/freezer\narrow page -> app1: here"))
    resize(app, 420, 240)
    app.set("prop:xywh", "[40,50,600,400]")
    const held = (): unknown[] => ["prop:width", "prop:height", "prop:xywh"].map((key) => app.get(key))
    const before = held()
    for (const line of ["meal-prep/shopping", "timer-two panel", "timer-two"]) {
      edit(doc, (text) => text.replace(/app app1: .*/, `app app1: ${line}`))
      expect(apps(doc)).toEqual([app])
      expect(held()).toEqual(before)
      expect(body(doc)).toContain(`app app1: ${line}\narrow page -> app1: here`)
    }
  })

  it("changes only what of it the writer changed, where somebody else changed the rest", () => {
    const { doc, app } = withApp()
    const was = read(doc)
    app.set("prop:part", "panel")
    save(doc, was, was.markdown.replace("meal-prep/freezer", "meal-prep/shopping"))
    expect([app.get("prop:path"), app.get("prop:part")]).toEqual(["/shopping", "panel"])
    // Another app is opened as its line says.
    const again = read(doc)
    app.set("prop:path", "/elsewhere")
    save(doc, again, again.markdown.replace("meal-prep/shopping panel", "timer-two/shopping panel"))
    expect([app.get("prop:app"), app.get("prop:path"), app.get("prop:part")]).toEqual(["timer-two", "/shopping", "panel"])
  })

  it("opens nowhere that neither writer wrote, where two change it at once", () => {
    const { doc, app } = withApp("meal-prep")
    const was = read(doc)
    edit(doc, (text) => text.replace("app app1: meal-prep", "app app1: timer-two"))
    save(doc, was, was.markdown.replace("app app1: meal-prep", "app app1: meal-prep/freezer"))
    expect([app.get("prop:app"), app.get("prop:path"), app.get("prop:part")]).toEqual(["meal-prep", "/freezer", "page"])
  })

  it("takes the room it needs in a card, so that the next card stands clear of it", () => {
    const doc = note(`One\n\n${canvas("card a: ```app\\nmeal-prep\\n```", "card b: Notes")}`)
    const [first, second] = [...stored(doc).values()]
      .filter((block) => block.get("prop:displayMode") === "edgeless")
      .map((block) => JSON.parse(block.get("prop:xywh") as string) as number[])
    expect(first[3]).toBeGreaterThanOrEqual(360)
    expect(second[1] >= first[1] + first[3] || second[0] >= first[0] + first[2]).toBe(true)
  })

  it("is not added under the name of a text", () => {
    const doc = note("Words")
    ensureSurface(doc)
    elementsOf(doc)!.set("shape1", new Y.Map<unknown>([["id", "shape1"], ["type", "shape"], ["xywh", "[0,0,100,80]"],
      ["text", new Y.Text("Shape")]]) as never)
    const before = whole(doc)
    for (const line of ["app shape1: meal-prep", "card shape1: Words"]) {
      expect(refused(() => appendToNote(doc, canvas(line), options)).message, line).toContain(`there is already a text "shape1"`)
    }
    expect(whole(doc)).toEqual(before)
  })

  it("goes with its arrows when its line is removed", () => {
    const { doc } = withApp()
    edit(doc, (text) => text.replace("app app1: meal-prep/freezer", "app app1: meal-prep/freezer\narrow page -> app1"))
    edit(doc, () => `Words\n\n${canvas()}`)
    expect(apps(doc)).toHaveLength(0)
    expect([...elementsOf(doc)!.values()].filter((element) => element.get("type") === "connector")).toHaveLength(0)
    expect(body(doc)).toBe("Words")
  })

  it("is changed or kept where somebody has dragged it onto the page since", () => {
    const { doc, app } = withApp()
    const was = read(doc)
    const drag = (): void => {
      const surface = ensureSurface(doc)
      childIds(surface).delete(childIds(surface).toArray().indexOf("app1"), 1)
      const page = [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note")!
      childIds(page).push(["app1"])
      app.set("prop:xywh", "[0,0,0,0]")
    }
    drag()
    save(doc, was, was.markdown.replace("meal-prep/freezer", "meal-prep/shopping"))
    expect(apps(doc)).toEqual([app])
    expect(app.get("prop:path")).toBe("/shopping")
    // Removed from the canvas it is no longer on: it stays on the page.
    save(doc, was, "Words\n\n```canvas\n```")
    expect(apps(doc)).toEqual([app])
  })

  it("comes back, and says so, where it was removed and the writer opens it elsewhere", () => {
    const { doc, app } = withApp()
    const was = read(doc)
    const surface = ensureSurface(doc)
    childIds(surface).delete(0, 1)
    stored(doc).delete(idOf(app))
    const saved = saveNote(doc, was, was.markdown.replace("meal-prep/freezer", "meal-prep/shopping"), options)
    const [back] = apps(doc)
    expect(back.get("prop:path")).toBe("/shopping")
    expect(saved.broughtBack).toEqual([{ was: "app1", now: idOf(back) }])
  })

  it("is not listed, and stays, where what it names is not plain", () => {
    const { doc, app } = withApp()
    app.set("prop:path", "/a?b")
    expect(body(doc)).toBe("Words")
    expect(searchText(doc).canvas).toBe(true)
    edit(doc, () => `Words changed\n\n${canvas("card a: New")}`)
    expect(apps(doc)).toEqual([app])
  })

  it("is added by appended lines, and never changed by them", () => {
    const { doc, app } = withApp()
    appendToNote(doc, canvas("app b: timer-two", "arrow app1 -> b"), options)
    expect(apps(doc)).toHaveLength(2)
    expect(body(doc)).toContain("arrow app1 -> ")
    const before = whole(doc)
    const cases = [
      [canvas("app app1: timer-two"), `there is already an app "app1"`],
      [canvas("card app1: Words"), `there is already an app "app1"`],
      [canvas("app fresh: meal-prep", "app app1: meal-prep/freezer"), `there is already an app "app1"`],
    ]
    for (const [markdown, reason] of cases) expect(refused(() => appendToNote(doc, markdown, options)).message).toContain(reason)
    expect(whole(doc)).toEqual(before)
    expect(apps(doc)).toContain(app)
  })

  it("refuses a save by the number of a line that names no app, or that makes one of a card", () => {
    const { doc } = withApp()
    edit(doc, (text) => text.replace("app app1: meal-prep/freezer", "app app1: meal-prep/freezer\ncard a: Card"))
    const before = whole(doc)
    const text = body(doc)
    const card = /card (\S+): Card/.exec(text)![1]
    const line = (changed: string): number => changed.split("\n").findIndex((one) => /Meal prep|twice|meal-prep\\n/.test(one)) + 1
    for (const words of ["Meal prep", "https://example.test/Meal prep", "meal-prep\\nmore", "meal-prep panel twice", ""]) {
      const changed = text.replace("meal-prep/freezer", words)
      const error = refused(() => saveNote(doc, read(doc), changed, options))
      expect(error.message, words).toContain("not an app")
      if (words) expect(error.line).toBe(line(changed))
    }
    const swapped = [
      [text.replace("app app1:", `app ${card}:`).replace(/card \S+: Card/, ""), "is a card"],
      [text.replace(/card \S+: Card/, "card app1: Card").replace("app app1: meal-prep/freezer\n", ""), "is an app"],
      [text.replace(/card \S+: Card/, "card app1: Card"), `the name "app1" is used twice`],
      [text.replace(/```$/, "app page: meal-prep\n```"), "is the page itself"],
    ]
    for (const [changed, reason] of swapped) expect(refused(() => saveNote(doc, read(doc), changed, options)).message).toContain(reason)
    expect(whole(doc)).toEqual(before)
  })

  it("makes a second canvas block with an app line one too many", () => {
    const { doc } = withApp()
    const second = `${body(doc)}\n\n${canvas("app z: timer-two")}`
    expect(() => saveNote(doc, read(doc), second, options)).toThrow("one canvas block")
    expect(() => writeNote(new Y.Doc(), { title: "T", markdown: second }, options)).toThrow("one canvas block")
  })

  it("has its line counted among those of the canvas that one save may add", () => {
    const lines = Array.from({ length: 201 }, (_, i) => `app a${i}: meal-prep`)
    expect(addsTooMuch(canvas(...lines))).toBe(true)
    expect(addsTooMuch(canvas(...lines.slice(2)))).toBe(false)
  })
})

describe("undoing what was done to an app", () => {
  const changes: Record<string, (doc: Y.Doc) => void> = {
    "its removal": (doc) => void edit(doc, (text) => text.replace(`${fence("meal-prep/freezer")}\n\n`, "")),
    "its move": (doc) => void edit(doc, () => `One\n\nTwo\n\n${fence("meal-prep/freezer")}\n\n${canvas("app app1: timer-two")}`),
    "a new size": (doc) => doc.transact(() => resize(theApp(doc, "meal-prep"), 300, 200)),
    "its removal from the canvas": (doc) => void edit(doc, (text) => text.replace("app app1: timer-two\n", "")),
    "another app in its line": (doc) => void edit(doc, (text) => text.replace("app app1: timer-two", "app app1: app-three panel")),
    "a move on the canvas": (doc) => doc.transact(() => void theApp(doc, "timer-two").set("prop:xywh", "[5,5,480,360]")),
  }

  it.each(Object.keys(changes))("puts it back exactly after %s", (name) => {
    const doc = note(`One\n\n${fence("meal-prep/freezer")}\n\nTwo`)
    resize(theApp(doc, "meal-prep"), 420, 240)
    onCanvas(doc, "app1", { "prop:app": "timer-two" })
    edit(doc, (text) => text.replace("app app1: timer-two", "app app1: timer-two\narrow page -> app1"))
    const surface = (): unknown => [...elementsOf(doc)!].map(([id, element]) => [id, element.toJSON()])
    const was = [whole(doc), surface()]
    const recorder = new ChangeRecorder()
    const listen = (transaction: Y.Transaction): void => recorder.add(transaction)
    doc.on("afterTransaction", listen)
    changes[name](doc)
    doc.off("afterTransaction", listen)
    expect([whole(doc), surface()]).not.toEqual(was)
    expect(undoChange(doc, recorder.close(), [], {}).exact).toBe(true)
    expect([whole(doc), surface()]).toEqual(was)
  })
})

describe("random rounds with apps among the blocks", () => {
  type Dice = ReturnType<typeof random>
  interface Chunk {
    /** A paragraph's words, or an app's line. */
    words: string
    /** The app's block, where it was there already. */
    block?: Stored
    app?: string
    quoted?: boolean
  }

  const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 150)
  const SEED = Number(process.env.NOTES_MARKDOWN_SEED ?? 20_270_101)

  const written = ({ words, app, quoted }: Chunk): string => {
    if (!app) return words
    if (!quoted) return fence(words)
    return `> By ${app}\n>\n> ${fence(words).replaceAll("\n", "\n> ")}`
  }
  const pageOf = (chunks: Chunk[]): string => chunks.map(written).join("\n\n")
  const pages = (dice: Dice): string => ["", "/freezer", "/shopping/next", " panel"][dice.below(4)]

  function start(dice: Dice): { doc: Y.Doc; chunks: Chunk[] } {
    const chunks: Chunk[] = Array.from({ length: 4 + dice.below(5) }, (_, i) =>
      dice.below(2) ? { words: `Paragraph number ${i}` } : { words: `app-${i}${pages(dice)}`, app: `app-${i}`, quoted: dice.below(4) === 0 })
    const doc = note(pageOf(chunks))
    for (const chunk of chunks) if (chunk.app) chunk.block = theApp(doc, chunk.app)
    return { doc, chunks }
  }

  /** What an agent does to the text: moves, removes, adds, reopens and turns one app into another. */
  function agent(dice: Dice, chunks: Chunk[], round: number): void {
    for (let n = 0; n < 1 + dice.below(4); n++) {
      const at = dice.below(chunks.length)
      const chunk = chunks[at]
      const what = dice.below(6)
      if (what === 0 && chunks.length > 2) chunks.splice(dice.below(chunks.length), 0, ...chunks.splice(at, 1))
      else if (what === 1 && chunk?.app && chunks.length > 2) chunks.splice(at, 1)
      else if (what === 2) chunks.splice(at, 0, { words: `new-${round}-${n}${pages(dice)}`, app: `new-${round}-${n}` })
      else if (what === 3 && chunk?.app) chunk.words = `${chunk.app}${pages(dice)}`
      // Into one whose name reads nearly as its own, which is another app all the same.
      else if (what === 4 && chunk?.app) chunks[at] = { words: `${chunk.app}-v2`, app: `${chunk.app}-v2`, quoted: chunk.quoted }
      else if (chunk && !chunk.app) chunks[at] = { words: `${chunk.words} and more` }
    }
  }

  it(`keeps each app its block and its size (seed ${SEED})`, () => {
    for (let round = 0; round < ROUNDS; round++) {
      const dice = random(SEED + round)
      const { doc, chunks } = start(dice)
      const was = read(doc)
      // Somebody resizes apps while the agent writes.
      const sizes = new Map<Stored, [number, number]>()
      for (const block of apps(doc)) {
        const size: [number, number] = [240 + dice.below(500), 160 + dice.below(500)]
        resize(block, ...size)
        sizes.set(block, size)
      }
      agent(dice, chunks, round)
      const sent = pageOf(chunks)
      save(doc, was, sent)
      const context = `seed ${SEED + round}\n${was.markdown}\n----\n${sent}`
      expect(body(doc), context).toBe(sent)
      const wanted = chunks.filter((chunk) => chunk.app)
      expect(apps(doc), context).toHaveLength(wanted.length)
      for (const { app, block } of wanted) {
        const now = theApp(doc, app!)
        if (block) expect(now, context).toBe(block)
        const size = block ? sizes.get(block) : [0, 360]
        expect([now.get("prop:width"), now.get("prop:height")], context).toEqual(size)
      }
    }
  })
})
