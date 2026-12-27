// Reads and writes tar as streams: a part is over a gigabyte and is never held in memory or
// unpacked to disk on the way.
const BLOCK = 512;

export type TarEntry = {
  name: string;
  type: string;
  size: number;
  mode: number;
  link: string;
  /** The file's bytes. What is not read is skipped before the next entry. */
  body: AsyncGenerator<Buffer>;
};

const text = (field: Buffer) => {
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString("utf8");
};

/** GNU writes large numbers in base 256 with the top bit set. */
function number(field: Buffer): number {
  if ((field[0] ?? 0) & 0x80) return field.subarray(1).reduce((n, byte) => n * 256 + byte, 0);
  return Number.parseInt(text(field).trim() || "0", 8);
}

function paxRecords(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(32, at);
    const length = Number(data.subarray(at, space).toString());
    if (space === -1 || !(length > 0)) throw new Error("Unreadable tar header");
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    out.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return out;
}

/** Hands out exact numbers of bytes from a stream of chunks. */
export class ByteReader {
  private held: Buffer = Buffer.alloc(0);
  private readonly source: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.source = source[Symbol.asyncIterator]();
  }

  private async more(): Promise<boolean> {
    const next = await this.source.next();
    if (next.done) return false;
    const { buffer, byteOffset, byteLength } = next.value;
    this.held = Buffer.from(buffer, byteOffset, byteLength);
    return true;
  }

  /** `size` bytes in pieces, without copying them. */
  async *stream(size: number): AsyncGenerator<Buffer> {
    for (let left = size; left > 0; ) {
      if (this.held.length === 0 && !(await this.more()))
        throw new Error("The archive is cut short");
      const piece = this.held.subarray(0, left);
      this.held = this.held.subarray(piece.length);
      left -= piece.length;
      if (piece.length > 0) yield piece;
    }
  }

  /** undefined at a clean end. */
  async take(size: number): Promise<Buffer | undefined> {
    while (this.held.length === 0) if (!(await this.more())) return undefined;
    const pieces: Buffer[] = [];
    for await (const piece of this.stream(size)) pieces.push(piece);
    return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
  }
}

/** Every real entry, in order. Long names arrive as GNU or PAX extra headers. */
export async function* readTar(source: AsyncIterable<Uint8Array>): AsyncGenerator<TarEntry> {
  const reader = new ByteReader(source);
  let extra = new Map<string, string>();
  for (;;) {
    const header = await reader.take(BLOCK);
    if (header === undefined) return;
    if (header.every((byte) => byte === 0)) continue;
    const type = String.fromCharCode(header[156] || 48);
    const size = Number(extra.get("size") ?? number(header.subarray(124, 136)));
    const padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if ("LKxg".includes(type)) {
      const body = (await reader.take(size + padding)) ?? Buffer.alloc(0);
      const data = body.subarray(0, size);
      if (type === "L") extra.set("path", text(data));
      else if (type === "K") extra.set("linkpath", text(data));
      else if (type === "x") extra = new Map([...extra, ...paxRecords(data)]);
      continue;
    }
    // GNU tar puts other fields where ustar keeps the name's prefix.
    const ustar = text(header.subarray(257, 263)) === "ustar" && header[262] === 0;
    const prefix = ustar ? text(header.subarray(345, 500)) : "";
    const name = text(header.subarray(0, 100));
    const held = type === "0" || type === "7" ? size : 0;
    let left = held;
    const body = (async function* () {
      for await (const piece of reader.stream(held)) {
        left -= piece.length;
        yield piece;
      }
    })();
    yield {
      name: (extra.get("path") ?? (prefix ? `${prefix}/${name}` : name)).replace(/^(\.\/)+/, ""),
      type,
      size: held,
      mode: number(header.subarray(100, 108)) & 0o7777,
      link: extra.get("linkpath") ?? text(header.subarray(157, 257)),
      body,
    };
    extra = new Map();
    for await (const _ of reader.stream(left)) {
      // Whatever the caller left unread.
    }
    if (held > 0 && padding > 0) await reader.take(padding);
  }
}

function field(header: Buffer, at: number, length: number, value: number): void {
  const digits = value.toString(8);
  if (digits.length >= length) throw new Error("Too large for a tar header");
  header.write(digits.padStart(length - 1, "0"), at, "latin1");
}

function plain(
  name: Buffer,
  type: string,
  mode: number,
  size: number,
  mtime: number,
  link: Buffer,
) {
  const header = Buffer.alloc(BLOCK);
  name.copy(header, 0, 0, 100);
  field(header, 100, 8, mode);
  field(header, 108, 8, 0);
  field(header, 116, 8, 0);
  field(header, 124, 12, size);
  field(header, 136, 12, mtime);
  header.fill(32, 148, 156);
  header.write(type, 156, "latin1");
  link.copy(header, 157, 0, 100);
  // GNU's magic, as its long names are used.
  header.write("ustar  \0", 257, "latin1");
  const sum = header.reduce((n, byte) => n + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return header;
}

export const padding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);
export const TAR_END: Buffer = Buffer.alloc(BLOCK * 2);

/** `type` is "0" for a file, "2" for a symbolic link, "5" for a folder. Everything is root's. */
export function tarHeader(entry: {
  path: string;
  type: "0" | "2" | "5";
  mode: number;
  size?: number;
  mtime: number;
  link?: string;
}): Buffer {
  const name = Buffer.from(entry.type === "5" ? `${entry.path}/` : entry.path);
  const link = Buffer.from(entry.link ?? "");
  const out: Buffer[] = [];
  for (const [value, type] of [
    [link, "K"],
    [name, "L"],
  ] as const) {
    if (value.length <= 100) continue;
    const ended = Buffer.concat([value, Buffer.alloc(1)]);
    out.push(
      plain(Buffer.from("././@LongLink"), type, 0o644, ended.length, 0, Buffer.alloc(0)),
      ended,
      padding(ended.length),
    );
  }
  out.push(plain(name, entry.type, entry.mode, entry.size ?? 0, entry.mtime, link));
  return Buffer.concat(out);
}
