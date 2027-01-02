/**
 * Names for the files of an exported note: plain, safe to unpack on Windows and macOS, never a path, and needing no
 * escaping in a link.
 */

const NAME_MAX = 80
const EXTENSION_MAX = 16

/** What Windows keeps for itself, with an extension or without one. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i

const EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "image/avif": ["avif"],
}

/** Cut by characters, so that none is halved, keeping what a file is opened by. */
function shortened(name: string): string {
  const characters = Array.from(name)
  if (characters.length <= NAME_MAX) return name
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? Array.from(name.slice(dot)) : []
  const kept = extension.length <= EXTENSION_MAX ? extension : []
  return [...characters.slice(0, NAME_MAX - kept.length), ...kept].join("")
}

/** No dot or space at either end: Windows drops one at the end, and one at the start hides the file. */
const trimmed = (name: string): string => name.replace(/^[ .-]+|[ .]+$/g, "")

/** One file's name. Letters and digits of any alphabet are kept, and `spaces` too where nothing links to the file. */
export function plainName(wanted: string, fallback: string, { spaces = false } = {}): string {
  const kept = wanted.normalize("NFC").replace(/[^\p{L}\p{M}\p{N} _.-]+/gu, "-")
  const joined = spaces ? kept.replace(/ {2,}/g, " ") : kept.replace(/ +/g, "-")
  // A dash left by what was taken out is not wanted beside another, or before the extension.
  const tidied = joined.replace(/-{2,}/g, "-").replace(/-+(?=\.[^.]*$)/, "")
  const name = trimmed(shortened(trimmed(tidied))) || fallback
  return DEVICE.test(name) ? `_${name}` : name
}

/** A picture is opened by its extension, and an upload's name may have none or another. */
function withExtension(name: string, type: string): string {
  const extensions = EXTENSIONS[type]
  if (!extensions || extensions.some((one) => name.toLowerCase().endsWith(`.${one}`))) return name
  return `${name}.${extensions[0]}`
}

/** Gives each name once, however a disk compares them: a second of the same gets a number before its extension. */
export function namer(): (folder: string, wanted: string, type: string) => string {
  const taken = new Set<string>()
  return (folder, wanted, type) => {
    const name = withExtension(plainName(wanted, "file"), type)
    const dot = name.lastIndexOf(".")
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
    let path = `${folder}/${name}`
    for (let number = 2; taken.has(path.normalize("NFKC").toUpperCase()); number++) path = `${folder}/${stem}-${number}${extension}`
    taken.add(path.normalize("NFKC").toUpperCase())
    return path
  }
}
