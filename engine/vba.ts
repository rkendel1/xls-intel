/**
 * Reads the source of a workbook's VBA project (xl/vbaProject.bin) without running it: the compound file is parsed
 * ([MS-CFB]), the project's `dir` stream and each module stream are decompressed ([MS-OVBA] 2.4.1), and the module
 * source text is returned. Nothing is executed, loaded or resolved; the input is treated as hostile: every size, count
 * and chain is bounded, and anything malformed stops the read with a reason instead of guessing.
 */

export class VbaUnreadable extends Error {}
const LIMIT = { bytes: 16 * 1024 * 1024, streams: 2000, chain: 1 << 16, decompressed: 8 * 1024 * 1024, modules: 500, read: 64 * 1024 * 1024 };

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ENDOFCHAIN = 0xfffffffe, FREESECT = 0xffffffff;

/** The streams of a compound file, by path ("VBA/dir", "PROJECT"). */
export function readCfb(b: Uint8Array): Map<string, Uint8Array> {
  if (b.length > LIMIT.bytes) throw new VbaUnreadable("The macro project is larger than allowed.");
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  if (b.length < 512 || sig.some((x, i) => b[i] !== x)) throw new VbaUnreadable("Not a compound file.");
  const sectorShift = u16(b, 30), miniShift = u16(b, 32);
  if (sectorShift !== 9 && sectorShift !== 12) throw new VbaUnreadable("Unsupported sector size.");
  if (miniShift !== 6) throw new VbaUnreadable("Unsupported mini sector size.");
  const ss = 1 << sectorShift, ms = 1 << miniShift;
  const nFat = u32(b, 44), dirStart = u32(b, 48), miniCutoff = u32(b, 56), miniFatStart = u32(b, 60), nMiniFat = u32(b, 64);
  let difatStart = u32(b, 68);
  const nDifat = u32(b, 72);
  // More table sectors than the file has room for would read the same ones over and over.
  if ((nFat + nDifat + nMiniFat) * ss > b.length) throw new VbaUnreadable("The macro project's tables are larger than the file.");
  const sector = (n: number) => {
    const off = (n + 1) * ss;
    if (n >= ENDOFCHAIN - 16 || off + ss > b.length + (ss - 1)) throw new VbaUnreadable("A sector points outside the file.");
    return b.subarray(off, Math.min(off + ss, b.length));
  };
  // The FAT's own sectors: 109 in the header, then DIFAT sectors.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < nFat; i++) fatSectors.push(u32(b, 76 + i * 4));
  for (let k = 0; k < nDifat && fatSectors.length < nFat; k++) {
    if (k > LIMIT.chain) throw new VbaUnreadable("DIFAT chain too long.");
    const s = sector(difatStart);
    for (let i = 0; i < ss / 4 - 1 && fatSectors.length < nFat; i++) fatSectors.push(u32(s, i * 4));
    difatStart = u32(s, ss - 4);
  }
  const fat: number[] = [];
  for (const fs of fatSectors) { const s = sector(fs); for (let i = 0; i < ss / 4; i++) fat.push(u32(s, i * 4)); }
  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let n = start; n !== ENDOFCHAIN && n !== FREESECT; n = table[n]) {
      if (n === undefined || n >= table.length || seen.has(n) || out.length > LIMIT.chain) throw new VbaUnreadable("A sector chain is broken or loops.");
      seen.add(n); out.push(n);
    }
    return out;
  };
  const readChain = (start: number, size?: number) => {
    const parts = chain(start, fat).map(sector);
    const all = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    return size === undefined ? all : all.subarray(0, size);
  };
  const dir = readChain(dirStart);
  type Entry = { name: string; type: number; left: number; right: number; child: number; start: number; size: number };
  const entries: Entry[] = [];
  for (let o = 0; o + 128 <= dir.length && entries.length < LIMIT.streams; o += 128) {
    const nameLen = Math.min(u16(dir, o + 64), 64);
    let name = "";
    for (let i = 0; i + 1 < nameLen - 1; i += 2) name += String.fromCharCode(u16(dir, o + i));
    entries.push({ name, type: dir[o + 66], left: u32(dir, o + 68), right: u32(dir, o + 72), child: u32(dir, o + 76), start: u32(dir, o + 116), size: u32(dir, o + 120) });
  }
  const root = entries[0];
  if (!root || root.type !== 5) throw new VbaUnreadable("No root entry.");
  const miniStream = readChain(root.start, root.size);
  const miniFat: number[] = [];
  if (nMiniFat && miniFatStart !== ENDOFCHAIN) { const mf = readChain(miniFatStart); for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(u32(mf, i)); }
  const readMini = (start: number, size: number) => {
    const out = new Uint8Array(size);
    let o = 0;
    for (const n of chain(start, miniFat)) { const p = miniStream.subarray(n * ms, n * ms + ms); out.set(p.subarray(0, Math.min(ms, size - o)), o); o += ms; if (o >= size) break; }
    return out;
  };
  const streams = new Map<string, Uint8Array>();
  const visited = new Set<number>();
  let read = 0; // entries may share sectors, so the total is bounded as well as each stream
  const walk = (i: number, prefix: string) => {
    if (i === FREESECT || i >= entries.length || visited.has(i)) return;
    visited.add(i);
    const e = entries[i];
    walk(e.left, prefix); walk(e.right, prefix);
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.type === 2) {
      if (e.size > LIMIT.bytes) throw new VbaUnreadable("A stream is larger than allowed.");
      if ((read += e.size) > LIMIT.read) throw new VbaUnreadable("The macro project's streams add up to more than allowed.");
      streams.set(path, e.size < miniCutoff ? readMini(e.start, e.size) : readChain(e.start, e.size));
    } else if (e.type === 1) walk(e.child, path);
  };
  walk(root.child, "");
  return streams;
}

/** [MS-OVBA] 2.4.1.3.1 decompression of a CompressedContainer. */
export function decompress(c: Uint8Array): Uint8Array {
  if (c[0] !== 1) throw new VbaUnreadable("Not a compressed VBA container.");
  const out: number[] = [];
  let p = 1;
  while (p < c.length) {
    const header = u16(c, p);
    const size = (header & 0x0fff) + 3;
    const compressed = (header & 0x8000) !== 0;
    const end = Math.min(p + size, c.length);
    const chunkStart = out.length;
    p += 2;
    if (!compressed) {
      for (let i = 0; i < 4096 && p < end; i++) out.push(c[p++]);
    } else {
      while (p < end) {
        const flags = c[p++];
        for (let bit = 0; bit < 8 && p < end; bit++) {
          if ((flags & (1 << bit)) === 0) out.push(c[p++]);
          else {
            const token = u16(c, p); p += 2;
            const diff = out.length - chunkStart;
            let bitCount = 4;
            while ((1 << bitCount) < diff) bitCount++;
            bitCount = Math.max(bitCount, 4);
            const lengthMask = 0xffff >> bitCount;
            const length = (token & lengthMask) + 3;
            const offset = ((token & ~lengthMask & 0xffff) >> (16 - bitCount)) + 1;
            if (offset > out.length - chunkStart) throw new VbaUnreadable("A copy token points before its chunk.");
            for (let i = 0; i < length; i++) out.push(out[out.length - offset]);
          }
        }
      }
    }
    if (out.length > LIMIT.decompressed) throw new VbaUnreadable("Decompressed macro source is larger than allowed.");
    p = end;
  }
  return Uint8Array.from(out);
}

export interface VbaModule { name: string; stream: string; type: "procedural" | "document" | "class"; source: string }
export interface VbaProject { codePage: number; modules: VbaModule[] }

function decode(bytes: Uint8Array, codePage: number): string {
  const label = codePage === 65001 ? "utf-8" : codePage === 10000 ? "macintosh" : codePage === 1252 || codePage === 0 ? "windows-1252" : `windows-${codePage}`;
  try { return new TextDecoder(label).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/** The modules of a vbaProject.bin and their source, as text. */
export function readVbaProject(bin: Uint8Array): VbaProject {
  const streams = readCfb(bin);
  const find = (name: string) => { for (const [k, v] of streams) if (k.toLowerCase() === name.toLowerCase()) return { k, v }; return undefined; };
  const dirStream = find("VBA/dir");
  if (!dirStream) throw new VbaUnreadable("The macro project has no VBA/dir stream.");
  const d = decompress(dirStream.v);
  let codePage = 1252;
  const modules: { name?: string; stream?: string; offset?: number; type?: VbaModule["type"] }[] = [];
  let cur: (typeof modules)[number] | undefined;
  let p = 0;
  while (p + 6 <= d.length) {
    const id = u16(d, p);
    let size = u32(d, p + 2);
    if (id === 0x0009) size = 6; // PROJECTVERSION: its size field says 4, its data is 6 bytes ([MS-OVBA] 2.3.4.2.1.11)
    const data = d.subarray(p + 6, p + 6 + size);
    p += 6 + size;
    if (id === 0x0003 && size >= 2) codePage = u16(data, 0);
    else if (id === 0x0019) { cur = { name: decode(data, codePage) }; modules.push(cur); if (modules.length > LIMIT.modules) throw new VbaUnreadable("Too many modules."); }
    else if (id === 0x001a && cur) cur.stream = decode(data, codePage);
    else if (id === 0x0032 && cur && size) cur.stream = new TextDecoder("utf-16le").decode(data); // the same name, in Unicode
    else if (id === 0x0031 && cur && size >= 4) cur.offset = u32(data, 0);
    else if (id === 0x0021 && cur) cur.type = "procedural";
    else if (id === 0x0022 && cur) cur.type = "document";
    else if (id === 0x0010) break; // dir stream terminator
  }
  const out: VbaModule[] = [];
  let total = 0;
  for (const m of modules) {
    // A module that cannot be read may hold anything, so the project is not reported as read without it.
    const s = m.stream ? find(`VBA/${m.stream}`) : undefined;
    if (!m.name || !m.stream || m.offset === undefined || !s) throw new VbaUnreadable(`The source of module ${m.name ?? "(unnamed)"} is missing.`);
    const raw = decompress(s.v.subarray(m.offset));
    if ((total += raw.length) > LIMIT.decompressed) throw new VbaUnreadable("The macro source adds up to more than allowed.");
    const source = decode(raw, codePage).replace(/\r\n?/g, "\n");
    const predeclared = /Attribute VB_PredeclaredId = True/i.test(source);
    out.push({ name: m.name, stream: m.stream, type: m.type === "procedural" ? "procedural" : predeclared && /VB_Base = "0\{000208/i.test(source) ? "document" : "class", source });
  }
  return { codePage, modules: out };
}
