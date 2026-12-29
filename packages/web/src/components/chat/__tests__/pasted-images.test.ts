import { describe, expect, it } from 'vitest'
import { isPlainlyImage, pastedFileCandidates, resolvePastedImages, sniffImageType } from '../pasted-images'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]
const GIF = [...'GIF89a'].map((c) => c.charCodeAt(0))
const WEBP = [...'RIFF'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [...'WEBP'].map((c) => c.charCodeAt(0)))
const BMP = [...'BM'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0])

function file(bytes: number[], name: string, type: string) {
  return new File([new Uint8Array(bytes)], name, { type })
}

/** A DataTransfer as a browser hands it to a paste handler: `items` and `files`, each optional. */
function clipboard(opts: { items?: { kind: string; file?: File | null }[]; files?: File[] }): DataTransfer {
  return {
    items: (opts.items ?? []).map((i) => ({ kind: i.kind, type: i.file?.type ?? 'text/plain', getAsFile: () => i.file ?? null })),
    files: opts.files ?? [],
  } as unknown as DataTransfer
}

describe('pastedFileCandidates', () => {
  it('reads files listed as items', () => {
    const png = file(PNG, 'image.png', 'image/png')
    expect(pastedFileCandidates(clipboard({ items: [{ kind: 'string' }, { kind: 'file', file: png }], files: [png] }))).toEqual([png])
  })

  it('falls back to files when items lists none', () => {
    const png = file(PNG, 'a.png', 'image/png')
    expect(pastedFileCandidates(clipboard({ files: [png] }))).toEqual([png])
  })

  it('ignores a file item that has no file, and a missing clipboard', () => {
    expect(pastedFileCandidates(clipboard({ items: [{ kind: 'file', file: null }] }))).toEqual([])
    expect(pastedFileCandidates(null)).toEqual([])
    expect(pastedFileCandidates(undefined)).toEqual([])
  })
})

describe('isPlainlyImage', () => {
  it('is true for an image type, or an image extension with no usable type', () => {
    expect(isPlainlyImage(file(PNG, 'x.png', 'image/png'))).toBe(true)
    expect(isPlainlyImage(file(PNG, 'shot.PNG', ''))).toBe(true)
    expect(isPlainlyImage(file(PNG, 'shot.jpeg', 'application/octet-stream'))).toBe(true)
  })

  it('is false for text, other files and an unknown file with no image name', () => {
    expect(isPlainlyImage(file([1], 'a.txt', 'text/plain'))).toBe(false)
    expect(isPlainlyImage(file([1], 'a.pdf', 'application/pdf'))).toBe(false)
    expect(isPlainlyImage(file(PNG, 'blob', ''))).toBe(false)
  })
})

describe('sniffImageType', () => {
  it.each([
    ['png', PNG, 'image/png'],
    ['jpeg', JPEG, 'image/jpeg'],
    ['gif', GIF, 'image/gif'],
    ['webp', WEBP, 'image/webp'],
    ['bmp', BMP, 'image/bmp'],
  ])('knows %s', (_n, bytes, type) => {
    expect(sniffImageType(new Uint8Array(bytes))).toBe(type)
  })

  it('says null for anything else', () => {
    expect(sniffImageType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBeNull()
    expect(sniffImageType(new Uint8Array([]))).toBeNull()
  })
})

describe('resolvePastedImages', () => {
  it('keeps an image as it is', async () => {
    const png = file(PNG, 'image.png', 'image/png')
    expect(await resolvePastedImages([png])).toEqual([png])
  })

  it('types an untyped file from its extension and names a nameless one', async () => {
    const [a, b] = await resolvePastedImages([file(PNG, 'shot.png', ''), file(PNG, '', 'image/png')])
    expect([a.name, a.type]).toEqual(['shot.png', 'image/png'])
    expect([b.name, b.type]).toEqual(['pasted-image.png', 'image/png'])
  })

  it('types an untyped, unnamed file from its bytes', async () => {
    const [jpg] = await resolvePastedImages([file(JPEG, '', 'application/octet-stream')])
    expect([jpg.name, jpg.type]).toEqual(['pasted-image.jpg', 'image/jpeg'])
  })

  it('leaves out files that are not images', async () => {
    const out = await resolvePastedImages([file([1, 2, 3], 'a.txt', 'text/plain'), file([1, 2, 3], 'mystery', ''), file(PNG, 'ok.png', 'image/png')])
    expect(out.map((f) => f.name)).toEqual(['ok.png'])
  })
})
