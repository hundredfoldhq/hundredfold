const BLOCK = 512;
/** tar's own record size: an archive ends on a multiple of it. */
const RECORD = 20 * BLOCK;
const NAME_BYTES = 100;

export interface Member {
  /** `./` and the path below the root, in the bytes the file system has. A folder's ends `/`. */
  name: Buffer;
  type: "file" | "folder" | "link";
  mode: number;
  uid: number;
  gid: number;
  size: number;
  /** Seconds. */
  mtime: number;
  target?: Buffer;
}

const TYPE_FLAGS = { file: "0", folder: "5", link: "2" } as const;

/** Octal, or where that does not fit, as GNU tar and libarchive both write it: big-endian binary with the top bit set. */
function writeNumber(header: Buffer, value: number, offset: number, length: number): void {
  const whole = Math.max(0, Math.floor(value));
  const octal = whole.toString(8);
  if (octal.length < length) {
    header.write(`${octal.padStart(length - 1, "0")}\0`, offset, "latin1");
    return;
  }
  let rest = BigInt(whole);
  for (let at = offset + length - 1; at > offset; at -= 1) {
    header[at] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  header[offset] = 0x80;
}

function header(member: Omit<Member, "type">, flag: string, magic: string): Buffer {
  const block = Buffer.alloc(BLOCK);
  member.name.copy(block, 0, 0, NAME_BYTES);
  writeNumber(block, member.mode & 0o7777, 100, 8);
  writeNumber(block, member.uid, 108, 8);
  writeNumber(block, member.gid, 116, 8);
  writeNumber(block, member.size, 124, 12);
  writeNumber(block, member.mtime, 136, 12);
  block.write("        ", 148, "latin1");
  block.write(flag, 156, "latin1");
  member.target?.copy(block, 157, 0, NAME_BYTES);
  block.write(magic, 257, "latin1");
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}

/** Zeros up to the next whole block. */
export const padding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** What closes an archive of `written` bytes. */
export function ending(written: number): Buffer {
  const least = written + 2 * BLOCK;
  return Buffer.alloc(2 * BLOCK + ((RECORD - (least % RECORD)) % RECORD));
}

const GNU = "ustar  \0";
const POSIX = "ustar\x0000";
const EXTRA = { mode: 0o644, uid: 0, gid: 0, mtime: 0 };

/** A name too long for the header in GNU's form: the bytes as they are, which GNU tar and libarchive read alike. */
function gnuLong(flag: "K" | "L", value: Buffer | undefined): Buffer[] {
  if (!value || value.length <= NAME_BYTES) return [];
  const size = value.length + 1;
  return [header({ ...EXTRA, name: Buffer.from("././@LongLink"), size }, flag, GNU), value, Buffer.alloc(1), padding(size)];
}

/** One pax record, whose length counts its own digits. */
function paxRecord(key: string, value: Buffer): Buffer {
  const rest = Buffer.concat([Buffer.from(` ${key}=`), value, Buffer.from("\n")]);
  let length = rest.length + 1;
  while (String(length).length + rest.length !== length) length = String(length).length + rest.length;
  return Buffer.concat([Buffer.from(String(length)), rest]);
}

const fitsHeader = (value: Buffer | undefined): boolean => !value || (value.length <= NAME_BYTES && value.every((byte) => byte < 0x80));

/** The names as pax records, which say they are UTF-8. */
function paxNames({ name, target }: Member): Buffer[] {
  if (fitsHeader(name) && fitsHeader(target)) return [];
  const records = Buffer.concat([paxRecord("path", name), ...(target ? [paxRecord("linkpath", target)] : [])]);
  return [header({ ...EXTRA, name: Buffer.from("./PaxHeaders/entry"), size: records.length }, "x", POSIX), records, padding(records.length)];
}

export type TarForm = "gnu" | "pax";

/** Windows reads a bare name in its code page, so there names are written as pax records. Elsewhere they are bytes. */
export const TAR_FORM: TarForm = process.platform === "win32" ? "pax" : "gnu";

/** Everything that goes before a member's contents. */
export function memberHeader(member: Member, form: TarForm = TAR_FORM): Buffer {
  const names = form === "pax" ? paxNames(member) : [...gnuLong("K", member.target), ...gnuLong("L", member.name)];
  return Buffer.concat([...names, header(member, TYPE_FLAGS[member.type], form === "pax" ? POSIX : GNU)]);
}
