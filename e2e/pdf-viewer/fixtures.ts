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

export interface PdfFixture {
  name: string
  bytes: Buffer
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
    big: { name: 'big.pdf', bytes: buildPdf({ pages: 3, padBytes: 33 * 1024 * 1024 }) },
  }
  return out
}
