import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const getSkill = vi.fn()
const copySkill = vi.fn(async (_source: string, name: string) => ({ status: "created", name }))
const removeSkill = vi.fn(async (_name: string) => ({ status: "removed" }))
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    getSkill: (name: string) => getSkill(name),
    copySkill: (source: string, name: string) => copySkill(source, name),
    removeSkill: (name: string) => removeSkill(name),
  },
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

import { ApiError } from "@/lib/api"
import SkillDetailPage from "../detail"
import { AskHost } from '@/components/ask-host'
import { answerAsk, stubBrowserDialogs } from '@/test/ask'

const document = (name: string) => `---\nname: ${name}\ndescription: A skill.\n---\n\n# Body\n`

function open(name: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
  client.setQueryData(["skills"], [{ name }, { name: "another" }])
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/skills/${name}`]}>
        <Routes>
          <Route path="/skills" element={<p>the list of skills</p>} />
          <Route path="/skills/:name" element={<SkillDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

beforeEach(() => {
  vi.clearAllMocks()
  getSkill.mockImplementation(async (name: string) => ({ name, content: document(name), shipped: name === "management" }))
})

describe("a skill that ships with Hundredfold", () => {
  it("is read-only, says why, and cannot be removed", async () => {
    open("management")
    expect((await screen.findByTestId("skill-shipped")).textContent).toMatch(/replaced at every start/)
    expect(screen.queryByTestId("skill-edit")).toBeNull()
    expect(screen.queryByTestId("skill-remove")).toBeNull()
  })

  it("is copied under a new name, and the copy opens ready to edit", async () => {
    open("management")
    fireEvent.click(await screen.findByTestId("skill-copy"))
    fireEvent.change(await screen.findByTestId("skill-copy-name"), { target: { value: "my-management" } })
    fireEvent.click(screen.getByTestId("skill-copy-confirm"))

    await waitFor(() => expect(copySkill).toHaveBeenCalledWith("management", "my-management"))
    expect(await screen.findByTestId("skill-edit")).toBeTruthy()
    expect(screen.queryByTestId("skill-shipped")).toBeNull()
  })

  it("keeps the dialog open with the gateway's words when a name is taken", async () => {
    copySkill.mockRejectedValueOnce(new Error('A skill named "mine" already exists'))
    open("management")
    fireEvent.click(await screen.findByTestId("skill-copy"))
    fireEvent.click(await screen.findByTestId("skill-copy-confirm"))
    expect((await screen.findByRole("alert")).textContent).toMatch(/already exists/)
  })
})

describe("a skill the operator added", () => {
  it("is removed only after a confirmation", async () => {
    const client = open("house-style")
    fireEvent.click(await screen.findByTestId("skill-remove"))
    const confirm = await screen.findByTestId("skill-remove-confirm")
    expect(removeSkill).not.toHaveBeenCalled()

    fireEvent.click(confirm)
    expect(await screen.findByText("the list of skills")).toBeTruthy()
    expect(removeSkill).toHaveBeenCalledWith("house-style")
    expect(client.getQueryData(["skills"])).toEqual([{ name: "another" }])
  })
})

describe("discarding an edit", () => {
  it("keeps the draft on Cancel and drops it on Discard", async () => {
    stubBrowserDialogs()
    render(<AskHost />)
    open("house-style")
    fireEvent.click(await screen.findByTestId("skill-edit"))
    const editor = () => screen.queryByRole<HTMLTextAreaElement>("textbox")
    fireEvent.change(editor()!, { target: { value: "a draft" } })

    fireEvent.click(screen.getByTestId("skill-cancel"))
    await answerAsk("Cancel")
    await waitFor(() => expect(screen.queryByTestId("ask-dialog")).toBeNull())
    expect(editor()?.value).toBe("a draft")

    fireEvent.click(screen.getByTestId("skill-cancel"))
    await answerAsk("Discard")
    await waitFor(() => expect(editor()).toBeNull())
    vi.unstubAllGlobals()
  })
})

describe("a skill page's headings", () => {
  const levelOne = () => screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)

  it("has one level-1 heading, with the document's own `#` a level below it", async () => {
    getSkill.mockImplementation(async (name: string) => ({ name, content: "# Body\n\n## Part\n", shipped: false }))
    open("house-style")
    expect(await screen.findByRole("heading", { level: 2, name: "Body" })).toBeTruthy()
    expect(screen.getByRole("heading", { level: 3, name: "Part" })).toBeTruthy()
    expect(levelOne()).toEqual(["house-style"])
  })

  it("has one level-1 heading when there is no such skill", async () => {
    // As the gateway answers: the message is its own wording, the status is what says it is missing.
    getSkill.mockRejectedValue(new ApiError(404, "Not found"))
    open("gone")
    expect(await screen.findByRole("heading", { level: 2, name: "Skill not found" })).toBeTruthy()
    expect(levelOne()).toEqual(["gone"])
  })
})

describe("a skill that cannot be read", () => {
  it("shows what the gateway said, not that there is no such skill", async () => {
    getSkill.mockRejectedValue(new ApiError(403, "Not found in your departments"))
    open("locked")
    expect(await screen.findByText("Not found in your departments")).toBeTruthy()
    expect(screen.queryByTestId("skill-not-found")).toBeNull()
  })
})
