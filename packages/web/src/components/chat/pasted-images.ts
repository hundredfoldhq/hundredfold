/**
 * Images on the clipboard, as the composer attaches them.
 *
 * Browsers describe a pasted image differently: most list it under `items` as a file of type `image/png`, some only
 * under `files`, and on some Linux clipboards (a screenshot tool, a file manager, a Wayland bridge) the file arrives
 * with no type or a generic one. All of them are the same picture to the person pasting it, so every shape is read.
 */

const IMAGE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

const EXTENSION_BY_IMAGE_TYPE: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
}

/** A type that says nothing about the content: the file is looked at instead. */
function typeIsUnknown(type: string): boolean {
  return type === '' || type === 'application/octet-stream' || type === 'binary/octet-stream'
}

function typeFromName(name: string): string | null {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  return IMAGE_TYPE_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null
}

/** What each image format's first bytes look like: [offset, bytes] pairs that must all match. */
const SIGNATURES: readonly { type: string; marks: readonly (readonly [number, string])[] }[] = [
  { type: 'image/png', marks: [[0, '\x89PNG\r\n\x1a\n']] },
  { type: 'image/jpeg', marks: [[0, '\xff\xd8\xff']] },
  { type: 'image/gif', marks: [[0, 'GIF8']] },
  { type: 'image/webp', marks: [[0, 'RIFF'], [8, 'WEBP']] },
  { type: 'image/bmp', marks: [[0, 'BM']] },
  { type: 'image/avif', marks: [[4, 'ftypavif']] },
]

function startsWithAt(head: Uint8Array, offset: number, text: string): boolean {
  if (head.length < offset + text.length) return false
  for (let i = 0; i < text.length; i++) if (head[offset + i] !== text.charCodeAt(i)) return false
  return true
}

/** The image type a file's first bytes show, or null when they are not an image the composer can attach. */
export function sniffImageType(head: Uint8Array): string | null {
  const hit = SIGNATURES.find((sig) => sig.marks.every(([offset, text]) => startsWithAt(head, offset, text)))
  return hit?.type ?? null
}

async function readHead(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, 16).arrayBuffer())
}

/** The same file, named and typed as the image it is (a pasted image often has no usable name either). */
function asImage(file: File, type: string): File {
  const name = file.name && file.name.includes('.') ? file.name : `pasted-image.${EXTENSION_BY_IMAGE_TYPE[type] ?? 'png'}`
  if (file.type === type && file.name === name) return file
  return new File([file], name, { type, lastModified: file.lastModified })
}

/**
 * The files a paste event carries that may be images, read synchronously (a clipboard is only readable during the
 * event). Where `items` lists files, those are used; otherwise `files`.
 */
export function pastedFileCandidates(data: DataTransfer | null | undefined): File[] {
  if (!data) return []
  const fromItems: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) fromItems.push(file)
  }
  if (fromItems.length > 0) return fromItems
  return Array.from(data.files ?? [])
}

/**
 * Whether a candidate is plainly an image without reading it: an image type, or no usable type and an image extension.
 * The composer keeps the browser from also pasting text (a file's path) only for these; a candidate that needs its bytes
 * read is attached when they show an image and otherwise left alone.
 */
export function isPlainlyImage(file: File): boolean {
  return file.type.startsWith('image/') || (typeIsUnknown(file.type) && typeFromName(file.name) !== null)
}

/** The candidates that are images, each typed and named as one. Files that are not images are left out. */
export async function resolvePastedImages(candidates: File[]): Promise<File[]> {
  const images: File[] = []
  for (const file of candidates) {
    if (file.type.startsWith('image/')) { images.push(asImage(file, file.type)); continue }
    if (!typeIsUnknown(file.type)) continue
    const type = typeFromName(file.name) ?? sniffImageType(await readHead(file))
    if (type) images.push(asImage(file, type))
  }
  return images
}
