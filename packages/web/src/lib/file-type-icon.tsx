import {
  FileArchive, FileAudio, FileBlank, FileCode, FileDoc, FileImage, FileMd, FilePdf, FileText, FileVideo, FileXls,
  type IconComponent, type IconProps,
} from "@/components/ui/icon"
import { EXT_TO_LANG, getExt } from "@/lib/file-language"
import { gatewayFileKind } from "@/lib/gateway-file-kind"

/**
 * The one store of file-type glyphs: the single mapping from a file's type (its MIME type, its name's extension, or
 * both) to an icon. Every surface that draws a file (a tab in the strip, a chat attachment, a Todo comment's
 * attachment, the viewer's file card, the inspector's list) takes its glyph from here, so the same file looks the
 * same everywhere. Add a type by giving it a kind, a row in `FILE_TYPE_ICONS`, and (for a type the viewer does not
 * already classify) an extension or MIME rule below; nothing else should name a file glyph.
 */
export type FileTypeKind = "markdown" | "text" | "code" | "image" | "video" | "audio" | "pdf" | "document" | "spreadsheet" | "archive" | "file"

export const FILE_TYPE_ICONS: Readonly<Record<FileTypeKind, IconComponent>> = {
  markdown: FileMd,
  text: FileText,
  code: FileCode,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  pdf: FilePdf,
  document: FileDoc,
  spreadsheet: FileXls,
  archive: FileArchive,
  file: FileBlank,
}

const DOCUMENT_EXTS = new Set(["doc", "docx", "odt", "rtf", "pages"])
const SPREADSHEET_EXTS = new Set(["xls", "xlsx", "ods", "numbers"])
const ARCHIVE_EXTS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "rar", "7z"])

const ARCHIVE_TYPE = /^application\/(?:zip|x-zip-compressed|gzip|x-gzip|x-tar|x-bzip2?|x-xz|x-7z-compressed|vnd\.rar|x-rar-compressed)$/
const DOCUMENT_TYPE = /^application\/(?:msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.[a-z.]+|vnd\.oasis\.opendocument\.text|rtf)$/
const SPREADSHEET_TYPE = /^application\/(?:vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml\.[a-z.]+|vnd\.oasis\.opendocument\.spreadsheet)$/

/** The kind a MIME type names outright, for the types the viewer's own classifier has no kind for. */
function kindFromType(mime: string | null | undefined): FileTypeKind | null {
  const type = (mime ?? "").split(";")[0].trim().toLowerCase()
  if (type === "application/pdf") return "pdf"
  if (DOCUMENT_TYPE.test(type)) return "document"
  if (SPREADSHEET_TYPE.test(type)) return "spreadsheet"
  if (ARCHIVE_TYPE.test(type)) return "archive"
  return null
}

function kindFromExtension(ext: string): FileTypeKind | null {
  if (ext === "pdf") return "pdf"
  if (DOCUMENT_EXTS.has(ext)) return "document"
  if (SPREADSHEET_EXTS.has(ext)) return "spreadsheet"
  if (ARCHIVE_EXTS.has(ext)) return "archive"
  return null
}

/**
 * The kind of file `mime` and `name` describe; either may be absent. The type wins over the name (as in the viewer:
 * a `.txt` served as `image/png` is a picture), and the name decides when the type says nothing. Text the viewer
 * highlights as source is `code`; other text is `text`; anything unrecognised is `file`.
 */
export function fileTypeKind(mime?: string | null, name?: string | null): FileTypeKind {
  const byType = kindFromType(mime)
  if (byType) return byType
  const fileName = name ?? ""
  const viewer = gatewayFileKind(mime, fileName)
  if (viewer === "html") return "code"
  if (viewer === "text") {
    const ext = getExt(fileName)
    return Object.hasOwn(EXT_TO_LANG, ext) ? "code" : "text"
  }
  if (viewer !== "file") return viewer
  // A bare name ("doc", "pdf") is no extension: only what follows a dot counts for these types.
  return (fileName.includes(".") ? kindFromExtension(getExt(fileName)) : null) ?? "file"
}

/** The glyph for a file of this type: what a tab, an attachment and a comment all draw it with. */
export function fileTypeIcon(mime?: string | null, name?: string | null): IconComponent {
  return FILE_TYPE_ICONS[fileTypeKind(mime, name)]
}

/** The glyph for a file, drawn: `fileTypeIcon` as an element, for a surface that has the file's type and name. */
export function FileTypeIcon({ mime, name, ...props }: IconProps & { mime?: string | null; name?: string | null }) {
  const Icon = fileTypeIcon(mime, name)
  return <Icon {...props} />
}
