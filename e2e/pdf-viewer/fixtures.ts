import { createHash } from 'node:crypto'

/**
 * Test PDFs, made when a run starts rather than committed: a PDF is binary, and the large ones are tens of
 * megabytes. They are plain PDF 1.4 (a font, a page tree, one content stream per page), so a page is drawn by
 * pdf.js with nothing to fetch. The encrypted one uses the standard handler's RC4 40-bit scheme (revision 2), which
 * is enough for a reader to ask for a password.
 */

export interface PdfOptions {
  pages: number
  /** `/Rotate` of page `index` (0-based); 0 when absent. */
  rotate?: (index: number) => number
  /** The page's size in points; Letter when absent. */
  size?: (index: number) => readonly [number, number]
  /** Unused bytes carried in a stream no page refers to, ahead of the cross-reference table. */
  padBytes?: number
  /** A user and an owner password (encrypts every stream). */
  encrypt?: { user: string; owner: string }
}

const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex')
const LETTER: readonly [number, number] = [612, 792]

function md5(...parts: Buffer[]): Buffer {
  const hash = createHash('md5')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i)
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + state[i] + key[i % key.length]) & 255
    ;[state[i], state[j]] = [state[j], state[i]]
  }
  const out = Buffer.alloc(data.length)
  let a = 0
  let b = 0
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) & 255
    b = (b + state[a]) & 255
    ;[state[a], state[b]] = [state[b], state[a]]
    out[n] = data[n] ^ state[(state[a] + state[b]) & 255]
  }
  return out
}

const padded = (password: string): Buffer => Buffer.concat([Buffer.from(password, 'latin1'), PAD]).subarray(0, 32)

interface Crypto {
  owner: Buffer
  user: Buffer
  key: Buffer
  id: Buffer
}

function cryptoFor(user: string, owner: string): Crypto {
  const id = md5(Buffer.from('hundredfold-pdf-fixture'))
  const ownerEntry = rc4(md5(padded(owner)).subarray(0, 5), padded(user))
  const permissions = Buffer.from([0xfc, 0xff, 0xff, 0xff])
  const key = md5(padded(user), ownerEntry, permissions, id).subarray(0, 5)
  return { owner: ownerEntry, user: rc4(key, PAD), key, id }
}

function objectKey(key: Buffer, num: number): Buffer {
  return md5(key, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])).subarray(0, 10)
}

const hex = (data: Buffer): string => `<${data.toString('hex')}>`

function pageContent(index: number, [width, height]: readonly [number, number]): Buffer {
  const label = `Page ${index + 1}`
  return Buffer.from(`q 0.88 0.93 1 rg 0 0 ${width} ${height} re f Q BT /F1 48 Tf 40 ${Math.round(height / 2)} Td (${label}) Tj ET`, 'latin1')
}

/** The bytes of a PDF as they are written, and where each numbered object started. */
class PdfWriter {
  private readonly parts: Buffer[] = []
  private readonly offsets: number[] = []
  private length = 0

  private readonly key: Buffer | null

  constructor(key: Buffer | null) {
    this.key = key
  }

  push(data: Buffer | string): void {
    const buffer = typeof data === 'string' ? Buffer.from(data, 'latin1') : data
    this.parts.push(buffer)
    this.length += buffer.length
  }

  object(num: number, body: string): void {
    this.offsets[num] = this.length
    this.push(`${num} 0 obj\n${body}\nendobj\n`)
  }

  stream(num: number, dict: string, data: Buffer): void {
    const bytes = this.key ? rc4(objectKey(this.key, num), data) : data
    this.offsets[num] = this.length
    this.push(`${num} 0 obj\n<< ${dict} /Length ${bytes.length} >>\nstream\n`)
    this.push(bytes)
    this.push('\nendstream\nendobj\n')
  }

  /** The cross-reference table and trailer for `count` objects (numbers 1 to count - 1). */
  finish(count: number, trailerExtra: string): Buffer {
    const xref = this.length
    this.push(`xref\n0 ${count}\n0000000000 65535 f \n`)
    for (let n = 1; n < count; n++) this.push(`${String(this.offsets[n]).padStart(10, '0')} 00000 n \n`)
    this.push(`trailer\n<< /Size ${count} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xref}\n%%EOF\n`)
    return Buffer.concat(this.parts)
  }
}

function writePages(out: PdfWriter, { pages, rotate, size }: PdfOptions): void {
  for (let i = 0; i < pages; i++) {
    const box = size?.(i) ?? LETTER
    const turn = rotate?.(i) ?? 0
    out.object(4 + i * 2, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${box[0]} ${box[1]}] ${turn ? `/Rotate ${turn} ` : ''}/Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`)
    out.stream(5 + i * 2, '', pageContent(i, box))
  }
}

/** A PDF of `options.pages` pages, as bytes. */
export function buildPdf(options: PdfOptions): Buffer {
  const { pages, padBytes, encrypt } = options
  const crypto = encrypt ? cryptoFor(encrypt.user, encrypt.owner) : null
  const out = new PdfWriter(crypto?.key ?? null)
  out.push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
  out.object(1, '<< /Type /Catalog /Pages 2 0 R >>')
  out.object(2, `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`)
  out.object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  writePages(out, options)
  let next = 4 + pages * 2
  if (padBytes) out.stream(next++, '/Type /Unused', Buffer.alloc(padBytes, 0x20))
  if (!crypto) return out.finish(next, '')
  out.object(next, `<< /Filter /Standard /V 1 /R 2 /O ${hex(crypto.owner)} /U ${hex(crypto.user)} /P -4 >>`)
  return out.finish(next + 1, ` /Encrypt ${next} 0 R /ID [${hex(crypto.id)} ${hex(crypto.id)}]`)
}

/** Where each line of the CJK PDF sits on its 612 x 792 page: the baseline, and the size the line is set in. */
export const CJK_LINES = [
  { key: 'chinese', baseline: 650, size: 40 },
  { key: 'japanese', baseline: 550, size: 40 },
  { key: 'latin', baseline: 450, size: 24 },
] as const

const utf16Hex = (text: string): string => `<${Buffer.from(text, 'utf16le').swap16().toString('hex')}>`

/**
 * One page of three lines: Chinese, Japanese and Latin. The Chinese and Japanese are set in CID fonts that are not
 * embedded (Adobe's GB1 and Japan1 collections, with their predefined UCS-2 encodings), so a reader can only place
 * a glyph by loading that collection's CMap and a font for it; with no data files the line is blank. The Latin line
 * is the standard Helvetica, which needs its own font data.
 */
export function buildCjkPdf(): Buffer {
  const out = new PdfWriter(null)
  out.push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
  out.object(1, '<< /Type /Catalog /Pages 2 0 R >>')
  out.object(2, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>')
  out.object(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 8 0 R /F3 11 0 R >> >> /Contents 4 0 R >>')
  const [chinese, japanese, latin] = CJK_LINES
  out.stream(
    4,
    '',
    Buffer.from(
      `BT /F1 ${chinese.size} Tf 60 ${chinese.baseline} Td ${utf16Hex('\u4f60\u597d\u4e16\u754c \u6d4b\u8bd5\u6587\u6863')} Tj ET ` +
        `BT /F2 ${japanese.size} Tf 60 ${japanese.baseline} Td ${utf16Hex('\u65e5\u672c\u8a9e\u306e\u6587\u66f8')} Tj ET ` +
        `BT /F3 ${latin.size} Tf 60 ${latin.baseline} Td (Latin line Helvetica) Tj ET`,
      'latin1',
    ),
  )
  out.object(5, '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light-UniGB-UCS2-H /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>')
  out.object(6, '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>')
  out.object(7, '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>')
  out.object(8, '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3-UniJIS-UCS2-H /Encoding /UniJIS-UCS2-H /DescendantFonts [9 0 R] >>')
  out.object(9, '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 10 0 R /DW 1000 >>')
  out.object(10, '<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 709 /Descent -241 /CapHeight 709 /StemV 69 >>')
  out.object(11, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  return out.finish(12, '')
}

/**
 * A PDF whose cross-reference table is gone and whose `startxref` points into the middle of the file, with `noiseBytes`
 * of stream data after the first page. A reader that cannot find the table scans the whole file for objects, so it asks
 * for every byte of it in one range.
 */
export function buildDamagedPdf(noiseBytes: number): Buffer {
  const head = buildPdf({ pages: 1 })
  const cut = head.indexOf('xref\n0')
  if (cut < 0) throw new Error('The fixture has no cross-reference table to cut')
  return Buffer.concat([
    head.subarray(0, cut),
    Buffer.from(`90 0 obj\n<< /Length ${noiseBytes} >>\nstream\n`, 'latin1'),
    Buffer.alloc(noiseBytes, 0x41),
    Buffer.from('\nendstream\nendobj\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n', 'latin1'),
  ])
}

export interface PdfFixture {
  name: string
  bytes: Buffer
}

const made = new Map<string, PdfFixture>()
/** A large fixture is made the first time a test asks for it, not by every file that imports this one. */
function lazy(key: string, { name, make }: { name: string; make: () => Buffer }): PdfFixture {
  if (!made.has(key)) made.set(key, { name, bytes: make() })
  return made.get(key)!
}

/** Every fixture the viewer's tests open. The 1,000-page and the over-32 MB ones are the costly ones to make. */
export function pdfFixtures(): Record<string, PdfFixture> {
  const multi = buildPdf({ pages: 5 })
  const out: Record<string, PdfFixture> = {
    multi: { name: 'multi.pdf', bytes: multi },
    rotated: { name: 'rotated.pdf', bytes: buildPdf({ pages: 4, rotate: (i) => i * 90, size: (i) => (i % 2 ? [400, 600] : [612, 792]) }) },
    encrypted: { name: 'locked.pdf', bytes: buildPdf({ pages: 2, encrypt: { user: 'open-sesame', owner: 'owner-pass' } }) },
    corrupt: { name: 'garbage.pdf', bytes: Buffer.from(`%PDF-1.4\n${'not a pdf body '.repeat(200)}`, 'latin1') },
    truncated: { name: 'truncated.pdf', bytes: multi.subarray(0, Math.floor(multi.length / 2)) },
    thousand: { name: 'thousand.pdf', bytes: buildPdf({ pages: 1000, size: () => [300, 400] }) },
    cjk: { name: 'cjk.pdf', bytes: buildCjkPdf() },
    get damagedBig() { return lazy('damagedBig', { name: 'damaged-big.pdf', make: () => buildDamagedPdf(60 * 1024 * 1024) }) },
    get big() { return lazy('big', { name: 'big.pdf', make: () => buildPdf({ pages: 3, padBytes: 33 * 1024 * 1024 }) }) },
  }
  return out
}
