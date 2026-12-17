import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { FILE_TYPE_ICONS, FileTypeIcon, fileTypeIcon, fileTypeKind, type FileTypeKind } from "../file-type-icon"

describe("fileTypeKind", () => {
  const cases: Array<[string, string | undefined, string | undefined, FileTypeKind]> = [
    ["a Markdown file by name", undefined, "README.md", "markdown"],
    ["a Markdown file by type", "text/markdown", "notes", "markdown"],
    ["plain text", "text/plain", "notes.txt", "text"],
    ["a CSV file", undefined, "table.csv", "text"],
    ["source by extension", undefined, "main.ts", "code"],
    ["JSON", "application/json", "data.json", "code"],
    ["a Dockerfile", undefined, "Dockerfile", "code"],
    ["an image by name", undefined, "shot.PNG", "image"],
    ["an image by type", "image/webp", "download", "image"],
    ["a picture whose name says text: the type wins", "image/png", "pic.txt", "image"],
    ["a video", "video/mp4", "clip.mp4", "video"],
    ["audio", undefined, "voice.m4a", "audio"],
    ["a PDF by type", "application/pdf", "report", "pdf"],
    ["a PDF by name under a generic type", "application/octet-stream", "report.pdf", "pdf"],
    ["a Word document by type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "brief", "document"],
    ["a Word document by name", undefined, "brief.docx", "document"],
    ["a spreadsheet", undefined, "budget.xlsx", "spreadsheet"],
    ["an archive by type", "application/zip", "bundle", "archive"],
    ["an archive by name", undefined, "logs.tar", "archive"],
    ["an unknown extension", undefined, "blob.xyz", "file"],
    ["an unknown type", "application/x-unknown", "blob", "file"],
    ["no type and no name", undefined, undefined, "file"],
    ["a bare name that spells an extension", undefined, "pdf", "file"],
    ["a name that is an object key", undefined, "constructor", "file"],
  ]
  it.each(cases)("%s", (_label, mime, name, kind) => {
    expect(fileTypeKind(mime, name)).toBe(kind)
  })
})

describe("fileTypeIcon", () => {
  it("gives every kind its own glyph", () => {
    const glyphs = Object.values(FILE_TYPE_ICONS)
    expect(new Set(glyphs).size).toBe(glyphs.length)
  })

  it("returns the store's glyph for the file's kind", () => {
    expect(fileTypeIcon(undefined, "README.md")).toBe(FILE_TYPE_ICONS.markdown)
    expect(fileTypeIcon("application/pdf", "a")).toBe(FILE_TYPE_ICONS.pdf)
    expect(fileTypeIcon(undefined, "blob.xyz")).toBe(FILE_TYPE_ICONS.file)
  })

  it("draws the glyph, passing size and aria props through", () => {
    const { container } = render(<FileTypeIcon name="notes.md" size={12} aria-hidden />)
    const svg = container.querySelector("svg")
    expect(svg?.getAttribute("data-icon")).toBe("FileMd")
    expect(svg?.getAttribute("width")).toBe("12")
  })
})
