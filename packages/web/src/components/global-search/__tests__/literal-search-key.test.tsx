import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"

const mocks = vi.hoisted(() => ({ searchGlobal: vi.fn() }))

vi.mock("@/lib/search-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/search-api")>()
  return { ...actual, searchGlobal: mocks.searchGlobal }
})
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Hundredfold" } }) }))

import { isLiteralSearchKey, literalSearchKeyLabel } from "../literal-search-key"
import { PreviewPane } from "../preview-pane"
import { ReadBackLine } from "../read-back-line"
import { renderOverlay, searchField } from "./harness"
import { searchResponse, searchResult } from "./fixtures"

const PLATFORMS = [
  { name: "a Mac", navigatorPlatform: "MacIntel", label: "⌘⏎", key: { metaKey: true }, other: { ctrlKey: true } },
  { name: "Windows", navigatorPlatform: "Win32", label: "Ctrl+Enter", key: { ctrlKey: true }, other: { metaKey: true } },
  { name: "Linux", navigatorPlatform: "Linux x86_64", label: "Ctrl+Enter", key: { ctrlKey: true }, other: { metaKey: true } },
] as const

const lastCall = () => mocks.searchGlobal.mock.calls[mocks.searchGlobal.mock.calls.length - 1][0]

describe("the key that searches literally", () => {
  afterEach(() => vi.restoreAllMocks())

  it("is Command and Return on a Mac and Ctrl and Enter elsewhere", () => {
    expect(literalSearchKeyLabel("mac")).toBe("⌘⏎")
    expect(literalSearchKeyLabel("windows")).toBe("Ctrl+Enter")
    expect(literalSearchKeyLabel("linux")).toBe("Ctrl+Enter")
    expect(literalSearchKeyLabel("other")).toBe("Ctrl+Enter")
  })

  it("matches the modifier it shows, and not the other one", () => {
    const press = (init: Partial<KeyboardEvent>) => ({ key: "Enter", metaKey: false, ctrlKey: false, altKey: false, ...init })
    expect(isLiteralSearchKey(press({ metaKey: true }), "mac")).toBe(true)
    expect(isLiteralSearchKey(press({ ctrlKey: true }), "mac")).toBe(false)
    expect(isLiteralSearchKey(press({ ctrlKey: true }), "windows")).toBe(true)
    expect(isLiteralSearchKey(press({ metaKey: true }), "windows")).toBe(false)
    expect(isLiteralSearchKey(press({}), "linux")).toBe(false)
    expect(isLiteralSearchKey(press({ key: "a", ctrlKey: true }), "linux")).toBe(false)
  })

  describe.each(PLATFORMS)("on $name", ({ navigatorPlatform, label, key, other }) => {
    beforeEach(() => {
      localStorage.clear()
      mocks.searchGlobal.mockReset()
      mocks.searchGlobal.mockResolvedValue(searchResponse({ results: [searchResult({ kind: "todo", id: "AAA-1" })] }))
      vi.spyOn(window.navigator, "platform", "get").mockReturnValue(navigatorPlatform)
    })

    it("labels the palette footer, the read-back toggle and the rejection's button with it", () => {
      renderOverlay()
      expect(screen.getByTestId("search-footer").textContent).toContain(`${label} search literally`)

      const readBack = render(<ReadBackLine parsed={{ facets: [], freeText: "opens", literal: false }} onRemoveFacet={vi.fn()} onToggleLiteral={vi.fn()} />)
      expect(readBack.getByTestId("search-literal-toggle").textContent).toBe(`Search literally${label}`)

      const rejection = render(
        <PreviewPane row={undefined} error={new ApiError(400, "nope")} hint="" literal={false} onSearchLiterally={vi.fn()} workbench={undefined} />,
      )
      expect(rejection.getByTestId("search-error-literal").textContent).toBe(`Search literally ${label}`)
    })

    async function typeAndSettle() {
      renderOverlay()
      fireEvent.change(searchField(), { target: { value: "opens search" } })
      await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalled())
      mocks.searchGlobal.mockClear()
    }

    it("re-runs the query literally on that key", async () => {
      await typeAndSettle()
      fireEvent.keyDown(searchField(), { key: "Enter", ...key })
      await waitFor(() => expect(lastCall()).toMatchObject({ literal: true }))
    })

    it("does not on the other modifier, which a row's plain Enter takes as it did", async () => {
      await typeAndSettle()
      fireEvent.keyDown(searchField(), { key: "Enter", ...other })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(mocks.searchGlobal).not.toHaveBeenCalled()
    })
  })
})
