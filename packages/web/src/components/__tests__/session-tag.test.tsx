import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRef, useState } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Employee } from "@/lib/api"
import type { SessionTreeWire } from "@/lib/session-tree-api"
import { MarkdownView } from "@/components/markdown-view"
import { useCommentPicker } from "@/components/comment-picker"
import { CommentBody } from "@/routes/todos/task-page/comment-body"

/* The `~` session tag in a Todo comment: the chip it renders, strikethrough left alone, and the picker that writes it. */

const WORKER = "1f6a1e8b-0000-4000-8000-000000000001"
const OLD_RUN = "2a3b4c5d-0000-4000-8000-000000000002"
const OTHER = "9c8d7e6f-0000-4000-8000-000000000003"

const sessionsByIdPrefix = vi.fn()
const searchSessions = vi.fn()
const getTree = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, sessionsByIdPrefix: (prefix: string, limit?: number) => sessionsByIdPrefix(prefix, limit), searchSessions: (q: string) => searchSessions(q), getOrg: () => Promise.resolve({ employees: [] }) } }
})
vi.mock("@/lib/session-tree-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-tree-api")>()
  return { ...actual, getWorkItemSessionTree: (id: string) => getTree(id) }
})

const employee = (name: string, displayName: string) => ({ name, displayName }) as Employee
const roster = [employee("dev-a", "Dev A"), employee("dev-b", "Dev B")]

const node = (id: string, emp: string, status: string, title: string) => ({
  id, employee: emp, status, title, role: "execute", workItemId: "ISS-1", isRootLink: true, archived: false,
  backgroundActivity: null, delegatedActivity: null, truncated: null, children: [],
})
const tree = {
  roots: [node(WORKER, "dev-a", "running", "Fix the build")],
  detached: [{ node: node(OLD_RUN, "dev-b", "idle", "Earlier attempt"), detachment: { createdAt: "x", createdBy: "operator", stopped: false, role: "execute" } }],
  dispatch: { allowed: true }, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 2, live: 1 },
} as unknown as SessionTreeWire

function wrap(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  getTree.mockResolvedValue(tree)
  sessionsByIdPrefix.mockImplementation((query: string, limit = 2) =>
    Promise.resolve(
      [
        { id: WORKER, employee: "dev-a", status: "running", title: "Fix the build" },
        { id: OLD_RUN, employee: "dev-b", status: "idle", title: "Earlier attempt" },
        { id: OTHER, employee: "dev-a", status: "idle", title: "Unrelated work" },
      ].filter((s) => s.id.startsWith(query)).slice(0, limit),
    ),
  )
})

describe("a ~ tag in a rendered comment", () => {
  const view = (content: string) =>
    render(wrap(<MarkdownView content={content} isDark={false} density="compact" mentions sessionTags />))

  it("becomes a chip with the session's employee and status", async () => {
    view("ask ~1f6a1e8b about it")
    const chip = await screen.findByTestId("session-tag")
    expect(chip.getAttribute("data-session-id")).toBe(WORKER)
    expect(chip.textContent).toContain("dev-a")
    expect(chip.getAttribute("title")).toContain("Fix the build")
  })

  it("names a running session's dot for assistive tech, not by colour alone", async () => {
    view("ask ~1f6a1e8b about it")
    const chip = await screen.findByTestId("session-tag")
    expect(within(chip).getByRole("img", { name: /working/i })).toBeTruthy()
  })

  it("shows an idle session's status as a word", async () => {
    view("~2a3b4c5d")
    expect((await screen.findByTestId("session-tag-status")).textContent).toBe("idle")
  })

  it("never strikes out the words between two tags on one line", async () => {
    const { container } = view("~1f6a1e8b and ~2a3b4c5d")
    await waitFor(() => expect(screen.getAllByTestId("session-tag")).toHaveLength(2))
    expect(container.querySelector("del")).toBeNull()
    expect(container.textContent).toContain("and")
  })

  it("never reads a tag and a later tilde as a single-tilde strikethrough", async () => {
    const { container } = view("~1f6a1e8b is done~ (about ~3 minutes)")
    await screen.findByTestId("session-tag")
    expect(container.querySelector("del")).toBeNull()
    expect(container.textContent).toContain("is done~ (about ~3 minutes)")
  })

  it("chips a tag in emphasis only where the gateway reads it as a tag", async () => {
    // The gateway's rule is on the raw body: `_` continues a word, so these are not tags and must not look like ones.
    const { container } = view("_~1f6a1e8b_ x and _see ~1f6a1e8b_ end")
    await waitFor(() => expect(container.querySelectorAll("em").length).toBe(2))
    expect(screen.queryByTestId("session-tag")).toBeNull()
    expect(sessionsByIdPrefix).not.toHaveBeenCalled()
  })

  it("chips a tag inside bold, a list and a quote, where the gateway reads it", async () => {
    view("**~1f6a1e8b**\n\n- item ~2a3b4c5d\n\n> quoted ~9c8d7e6f")
    await waitFor(() => expect(screen.getAllByTestId("session-tag")).toHaveLength(3))
  })

  it.each([
    ["a quote's continuation line", "> line one\n> ~1f6a1e8b"],
    ["a list item's continuation line", "- item one\n  ~1f6a1e8b"],
    ["an escaped tilde", "\\~1f6a1e8b escaped"],
    ["an escaped character before it", "a \\* ~1f6a1e8b"],
    ["an entity before it", "a &amp; ~1f6a1e8b"],
    ["CRLF line ends", "line one\r\n\r\n~1f6a1e8b"],
  ])("chips a tag the gateway reads after %s", async (_name, content) => {
    view(content)
    expect(await screen.findByTestId("session-tag")).toBeTruthy()
  })

  it("keeps in step with the gateway on every one of these bodies", async () => {
    const { parseSessionTags } = await import("@hundredfold/gateway-events")
    for (const content of ["_~1f6a1e8b_ x", "_see ~1f6a1e8b_ end", "> a\n> ~1f6a1e8b", "a ~1f6a1e8b &amp; ~2a3b4c5d", "x~1f6a1e8b ~2a3b4c5d",
      "1. item\n   ~1f6a1e8b", "- a\n  - b\n    ~1f6a1e8b and ~2a3b4c5d", "> > deep\n> > ~1f6a1e8b", "# head ~1f6a1e8b", "| a | b |\n| - | - |\n| ~1f6a1e8b | x |",
      "**~1f6a1e8b** and *~2a3b4c5d*", "~~gone ~1f6a1e8b~~", "[link](http://x.test) ~1f6a1e8b", "a &lt; ~1f6a1e8b `~2a3b4c5d`", "line\\\n~1f6a1e8b", "~1f6a1e8b\n~2a3b4c5d",
      "\\`a ~1f6a1e8b\\` b", "`` ` `` ~1f6a1e8b", "a\\\\~1f6a1e8b", "- [ ] ~1f6a1e8b"]) {
      const { unmount } = view(content)
      const expected = parseSessionTags(content).length
      // Settle first: a chip appears only once its lookup answers, so an expected 0 would otherwise pass at once.
      await new Promise((resolve) => setTimeout(resolve, 150))
      await waitFor(() => expect(screen.queryAllByTestId("session-tag"), content).toHaveLength(expected))
      unmount()
    }
  })

  it("never chips more than the gateway reads where markdown and the gateway part ways", async () => {
    // Code the gateway reads as prose (or the reverse), link and image text, raw HTML and character references:
    // the page may show a delivered tag as text, never a chip for one that is not delivered.
    const { parseSessionTags } = await import("@hundredfold/gateway-events")
    for (const content of ["\\`a ~1f6a1e8b\\` b", "`a\n~1f6a1e8b` x", "    ~1f6a1e8b", "[~1f6a1e8b](http://x.test)", "![~1f6a1e8b](x.png)",
      "&#126;1f6a1e8b and ~2a3b4c5d", "~&#49;f6a1e8b ~2a3b4c5d", "<!-- ~1f6a1e8b -->", "``x`~1f6a1e8b``"]) {
      const { unmount } = view(content)
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(screen.queryAllByTestId("session-tag").length, content).toBeLessThanOrEqual(parseSessionTags(content).length)
      unmount()
    }
  })

  it("still renders ~~strike~~ as strikethrough, beside a tag", async () => {
    const { container } = view("~~gone~~ then ~1f6a1e8b")
    await screen.findByTestId("session-tag")
    expect(container.querySelector("del")?.textContent).toBe("gone")
  })

  it("leaves a prefix that names no session as the text it was written as", async () => {
    const { container } = view("about ~deadbeef tokens")
    await waitFor(() => expect(sessionsByIdPrefix).toHaveBeenCalledWith("deadbeef", undefined))
    expect(screen.queryByTestId("session-tag")).toBeNull()
    expect(container.textContent).toContain("about ~deadbeef tokens")
  })

  it("leaves a prefix that names two sessions as text, as the gateway refuses it", async () => {
    sessionsByIdPrefix.mockResolvedValue([{ id: WORKER, employee: "dev-a", status: "idle" }, { id: "1f6a1e8b-ffff-4000-8000-000000000009", employee: "dev-b", status: "idle" }])
    const { container } = view("ask ~1f6a1e8b now")
    await waitFor(() => expect(sessionsByIdPrefix).toHaveBeenCalledWith("1f6a1e8b", undefined))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId("session-tag")).toBeNull()
    expect(container.textContent).toContain("ask ~1f6a1e8b now")
  })

  it("leaves a tag inside code alone", () => {
    const { container } = view("run `echo ~1f6a1e8b`")
    expect(screen.queryByTestId("session-tag")).toBeNull()
    expect(container.querySelector("code")?.textContent).toBe("echo ~1f6a1e8b")
    expect(sessionsByIdPrefix).not.toHaveBeenCalled()
  })

  it("does not apply the tag rules where sessionTags is off (a single ~x~ stays strikethrough)", () => {
    const { container } = render(wrap(<MarkdownView content="~old~ text ~1f6a1e8b" isDark={false} mentions />))
    expect(container.querySelector("del")?.textContent).toBe("old")
    expect(screen.queryByTestId("session-tag")).toBeNull()
  })
})

describe("a Todo comment's body", () => {
  const body = (text: string) =>
    render(wrap(<CommentBody body={text} byName={new Map()} isDark={false} expanded onToggle={() => {}} />))

  it("renders a ~ tag as a chip and leaves ~~strike~~ and tags on one line alone", async () => {
    const { container } = body("~~gone~~ ask ~1f6a1e8b and ~2a3b4c5d is done~")
    await waitFor(() => expect(screen.getAllByTestId("session-tag")).toHaveLength(2))
    expect(container.querySelector("del")?.textContent).toBe("gone")
    expect(container.querySelectorAll("del")).toHaveLength(1)
  })

  it("renders it beside a person tag, which takes the other markdown path", async () => {
    body("@operator ~1f6a1e8b is done~")
    expect(await screen.findByTestId("session-tag")).toBeTruthy()
    expect(document.querySelector("del")).toBeNull()
  })
})

function Composer({ sessionTags = true }: { sessionTags?: boolean }) {
  const [value, setValue] = useState("")
  const ref = useRef<HTMLTextAreaElement>(null)
  const picker = useCommentPicker({ value, setValue, employees: roster, todoId: "ISS-1", sessionTags, textareaRef: ref })
  return (
    <div className="relative">
      {picker.list}
      <textarea ref={ref} aria-label="comment" value={value} onChange={picker.onChange} onSelect={picker.onSelect} onKeyDown={picker.onKeyDown} />
    </div>
  )
}

describe("the ~ picker", () => {
  it("lists the Todo's sessions, detached ones included, as soon as ~ is typed", async () => {
    render(wrap(<Composer />))
    await userEvent.type(screen.getByLabelText("comment"), "ask ~")
    expect(await screen.findByTestId("session-tag-option-1f6a1e8b")).toBeTruthy()
    const detached = screen.getByTestId("session-tag-option-2a3b4c5d")
    expect(detached.textContent).toContain("detached")
    expect(detached.textContent).toContain("Dev B")
    expect(detached.textContent).toContain("Earlier attempt")
  })

  it("filters by employee, title or id, and a chosen session writes its eight-character tag", async () => {
    render(wrap(<Composer />))
    const box = screen.getByLabelText("comment") as HTMLTextAreaElement
    await userEvent.type(box, "ask ~earlier")
    await waitFor(() => expect(screen.getByTestId("session-tag-option-2a3b4c5d")).toBeTruthy())
    expect(screen.queryByTestId("session-tag-option-1f6a1e8b")).toBeNull()
    await userEvent.keyboard("{Enter}")
    expect(box.value).toBe("ask ~2a3b4c5d ")
    expect(screen.queryByTestId("session-tag-picker")).toBeNull()
  })

  it("finds a session outside the Todo by searching for its id", async () => {
    render(wrap(<Composer />))
    await userEvent.type(screen.getByLabelText("comment"), "~9c8d")
    expect(await screen.findByTestId("session-tag-option-9c8d7e6f")).toBeTruthy()
    expect(screen.getByTestId("session-tag-option-9c8d7e6f").textContent).toContain("Unrelated work")
  })

  it("looks other sessions up by id prefix alone, once typing settles, and never through the message search", async () => {
    render(wrap(<Composer />))
    await userEvent.type(screen.getByLabelText("comment"), "~earlier")
    await screen.findByTestId("session-tag-option-2a3b4c5d")
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(sessionsByIdPrefix).not.toHaveBeenCalled()
    await userEvent.clear(screen.getByLabelText("comment"))
    await userEvent.type(screen.getByLabelText("comment"), "~9c8d7e")
    await screen.findByTestId("session-tag-option-9c8d7e6f")
    // One request for what was typed once it settled, not one per keystroke.
    expect(sessionsByIdPrefix.mock.calls).toEqual([["9c8d7e", 8]])
    expect(searchSessions).not.toHaveBeenCalled()
  })

  it("offers nothing to a commenter who may not tag a session", async () => {
    render(wrap(<Composer sessionTags={false} />))
    await userEvent.type(screen.getByLabelText("comment"), "~")
    expect(screen.queryByTestId("session-tag-picker")).toBeNull()
  })

  it("leaves @ to the employee picker", async () => {
    render(wrap(<Composer />))
    await userEvent.type(screen.getByLabelText("comment"), "@dev")
    expect(await screen.findByTestId("mention-picker")).toBeTruthy()
    expect(screen.queryByTestId("session-tag-picker")).toBeNull()
  })

  it("closes on Escape without clearing the text", async () => {
    render(wrap(<Composer />))
    const box = screen.getByLabelText("comment") as HTMLTextAreaElement
    await userEvent.type(box, "~")
    await screen.findByTestId("session-tag-picker")
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByTestId("session-tag-picker")).toBeNull())
    expect(box.value).toBe("~")
  })
})
