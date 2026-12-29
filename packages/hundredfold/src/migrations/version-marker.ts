import { parseDocument, Scalar, YAMLMap, isScalar } from "yaml"
import { rewriteConfigText } from "../shared/config-splice.js"
import { parseConfigYaml } from "../shared/config-yaml.js"
import { NAMES, nameAliases, type Names } from "../shared/codename.js"

/** The `config.yaml` key the version marker lives under: the codename, in whichever spelling the file already uses. */
export function versionMarkerKey(doc: { has(key: string): boolean }, names: Names = NAMES): string {
  const aliases = nameAliases((n) => n.codename, names)
  return aliases.find((key) => doc.has(key)) ?? aliases[0]
}

export type StampResult = { ok: true; text: string } | { ok: false; reason: string }

type Document = ReturnType<typeof parseDocument>
type Commented = { comment?: string | null; commentBefore?: string | null }

const firstLine = (message: string) => message.split("\n")[0].trim()

/** The marker sits in a file the operator owns and comments freely, so anything they
 *  wrote around the node being replaced has to survive the edit. */
function carryComments(from: unknown, to: Scalar | YAMLMap): void {
  const source = from as Commented | null | undefined
  if (source?.comment != null) to.comment = source.comment
  if (source?.commentBefore != null) to.commentBefore = source.commentBefore
}

/** A bare `hundredfold:` parses as a null scalar, and setIn would then refuse the path. */
function ensureHundredfoldMapping(doc: Document, key: string): void {
  const hundredfoldNode = doc.get(key, true)
  if (!isScalar(hundredfoldNode) || hundredfoldNode.value != null) return
  const map = new YAMLMap()
  carryComments(hundredfoldNode, map)
  doc.set(key, map)
}

function versionNode(previous: unknown, version: string): Scalar {
  const node = new Scalar(version)
  node.type = Scalar.QUOTE_DOUBLE
  if (isScalar(previous)) carryComments(previous, node)
  return node
}

/**
 * The stamp with nothing else in the file moved. Serialising the whole document re-spaces what the
 * operator lined up by hand, so that is kept only for a file the splice cannot edit.
 */
function keepingShape(raw: string, key: string, version: string, serialised: string): string {
  try {
    const wanted = (parseConfigYaml(raw) ?? {}) as Record<string, Record<string, unknown> | null>
    wanted[key] = { ...wanted[key], version }
    return rewriteConfigText(raw, wanted, "config.yaml", { forceQuotes: true, quotingType: '"' })
  } catch {
    return serialised
  }
}

/** The text with only the old marker's characters replaced, or null when that does not read back as intended. */
function splicedVersion(raw: string, previous: unknown, key: string, version: string): string | null {
  if (!isScalar(previous) || previous.value == null || previous.anchor || !previous.range) return null
  const text = raw.slice(0, previous.range[0]) + JSON.stringify(version) + raw.slice(previous.range[1])
  const check = parseDocument(text)
  return !check.errors.length && check.getIn([key, "version"]) === version ? text : null
}

export function stampVersionInYaml(raw: string, version: string): StampResult {
  const doc = parseDocument(raw)
  if (doc.errors.length) return { ok: false, reason: `config.yaml isn't valid YAML (${firstLine(doc.errors[0].message)})` }
  const key = versionMarkerKey(doc)
  const previous = doc.getIn([key, "version"], true)
  // Upgrading rewrites the operator's file, so where there is a marker to replace, nothing else in it moves.
  const spliced = splicedVersion(raw, previous, key, version)
  if (spliced !== null) return { ok: true, text: spliced }
  ensureHundredfoldMapping(doc, key)
  try { doc.setIn([key, "version"], versionNode(previous, version)) } catch (error) {
    return { ok: false, reason: `config.yaml's "${key}" isn't a mapping (${firstLine((error as Error).message)})` }
  }
  let text: string
  try { text = doc.toString() } catch (error) {
    return { ok: false, reason: `couldn't serialize the version update safely (${firstLine((error as Error).message)})` }
  }
  const check = parseDocument(text)
  if (check.errors.length || check.getIn([key, "version"]) !== version) return { ok: false, reason: "version marker didn't round-trip" }
  return { ok: true, text: keepingShape(raw, key, version, text) }
}
