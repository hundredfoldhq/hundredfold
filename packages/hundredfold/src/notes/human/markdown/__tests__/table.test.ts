/**
 * Every row of the contract's table, and the shapes that are hard: each is saved, read back and saved again, no word
 * is lost, and the second save changes nothing.
 */
import { describe, expect, it } from "vitest"
import { blocksOf, flavourOf } from "../note.js"
import { missing, note, read, save } from "./fixtures.js"

const rows: Record<string, string> = {
  headings: "# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n\nSetext\n======\n\nOther\n-----",
  "heading with hashes": "## C# and F# ##\n\n## trailing \\#",
  bullets: "- one\n- two\n  - three\n    - four\n* five",
  numbers: "1. one\n2. two\n   1. three",
  "numbers that do not start at 1": "7. seven\n8. eight\n\ntext\n\n3) three",
  tasks: "- [ ] open\n- [x] done\n  - [ ] nested\n    - [x] deeper",
  "empty task and item": "- [ ] &#x200B;\n-\n- last",
  table: "| Room | Work |\n|:---|---:|\n| **Kitchen** | `paint` the [walls](https://a.example/w) |",
  "table with pipes and line breaks": "| a \\| b | c<br>d |\n|---|---|\n| `x \\| y` | e&#10;f |\n| | |",
  "table in one column, header only": "| alone |\n|---|",
  quote: "> one\n> two\n>\n> three",
  "quote holding a list": "> intro\n>\n> - a\n> - b\n>   - c",
  "quote holding only a list": "> - a\n> - b",
  "quote holding code": "> look:\n>\n> ```js\n> run()\n> ```",
  "quote holding a heading, a rule and a quote": "> # title\n>\n> ---\n>\n> > inner\n> > more",
  "quote holding a table": "> before\n>\n> | a |\n> |---|\n> | one |",
  "item holding a list": "- outer\n\n  - inner\n\n  and a paragraph",
  "item holding code": "- run this:\n\n  ```sh\n  make all\n  ```\n\n- next",
  "item holding only code": "- ```\n  code only\n  ```",
  "item holding a table": "- the table:\n\n  | a |\n  |---|\n  | one |\n- after",
  "item holding a quote and a heading": "- > said\n\n- # big",
  "numbered item holding a picture": "1. see\n\n   ![dia](https://p.example/d.png)",
  code: "```typescript\nconst a = 1\n\n  indented\n```\n\n```\nplain\n```",
  "code with words after the language": '```js title="main file"\nx\n```',
  "code holding fences": "````md\n```js\nx\n```\n~~~\n````\n\n~~~~\n````\n~~~~",
  "code with a backtick in its language": "~~~ a`b\nx\n~~~",
  "code that ends in an empty line, and code that is empty": "```\nx\n\n```\n\n```\n```",
  divider: "before\n\n---\n\nafter\n\n***",
  "marks": "**bold** *italic* ~~struck~~ `code` ***both*** **a `b` c** [**bold link**](https://a.example)",
  "marks inside words": "un**believ**able and *a*b and snake_case_name and 2*3*4",
  links: "[web](https://a.example/a?b=1&c=(2)) <mailto:a@b.example> [tel](tel:+440000) www.b.example/x_y_z plain@c.example",
  "link to another note": "[that note](/notes/people/abc123) and [the same](people/abc123.md)",
  "link the editor does not allow": "[bad](javascript:alert(1)) [file](file:///etc/x) [rel](./x.md) [data](data:text/html,hi)",
  "link with a title": '[words](https://a.example "A title of words")',
  "reference links": "[one][zz] and [two]\n\n[zz]: https://a.example\n[two]: https://b.example",
  "definition nothing uses": "text\n\n[spare]: https://a.example 'kept title'",
  picture: "![a cat](https://p.example/c.png)",
  "picture with a path": "![secret](/etc/passwd) and ![rel](img/x.png)",
  "picture in a sentence": "see ![here](https://p.example/c.png) now",
  "picture in a table": "| ![t](https://p.example/c.png) |\n|---|",
  "footnote mark": "claim[^1] and more\n\n[^1]: the footnote's words",
  "maths in a sentence": "costs $x_1 + y_2$ and $5 and *more* than $10",
  "maths block": "$$\n\\sum_{i} a_i * b_i\n$$",
  "tag in a sentence": "line<br>break <span style='x'>span</span> a < b > c <!-- hidden words -->",
  "html block": "<details>\n<summary>more</summary>\n\nbody text\n</details>",
  "html block in an item": "- <div>\n  inside\n  </div>",
  "front matter": "---\ntitle: Old\ntags: [a]\n---\n\nbody",
  "line breaks": "one\\\ntwo  \nthree\nfour",
  "text that looks like blocks": "\\# not a heading\n\n\\- not a list\n\n1\\. not a number\n\n\\> not a quote\n\n\\=\\=\\=\n\n\\| no |\n\n\\`\\`\\`",
  "text with entities and backslashes": "a &amp; b &lt;tag&gt; \\*stars\\* back\\\\slash &#32;spaced",
  "right to left": "# عنوان\n\nمرحبا **بالعالم** (שלום) 123\n\n- פריט",
  emoji: "👩‍👩‍👧 family 🇬🇧 flag **👍🏽** done 𝕏",
  "heading that repeats the title, later": "intro\n\n# Plan",
  "everything empty": "#\n\n>\n\n-\n\n1.\n\n```\n```",
}

const flavours = (markdown: string): string[] => [...blocksOf(note(markdown)).values()].map(flavourOf)

describe("what a note reads back", () => {
  it.each(Object.entries(rows))("%s", (name, markdown) => {
    const doc = note(markdown)
    const first = read(doc)
    expect(save(doc, first, first.markdown)).toEqual({ updates: 0, transactions: 0 })
    // What was written is no change either: read back, it says the same.
    expect(save(doc, first, markdown).updates).toBe(0)
    // What was read makes a note that reads the same from then on.
    const second = read(note(first.markdown)).markdown
    if (name !== "link with a title") expect(second).toBe(first.markdown)
    expect(read(note(second)).markdown).toBe(second)
  })

  /** Where markup goes: a label, a file name in a note's address, the number of a character. */
  const rewritten: Record<string, string> = {
    "reference links": "[one](https://a.example) and [two](https://b.example)",
    "link to another note": "[that note](/notes/people/abc123) and [the same](/notes/people/abc123)",
    "text with entities and backslashes": "a & b <tag> \\*stars\\* back\\\\slash  spaced",
  }

  it.each(Object.entries(rows))("%s: no word is lost", (name, markdown) => {
    const back = read(note(markdown)).markdown
    if (rewritten[name]) expect(back).toBe(rewritten[name])
    else expect(missing(markdown, back)).toEqual([])
  })

  it("leaves out a first heading that repeats the title only as the note is made", () => {
    const doc = note("# Plan\n\nbody")
    expect(read(doc).markdown).toBe("body")
    const first = read(doc)
    save(doc, first, "# Plan\n\nbody")
    expect(read(doc).markdown).toBe("# Plan\n\nbody")
    expect(read(note("## Plan")).markdown).toBe("## Plan")
  })

  it("reads a table's first row back as its header", () => {
    expect(read(note("| Room | Work |\n|---|---|\n| Hall | Paint |")).markdown).toBe("| Room | Work |\n| --- | --- |\n| Hall | Paint |")
  })

  it("reads an empty note as nothing, and gives it a line to type on", () => {
    const doc = note("")
    expect(read(doc).markdown).toBe("")
    expect([...blocksOf(doc).values()].map(flavourOf)).toContain("affine:paragraph")
    expect(save(doc, read(doc), "").transactions).toBe(0)
  })

  it("makes real blocks of what the editor can hold", () => {
    const made = flavours("> - a\n>\n> ```\n> b\n> ```")
    expect(made).toContain("affine:list")
    expect(made).toContain("affine:code")
    expect(flavours("- x\n\n  ```\n  y\n  ```")).toEqual(expect.arrayContaining(["affine:list", "affine:code"]))
  })

  it("keeps a quote or an item holding a table whole, as code", () => {
    for (const markdown of [rows["quote holding a table"], "- a\n\n  | b |\n  |---|"]) {
      expect(flavours(markdown)).not.toContain("affine:table")
      expect(flavours(markdown)).toContain("affine:code")
    }
  })

  it("keeps a link's scheme to what the editor allows", () => {
    const doc = note(rows["link the editor does not allow"])
    const stored = JSON.stringify(doc.getMap("blocks").toJSON())
    expect(stored).not.toContain('"link"')
    const linked = [...blocksOf(doc).values()].map((block) => String((block.get("prop:text") as { toJSON?: () => string })?.toJSON?.() ?? ""))
    expect(linked.join("")).toContain("javascript:alert(1)")
  })
})
