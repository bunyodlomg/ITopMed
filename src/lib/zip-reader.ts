import { inflateSync } from "fflate";

/**
 * Reads a large .zip on the person's own computer entry by entry, without loading it whole (an archive
 * of papers is over a gigabyte). Names are UTF-8, or the DOS Cyrillic page older Windows zips use.
 * Encrypted entries are left out. Works on a File in the browser and on any Blob in tests.
 */
export interface ZipEntry {
  path: string;
  size: number;
  lastModified: number;
  bytes: () => Promise<Uint8Array>;
}

const MAX_ENTRY = 60 * 1024 * 1024;
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** The archive's files, or null when it is not a readable .zip. */
export async function zipEntries(file: Blob): Promise<ZipEntry[] | null> {
  const read = async (from: number, length: number) => new Uint8Array(await file.slice(from, from + length).arrayBuffer());
  const tailLength = Math.min(file.size, 66_000);
  const tail = await read(file.size - tailLength, tailLength);
  const tv = view(tail);
  let end = -1;
  for (let i = tail.length - 22; i >= 0 && end < 0; i--) if (tv.getUint32(i, true) === 0x06054b50) end = i;
  if (end < 0) return null;
  let count = tv.getUint16(end + 10, true);
  let size = tv.getUint32(end + 12, true);
  let offset = tv.getUint32(end + 16, true);
  if (end >= 20 && tv.getUint32(end - 20, true) === 0x07064b50) {
    // zip64: more than 65 535 files or 4 GB
    const z = view(await read(Number(tv.getBigUint64(end - 12, true)), 56));
    if (z.byteLength < 56 || z.getUint32(0, true) !== 0x06064b50) return null;
    count = Number(z.getBigUint64(32, true));
    size = Number(z.getBigUint64(40, true));
    offset = Number(z.getBigUint64(48, true));
  }
  const dir = await read(offset, size);
  const dv = view(dir);
  const utf8 = new TextDecoder("utf-8");
  const dos = new TextDecoder("ibm866");
  const out: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dir.length || dv.getUint32(at, true) !== 0x02014b50) return null;
    const flags = dv.getUint16(at + 8, true);
    const method = dv.getUint16(at + 10, true);
    const time = dv.getUint16(at + 12, true);
    const day = dv.getUint16(at + 14, true);
    let packed = dv.getUint32(at + 20, true);
    let full = dv.getUint32(at + 24, true);
    const nameLength = dv.getUint16(at + 28, true);
    const extraLength = dv.getUint16(at + 30, true);
    let local = dv.getUint32(at + 42, true);
    const rawName = dir.subarray(at + 46, at + 46 + nameLength);
    for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength; ) {
      const id = dv.getUint16(x, true);
      const length = dv.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        const next = () => {
          const n = Number(dv.getBigUint64(q, true));
          q += 8;
          return n;
        };
        if (full === 0xffffffff) full = next();
        if (packed === 0xffffffff) packed = next();
        if (local === 0xffffffff) local = next();
      }
      x += 4 + length;
    }
    at += 46 + nameLength + extraLength + dv.getUint16(at + 32, true);
    const path = (flags & 0x800 ? utf8 : dos).decode(rawName).replace(/\\/g, "/");
    if (path.endsWith("/") || flags & 1 || full > MAX_ENTRY || (method !== 0 && method !== 8)) continue;
    out.push({
      path,
      size: full,
      lastModified: new Date((day >> 9) + 1980, ((day >> 5) & 15) - 1, day & 31, time >> 11, (time >> 5) & 63).getTime(),
      bytes: async () => {
        const h = view(await read(local, 30));
        const data = await read(local + 30 + h.getUint16(26, true) + h.getUint16(28, true), packed);
        return method === 0 ? data : inflateSync(data, { out: new Uint8Array(full) });
      },
    });
  }
  return out;
}

const K = /* the first 64 primes' cube roots */ (() => {
  const k: number[] = [];
  for (let n = 2; k.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n && prime; d++) prime = n % d !== 0;
    if (prime) k.push(((Math.cbrt(n) % 1) * 2 ** 32) | 0);
  }
  return k;
})();

/** SHA-256 for a page opened over plain http on the clinic's own network, where the browser offers none. */
export function sha256Plain(bytes: Uint8Array): string {
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const blocks = new Uint8Array(((bytes.length + 72) >> 6) << 6);
  blocks.set(bytes);
  blocks[bytes.length] = 0x80;
  const v = view(blocks);
  v.setUint32(blocks.length - 8, Math.floor(bytes.length / 2 ** 29));
  v.setUint32(blocks.length - 4, (bytes.length << 3) >>> 0);
  const w = new Int32Array(64);
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < blocks.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = v.getInt32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      w[i] = w[i - 16]! + (r(a, 7) ^ r(a, 18) ^ (a >>> 3)) + w[i - 7]! + (r(b, 17) ^ r(b, 19) ^ (b >>> 10));
    }
    const s = h.slice();
    for (let i = 0; i < 64; i++) {
      const [a, b, c, , e, f, g] = s as [number, number, number, number, number, number, number, number];
      const t1 = (s[7]! + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      s.pop();
      s.unshift((t1 + t2) | 0);
      s[4] = (s[4]! + t1) | 0;
    }
    for (let i = 0; i < 8; i++) h[i] = (h[i]! + s[i]!) | 0;
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Plain(bytes);
  return [...new Uint8Array(await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
