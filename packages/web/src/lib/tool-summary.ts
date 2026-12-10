import type { Message } from '@/lib/conversations'

/**
 * What a tool call's card shows. The gateway stores the call's input, output and
 * failure on the tool row's `meta.tool` (redacted and bounded there); an older
 * row has none, and draws as the plain name it always did.
 */
export interface ToolDetailView {
  input?: Record<string, unknown>
  output?: string
  isError?: boolean
  /** Part of the input was cut by the gateway. */
  inputTruncated?: boolean
  /** The output's length before the gateway cut it. */
  outputChars?: number
  /** The input's length before the gateway's store cut it (a full input past the store's cap). */
  inputChars?: number
  /** The gateway kept the whole input and output, to fetch on demand. */
  full?: boolean
  /** Pictures the call returned (a screenshot, an image file it read), stored by the gateway as files. */
  images?: ToolImageView[]
}

/** A picture a tool call returned, as the card links it. */
export interface ToolImageView {
  /** The gateway path of the stored file. */
  url: string
  name: string
  mimeType?: string
}

/** Only pictures the gateway stored: a path under its file route, never an address the payload names. */
function imagesFromWire(value: unknown): ToolImageView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const images = value.flatMap((item): ToolImageView[] => {
    if (!isRecord(item) || typeof item.url !== 'string' || !/^\/api\/files\/[^/?#]+$/.test(item.url)) return []
    return [{
      url: item.url,
      name: typeof item.name === 'string' && item.name ? item.name : 'Image',
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
    }]
  })
  return images.length > 0 ? images : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) && Object.keys(value).length > 0 ? value : undefined
}

/** Only the keys the payload carries: a key it lacks is absent, never present as `undefined`. */
function cleanDetail(raw: Record<string, unknown>): ToolDetailView {
  const detail: ToolDetailView = {
    input: nonEmptyRecord(raw.input),
    output: typeof raw.output === 'string' && raw.output ? raw.output : undefined,
    isError: raw.isError === true ? true : undefined,
    inputTruncated: raw.inputTruncated === true ? true : undefined,
    outputChars: typeof raw.outputChars === 'number' ? raw.outputChars : undefined,
    inputChars: typeof raw.inputChars === 'number' ? raw.inputChars : undefined,
    full: raw.full === true ? true : undefined,
    images: imagesFromWire(raw.images),
  }
  return Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== undefined)) as ToolDetailView
}

/**
 * A call's detail with what "Load full" fetched in place of the cut parts. A part the fetch did
 * not carry stays as the row has it: the result of a call that was still running when its input
 * was loaded arrives later, on the row. "Load full" stays on offer while a part is still cut.
 */
export function withFullDetail(stored: ToolDetailView, fetched: ToolDetailView): ToolDetailView {
  const hasInput = fetched.input !== undefined
  const hasOutput = fetched.output !== undefined
  const merged: ToolDetailView = {
    ...stored,
    ...(hasInput ? { input: fetched.input, inputTruncated: undefined, inputChars: fetched.inputChars } : {}),
    ...(hasOutput ? { output: fetched.output, outputChars: fetched.outputChars, isError: fetched.isError ?? stored.isError } : {}),
  }
  const stillCut = (!hasInput && stored.inputTruncated === true) || (!hasOutput && stored.outputChars !== undefined)
  return { ...merged, full: stored.full === true && stillCut ? true : undefined }
}

/** A tool-details payload, read as defensively as a row's meta. */
export function toolDetailFromWire(raw: unknown): ToolDetailView {
  return isRecord(raw) ? cleanDetail(raw) : {}
}

/** The detail a tool row carries, read defensively: meta crosses the wire untyped. */
export function toolDetailOf(msg: Pick<Message, 'meta'>): ToolDetailView | undefined {
  const raw = msg.meta?.tool
  if (!isRecord(raw)) return undefined
  const detail = cleanDetail(raw)
  return detail.input || detail.output || detail.isError || detail.images ? detail : undefined
}

export type ToolKind = 'bash' | 'read' | 'write' | 'edit' | 'search' | 'web' | 'agent' | 'mcp' | 'todo' | 'generic'

/** A tool's name as the card titles it: an MCP call is its server and tool. */
export interface ToolIdentity {
  kind: ToolKind
  /** The tool's own name (for MCP, the tool without its server). */
  name: string
  server?: string
}

const BUILTIN_KINDS: Record<string, ToolKind> = {
  bash: 'bash', shell: 'bash', bashoutput: 'bash', killshell: 'bash',
  read: 'read', notebookread: 'read', list: 'read', ls: 'read',
  write: 'write',
  edit: 'edit', multiedit: 'edit', patch: 'edit', apply_patch: 'edit', notebookedit: 'edit',
  grep: 'search', glob: 'search', codesearch: 'search', lsp: 'search',
  webfetch: 'web', websearch: 'web',
  agent: 'agent', task: 'agent',
  todowrite: 'todo', todoread: 'todo',
}

/**
 * Which kind of call this is, and for MCP which server. Claude names an MCP tool
 * `mcp__<server>__<tool>`. opencode names it `<server>_<tool>`, which cannot be told from
 * a builtin with an underscore in its name, so it shows under its whole name with its arguments.
 */
export function identifyTool(toolCall: string): ToolIdentity {
  const claudeMcp = /^mcp__(.+?)__(.+)$/.exec(toolCall)
  if (claudeMcp) return { kind: 'mcp', server: claudeMcp[1], name: claudeMcp[2] }
  const builtin = BUILTIN_KINDS[toolCall.toLowerCase()]
  return builtin ? { kind: builtin, name: toolCall } : { kind: 'generic', name: toolCall }
}

function text(input: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = input?.[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function firstLine(value: string): string {
  return value.split('\n').find((line) => line.trim())?.trim() ?? ''
}

/** Claude's `file_path` and opencode's `filePath`. */
function filePath(input: Record<string, unknown> | undefined): string | undefined {
  return text(input, 'file_path', 'filePath', 'path', 'notebook_path')
}

type Input = Record<string, unknown>

function searchSummary(input: Input): string {
  const pattern = text(input, 'pattern', 'query')
  const where = text(input, 'path', 'glob')
  return pattern ? (where ? `${pattern}  in ${where}` : pattern) : where ?? ''
}

function todoSummary(input: Input): string {
  const todos = input.todos
  return Array.isArray(todos) ? `${todos.length} item${todos.length === 1 ? '' : 's'}` : ''
}

const SUMMARIES: Partial<Record<ToolKind, (input: Input) => string>> = {
  bash: (input) => {
    const command = text(input, 'command')
    return command ? firstLine(command) : text(input, 'description') ?? ''
  },
  read: (input) => filePath(input) ?? '',
  write: (input) => filePath(input) ?? '',
  edit: (input) => filePath(input) ?? '',
  search: searchSummary,
  web: (input) => text(input, 'url', 'query') ?? '',
  agent: (input) => text(input, 'description') ?? firstLine(text(input, 'prompt') ?? ''),
  todo: todoSummary,
}

/** One line of what the call was about: the command, the file, the pattern, the URL, the arguments. */
export function summarizeTool(toolCall: string, input: Input | undefined): string {
  if (!input) return ''
  return (SUMMARIES[identifyTool(toolCall).kind] ?? argumentsSummary)(input)
}

/** `key: value` pairs for a call whose arguments are all there is to say. */
function argumentsSummary(input: Record<string, unknown>): string {
  return Object.entries(input)
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? firstLine(value) : JSON.stringify(value)}`)
    .join(', ')
}

/** A line of an edit's diff: added, removed, unchanged context, or the gap between two hunks. */
export interface DiffLine {
  sign: '+' | '-' | ' ' | '…'
  text: string
  /** The line's number in the file, when the diff came with hunk headers: the old file's for a
   *  removed line, the new file's for an added or unchanged one. */
  line?: number
}

/** A field's text as written: a replacement that is only whitespace is still a replacement. */
function rawText(input: Input, ...keys: string[]): string | undefined {
  return keys.map((key) => input[key]).find((value): value is string => typeof value === 'string')
}

/** Past this many cells the line diff gives up on alignment and shows old against new whole. */
const DIFF_CELLS_MAX = 250_000

function lcsTable(before: readonly string[], after: readonly string[]): Uint32Array {
  const width = after.length + 1
  const table = new Uint32Array((before.length + 1) * width)
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      table[i * width + j] = before[i] === after[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  return table
}

/**
 * The lines of `before` and `after` aligned, as a reader expects a diff: unchanged lines
 * as context, and only the lines that changed marked removed or added (removals first).
 */
export function lineDiff(before: readonly string[], after: readonly string[]): DiffLine[] {
  if ((before.length + 1) * (after.length + 1) > DIFF_CELLS_MAX) {
    return [...before.map((text) => ({ sign: '-' as const, text })), ...after.map((text) => ({ sign: '+' as const, text }))]
  }
  const table = lcsTable(before, after)
  const width = after.length + 1
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      out.push({ sign: ' ', text: before[i] })
      i++
      j++
    } else if (j >= after.length || (i < before.length && table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      out.push({ sign: '-', text: before[i] })
      i++
    } else {
      out.push({ sign: '+', text: after[j] })
      j++
    }
  }
  return out
}

function replacement(edit: Input): DiffLine[] {
  const before = rawText(edit, 'old_string', 'oldString')
  const after = rawText(edit, 'new_string', 'newString')
  if (before === undefined && after === undefined) return []
  const split = (value: string | undefined) => (value ? value.split('\n') : [])
  return lineDiff(split(before), split(after))
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** Where a hunk's lines are numbered from, and how many of each side it still holds (unknown for a bare `@@`). */
interface HunkCursor { old?: number; new?: number; oldLeft?: number; newLeft?: number }

/**
 * A unified patch's body lines (claude's edit result, opencode's `patch`, `apply_patch`, an edit's
 * `diff`), headers dropped, numbered from the hunk headers when they carry line numbers.
 */
function patchLines(patch: string): DiffLine[] {
  const out: DiffLine[] = []
  // A file's `---`/`+++` header comes before its first hunk; inside one, `---` is a removed line.
  let cursor: HunkCursor | undefined
  for (const line of patch.split('\n')) {
    if (/^(\*\*\* |diff |index |Index: |={10,})/.test(line)) {
      cursor = undefined
    } else if (line.startsWith('@@')) {
      if (out.length > 0) out.push({ sign: '…', text: '' })
      cursor = hunkCursor(line)
    } else if (cursor || !/^(---|\+\+\+)( |$)/.test(line)) {
      cursor = takeBodyLine(out, line, cursor)
    }
  }
  return out
}

/** Adds a body line, and returns the hunk's cursor, or undefined once the hunk has run its course. */
function takeBodyLine(out: DiffLine[], line: string, cursor: HunkCursor | undefined): HunkCursor | undefined {
  const body = bodyLine(line, cursor ?? {})
  if (body) out.push(body)
  return cursor && cursor.oldLeft === 0 && cursor.newLeft === 0 ? undefined : cursor
}

/** Whether a hunk has lines of both sides still to come, so an empty line is one of its context lines. */
function midHunk(cursor: HunkCursor): boolean {
  return (cursor.oldLeft ?? 0) > 0 && (cursor.newLeft ?? 0) > 0
}

function hunkCursor(header: string): HunkCursor {
  const match = HUNK_HEADER.exec(header)
  if (!match) return {}
  const count = (value: string | undefined) => (value === undefined ? 1 : Number(value))
  return { old: Number(match[1]), new: Number(match[3]), oldLeft: count(match[2]), newLeft: count(match[4]) }
}

/**
 * One body line of a hunk, numbered from (and advancing) the hunk's cursors. An empty line inside
 * a hunk that still has lines to come is an empty context line whose leading space was lost.
 */
function bodyLine(line: string, cursor: HunkCursor): DiffLine | undefined {
  const sign = line === '' && midHunk(cursor) ? ' ' : line[0]
  if (sign !== '+' && sign !== '-' && sign !== ' ') return undefined
  const number = sign === '-' ? cursor.old : cursor.new
  if (sign !== '+') advance(cursor, 'old')
  if (sign !== '-') advance(cursor, 'new')
  return { sign, text: line.slice(1), ...(number !== undefined ? { line: number } : {}) }
}

function advance(cursor: HunkCursor, side: 'old' | 'new'): void {
  const left = side === 'old' ? 'oldLeft' : 'newLeft'
  if (cursor[side] !== undefined) cursor[side]! += 1
  if (cursor[left] !== undefined) cursor[left] = Math.max(0, cursor[left]! - 1)
}

/** Whether a result is a unified patch with numbered hunks: an edit's answer that shows the change in place. */
export function isNumberedPatch(text: string | undefined): text is string {
  return text !== undefined && /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text.slice(0, 2000))
}

/**
 * What an edit changed, as a line diff: the lines it kept as context, the ones it removed
 * and the ones it added. A MultiEdit's edits are separate hunks, with a gap between them.
 * When the edit's result is the change as numbered hunks (with the file's own lines around
 * it), that is drawn instead, numbered as the file is.
 */
export function editDiff(input: Input | undefined, output?: string): DiffLine[] | undefined {
  if (isNumberedPatch(output)) {
    const lines = patchLines(output)
    if (lines.some((line) => line.sign === '+' || line.sign === '-')) return lines
  }
  if (!input) return undefined
  const patch = rawText(input, 'patchText', 'patch', 'diff')
  if (patch) {
    const lines = patchLines(patch)
    if (lines.length > 0) return lines
  }
  const edits = Array.isArray(input.edits) ? input.edits.filter(isRecord) : [input]
  const hunks = edits.map(replacement).filter((hunk) => hunk.length > 0)
  const lines = hunks.flatMap((hunk, index) => (index === 0 ? hunk : [{ sign: '…' as const, text: '' }, ...hunk]))
  return lines.length > 0 ? lines : undefined
}

/** How many lines a diff adds and removes. */
export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.sign === '+') added++
    else if (line.sign === '-') removed++
  }
  return { added, removed }
}

/** The body a Write wrote, as its lines. */
export function writtenLines(input: Record<string, unknown> | undefined): string[] | undefined {
  const content = input && rawText(input, 'content')
  return content === undefined ? undefined : content.split('\n')
}

/** The first line number of what a Read returned: Claude's `offset` is a line number, opencode's counts from 0. */
export function readStartLine(toolCall: string, input: Record<string, unknown> | undefined): number {
  const offset = input?.offset
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) return 1
  return toolCall === 'Read' ? Math.max(1, Math.floor(offset)) : Math.floor(offset) + 1
}

/** True when the text already carries its own line numbers (opencode's read, `cat -n`), so the card adds none. */
export function hasOwnLineNumbers(lines: readonly string[]): boolean {
  const filled = lines.filter((line) => line.trim())
  if (filled.length < 2) return false
  const numbered = filled.filter((line) => /^\s*\d+(\||→|\t|: )/.test(line)).length
  return numbered / filled.length >= 0.8
}

/** A result that is JSON, laid out to be read; anything else as it came. */
export function readableOutput(output: string): { text: string; json: boolean } {
  const trimmed = output.trim()
  if (!/^[[{]/.test(trimmed)) return { text: output, json: false }
  try {
    return { text: JSON.stringify(JSON.parse(trimmed), null, 2), json: true }
  } catch {
    return { text: output, json: false }
  }
}

/** The input as labelled fields for a call with no tailored view: every field, in order. */
export function inputFields(input: Record<string, unknown>): Array<{ label: string; value: string }> {
  return Object.entries(input).map(([label, value]) => ({
    label,
    value: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }))
}

/**
 * A tool row with `detail` laid over what its `meta.tool` already holds: the input
 * a call is updated with, or the output and failure its result brings.
 */
export function withToolDetail(msg: Message, detail: Record<string, unknown>): Message {
  const current = isRecord(msg.meta?.tool) ? msg.meta.tool : {}
  return { ...msg, meta: { ...(msg.meta ?? {}), tool: { ...current, ...detail } } }
}
