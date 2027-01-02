import { describe, expect, it } from "vitest"
import { composeNote, type ComposeResult, type Composed, type PictureAt } from "../helper-compose.js"
import { DIFFERENCES, type Difference } from "../markdown/differences.js"
import { missing } from "../markdown/__tests__/fixtures.js"
import { random } from "../markdown/__tests__/random.js"

/**
 * T052 (specs/025-notes-canvas, FR-013): the rich note an agents' note would make. Every word of the file is in it,
 * whatever its Markdown is, and what will look different is said from a fixed list.
 */

const SOURCE = `${"A".repeat(43)}=`
const compose = (markdown: string, pictures: PictureAt[] = [], title = "Harvest"): ComposeResult =>
  composeNote("copyofnote000001", { title, markdown, pictures }, () => {})

function composed(markdown: string, pictures: PictureAt[] = [], title = "Harvest"): Composed {
  const made = compose(markdown, pictures, title)
  expect(made).not.toHaveProperty("refused")
  return made as Composed
}

const said = (...what: Difference[]): string[] => what.map((one) => DIFFERENCES[one])

/** Each kind of Markdown in the contract's two tables, in words no two of which are alike, and what is said of it. */
const KINDS: Array<[name: string, markdown: string, differences: Difference[]]> = [
  ["headings", "# Apple\n\n## Banana\n\n###### Cherry\n", []],
  ["formatting", "Damson *elder* **fig** ~~grape~~ `hazel` [kiwi](https://example.test/lime)\n", []],
  ["lists", "- lemon\n  1. mango\n  2. nectarine\n- [x] olive\n- [ ] papaya\n\n  quince under an item\n", []],
  ["a numbered task", "1. [x] redcurrant\n", []],
  ["a table", "| walnut | yam |\n| --- | --- |\n| zucchini | **apricot** \\| bilberry |\n", []],
  ["a ragged table", "| medlar |\n| --- |\n| mulberry | pawpaw |\n", []],
  ["quotes", "> raspberry\n>\n> sloe\n>\n> - tamarind in a quote\n", []],
  ["code", "```ts\nconst ugli = 'vanilla'\n```\n\n    indented jackfruit\n", []],
  ["a divider", "above\n\n---\n\nbelow\n", []],
  ["a link to another note", "[cantaloupe](people/k3f9a0c2d4e6b8a1.md)\n", []],
  ["a line break", "guava  \nlychee\nlonger\n", []],
  ["bare addresses", "see https://example.test/persimmon and ask rambutan@example.test\n", []],
  ["an app", "```app\nmeal-prep/freezer\n```\n", []],
  ["an app line that is not plain", "```app\nhttps://example.test/salak\n```\n", []],
  ["a block of HTML", "<div class=\"soursop\">cranberry</div>\n", ["html"]],
  ["a tag in a sentence", "date<br>mirabelle\n", ["tag"]],
  ["a footnote", "A claim[^longan]\n\n[^longan]: gooseberry says so\n", ["footnote"]],
  ["maths", "$$\nboysenberry = 1\n$$\n\nand $cloudberry$ inline\n", ["maths"]],
  ["front matter", "---\nowner: huckleberry\n---\n\nbody\n", ["frontMatter"]],
  ["a table in a quote", "> | elderflower |\n> | --- |\n> | feijoa |\n", ["tableInside"]],
  ["a table in a list item", "- yuzu\n\n  | imbe |\n  | --- |\n  | kumquat |\n", ["tableInside"]],
  ["a definition nothing uses", "[starfruit]: https://example.test/tangelo\n", ["definition"]],
  ["a definition with a title", "[ziziphus]\n\n[ziziphus]: https://example.test/plum \"acerola\"\n", ["definition", "link"]],
  ["a link to another file", "[breadfruit](../other/cherimoya.md)\n", ["link"]],
  ["a link with a title", "[durian](https://example.test/x \"quandong\")\n", ["link"]],
  ["a link with no words", "[](https://example.test/langsat)\n", ["link"]],
  ["a picture from the internet", "![nance](https://example.test/far.png)\n", ["pictureInternet"]],
  ["a picture that is a path", "![santol](./pictures/loquat.png)\n", ["picturePath"]],
  ["a picture within a sentence", "jujube ![ackee](https://example.test/far.png) marang\n", ["pictureWithin"]],
  ["a picture with a title", "![genip](https://example.test/far.png \"mamey\")\n", ["pictureWithin"]],
  ["a canvas", "page words\n\n```canvas\ncard a1: sapote\\nlucuma\ncard b2: - tayberry\narrow page -> a1: abiu\narrow a1 -> b2: ilama\n```\n", ["canvas"]],
  ["a canvas that cannot be read", "page\n\n```canvas\ncard a1: bergamot\nnot a line of it calamansi\n```\n", ["canvasAsCode"]],
  ["two canvases", "```canvas\ncard a1: feijoa\n```\n\nbetween\n\n```canvas\ncard b1: pitaya\n```\n", ["canvasAsCode"]],
  ["a long note", Array.from({ length: 300 }, (_, at) =>
    `## Week ${at}\n\nPick the early apples${at} before the frost${at}.\n\n- crate ${at}\n- ladder ${at}\n`).join("\n"), []],
]

/**
 * The words a copy must have. A list's number, a task's box, the address of another note's file and a canvas card's name
 * are how the Markdown is written and not what it says: the note has each in its own way.
 */
const wanted = (markdown: string): string => markdown
  .replace(/^([ >]*)\d+[.)] /gm, "$1")
  .replace(/\[[ x]\] /g, "")
  .replace(/\(people\/[a-z0-9]+\.md\)/g, "()")
  .replace(/^(card|arrow) .*$/gm, (line) => line.replace(/\b(a1|b1|b2)\b/g, ""))

describe("the note an agents' note would make", () => {
  it.each(KINDS)("has every word of %s, and says what differs", (_name, markdown, differences) => {
    const made = composed(markdown)
    expect(missing(wanted(markdown), made.markdown)).toEqual([])
    expect(made.differences).toEqual(said(...differences))
    expect(made.files).toEqual([])
  })

  it("has every word of all of them together", () => {
    const whole = KINDS.filter(([name]) => !name.includes("canvas") && name !== "front matter").map(([, markdown]) => markdown).join("\n\n")
    expect(missing(wanted(whole), composed(whole).markdown)).toEqual([])
  })

  it("leaves out a first heading that repeats the title, and keeps one that does not", () => {
    expect(composed("# Harvest\n\nBody\n").markdown).toBe("Body")
    expect(composed("# Another\n\nBody\n").markdown).toContain("# Another")
  })

  it("makes a note of an empty file", () => {
    expect(composed("").markdown).toBe("")
  })

  it("takes a picture it is given a file for, on its own line, and says why another stays text", () => {
    const made = composed("![plum](/api/files/one)\n\n![sloe](/api/files/two)\n\n![haw](/api/files/three)\n", [
      ["/api/files/one", { source: SOURCE }],
      ["/api/files/two", { why: "picturePrivate" }],
      ["/api/files/three", { why: "pictureNotTaken" }],
    ])
    expect(made.files).toEqual([SOURCE])
    // The document holds the file; what is drawn shows it from where it is until there is a note.
    expect(made.markdown).toContain("![plum](/api/files/one)")
    expect(made.pictures).toEqual(["/api/files/one"])
    expect(missing("sloe /api/files/two haw /api/files/three", made.markdown)).toEqual([])
    expect(made.differences).toEqual(said("pictureNotTaken", "picturePrivate"))
    expect(made.differences).toContain("A picture that not everyone may open is kept as text.")
  })

  it("says nothing of the note's own words in what differs", () => {
    const made = composed("<div>secretword</div>\n\n![secretword](./secretword.png)\n")
    expect(made.differences.join(" ")).not.toContain("secretword")
  })

  it("refuses what would stand further under than a note goes", () => {
    const deep = Array.from({ length: 120 }, (_, at) => `${"  ".repeat(at)}- level ${at}`).join("\n")
    expect(compose(deep)).toEqual({ refused: "deep" })
  })

  it("has every word of random Markdown", () => {
    const pieces = KINDS.filter(([name]) => !/canvas|long|front|definition|footnote/.test(name)).map(([, markdown]) => markdown)
    const wrap = [(text: string) => text, (text: string) => text.replace(/^/gm, "> "), (text: string) => `- item\n\n${text.replace(/^/gm, "  ")}`,
      (text: string) => `1. item\n${text.replace(/^/gm, "   ")}`, (text: string) => `${text.trimEnd()} trailing words\n`]
    for (let seed = 1; seed <= 300; seed++) {
      const { below } = random(seed)
      const markdown = Array.from({ length: 1 + below(5) }, () => wrap[below(wrap.length)]!(pieces[below(pieces.length)]!)).join(below(3) ? "\n\n" : "\n")
      const made = compose(markdown)
      if ("refused" in made) continue
      // What differs only in how a list or a code fence is written is not a word.
      expect(missing(wanted(markdown), made.markdown), `seed ${seed}: ${JSON.stringify(markdown)}`).toEqual([])
    }
  })
})
