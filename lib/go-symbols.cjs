'use strict';

/**
 * Minimal PE/ELF/Mach-O inspector and Go pclntab (Go 1.20+ / 1.18+ format)
 * reader. It deliberately uses only Buffer methods and plain arithmetic so
 * the project stays dependency-free.
 */

const PCLN_PREFIX = Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00]);

function readU64(buf, off) {
  const value = buf.readBigUInt64LE(off);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('64-bit value is too large');
  }
  return Number(value);
}

function readCString(buf, off, maxLen = 64) {
  if (off < 0 || off >= buf.length) return '';
  const end = Math.min(buf.length, off + maxLen);
  let i = off;
  while (i < end && buf[i] !== 0) i++;
  return buf.toString('utf8', off, i);
}

function parsePE(buf) {
  if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) return null;
  const pe = buf.readUInt32LE(0x3c);
  if (pe + 24 > buf.length || buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;

  const machine = buf.readUInt16LE(pe + 4);
  const nsec = buf.readUInt16LE(pe + 6);
  const optSize = buf.readUInt16LE(pe + 20);
  const opt = pe + 24;
  if (opt + optSize > buf.length || optSize < 64) return null;

  const magic = buf.readUInt16LE(opt);
  if (magic !== 0x20b && magic !== 0x10b) return null;

  const arch = machine === 0x8664 ? 'x64'
    : machine === 0xaa64 ? 'arm64'
      : machine === 0x14c ? 'x86' : `pe-0x${machine.toString(16)}`;

  const sec = opt + optSize;
  if (sec + nsec * 40 > buf.length) return null;

  const execRanges = [];
  let textFoff = 0;
  let textSize = 0;
  for (let i = 0; i < nsec; i++) {
    const o = sec + i * 40;
    const name = readCString(buf, o, 12);
    const vsize = buf.readUInt32LE(o + 8);
    const vaddr = buf.readUInt32LE(o + 12);
    const rawSize = buf.readUInt32LE(o + 16);
    const rawPtr = buf.readUInt32LE(o + 20);
    const chars = buf.readUInt32LE(o + 36);
    if (rawSize === 0 || rawPtr + rawSize > buf.length) continue;
    if (chars & 0x20000000) {
      execRanges.push({ foff: rawPtr, size: rawSize, vaddr, vsize });
    }
    if (!textFoff && (name === '.text' || name.startsWith('.text'))) {
      textFoff = rawPtr;
      textSize = Math.min(rawSize, buf.length - rawPtr);
    }
  }
  if (!textFoff && execRanges.length > 0) {
    const first = execRanges[0];
    textFoff = first.foff;
    textSize = first.size;
  }
  if (!textFoff || !textSize) return null;
  return { format: 'PE', arch, textFoff, textSize, execRanges };
}

function parseELF(buf) {
  if (buf.length < 0x40 || buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) return null;
  const cls = buf[4];
  const data = buf[5];
  if (cls !== 2 || data !== 1) return null; // 64-bit little-endian only

  const machine = buf.readUInt16LE(18);
  const arch = machine === 0x3e ? 'x64'
    : machine === 0xb7 ? 'arm64'
      : `elf-0x${machine.toString(16)}`;

  const execRanges = [];
  let textFoff = 0;
  let textSize = 0;

  // Section headers.
  const shoff = readU64(buf, 0x28);
  const shentsize = buf.readUInt16LE(0x3a);
  const shnum = buf.readUInt16LE(0x3c);
  const shstrndx = buf.readUInt16LE(0x3e);
  if (shoff && shnum && shentsize >= 64 && shoff + shnum * shentsize <= buf.length) {
    const strBase = shstrndx < shnum ? shoff + shstrndx * shentsize : 0;
    const strOff = strBase ? readU64(buf, strBase + 0x18) : 0;
    const strSize = strBase ? readU64(buf, strBase + 0x20) : 0;
    for (let i = 0; i < shnum; i++) {
      const o = shoff + i * shentsize;
      const nameOff = buf.readUInt32LE(o);
      const type = buf.readUInt32LE(o + 4);
      const flags = readU64(buf, o + 8);
      const addr = readU64(buf, o + 0x10);
      const off = readU64(buf, o + 0x18);
      const size = readU64(buf, o + 0x20);
      if (type === 8 || size === 0 || off + size > buf.length) continue; // SHT_NOBITS
      const name = strOff && nameOff < strSize ? readCString(buf, strOff + nameOff, 64) : '';
      if (flags & 0x4) execRanges.push({ foff: off, size, vaddr: addr, vsize: size });
      if (!textFoff && (name === '.text' || (flags & 0x4 && type === 1))) {
        textFoff = off;
        textSize = size;
      }
    }
  }

  // Program headers fallback (stripped section table / unusual layouts).
  if (!textFoff) {
    const phoff = readU64(buf, 0x20);
    const phentsize = buf.readUInt16LE(0x36);
    const phnum = buf.readUInt16LE(0x38);
    if (phoff && phnum && phentsize >= 56 && phoff + phnum * phentsize <= buf.length) {
      for (let i = 0; i < phnum; i++) {
        const o = phoff + i * phentsize;
        if (buf.readUInt32LE(o) !== 1) continue; // PT_LOAD
        const flags = buf.readUInt32LE(o + 4);
        const off = readU64(buf, o + 8);
        const vaddr = readU64(buf, o + 0x10);
        const filesz = readU64(buf, o + 0x20);
        if (filesz && off + filesz <= buf.length && (flags & 1)) {
          execRanges.push({ foff: off, size: filesz, vaddr, vsize: filesz });
          if (!textFoff) { textFoff = off; textSize = filesz; }
        }
      }
    }
  }

  if (!textFoff || !textSize) return null;
  return { format: 'ELF', arch, textFoff, textSize, execRanges };
}

function parseMachO(buf) {
  if (buf.length < 32) return null;
  if (buf.readUInt32LE(0) !== 0xfeedfacf) return null; // MH_MAGIC_64 little-endian
  const cputype = buf.readUInt32LE(4);
  const arch = cputype === 0x01000007 ? 'x64'
    : cputype === 0x0100000c ? 'arm64'
      : `macho-0x${cputype.toString(16)}`;
  const ncmds = buf.readUInt32LE(16);
  if (!ncmds || ncmds > 8192) return null;

  let off = 32;
  let textFoff = 0;
  let textSize = 0;
  let textSegFoff = 0;
  let textSegSize = 0;
  const execRanges = [];
  for (let i = 0; i < ncmds; i++) {
    if (off + 8 > buf.length) break;
    const cmd = buf.readUInt32LE(off);
    const size = buf.readUInt32LE(off + 4);
    if (size < 8 || off + size > buf.length) return null;
    if (cmd === 0x19 && size >= 72) { // LC_SEGMENT_64
      const segname = readCString(buf, off + 8, 16);
      const vmaddr = readU64(buf, off + 24);
      const vmsize = readU64(buf, off + 32);
      const fileoff = readU64(buf, off + 40);
      const filesize = readU64(buf, off + 48);
      const initprot = buf.readUInt32LE(off + 60);
      const nsects = buf.readUInt32LE(off + 64);
      if (filesize && fileoff + filesize <= buf.length) {
        if (initprot & 4) execRanges.push({ foff: fileoff, size: filesize, vaddr: vmaddr, vsize: vmsize });
        if (segname === '__TEXT') { textSegFoff = fileoff; textSegSize = filesize; }
      }
      const secStart = off + 72;
      for (let s = 0; s < nsects && secStart + (s + 1) * 80 <= off + size; s++) {
        const so = secStart + s * 80;
        const sectname = readCString(buf, so, 16);
        const secSize = readU64(buf, so + 40);
        const secOff = buf.readUInt32LE(so + 48);
        if (sectname === '__text' && secSize && secOff + secSize <= buf.length) {
          textFoff = secOff;
          textSize = secSize;
        }
      }
    }
    off += size;
  }
  if (!textFoff && textSegFoff && textSegSize) {
    textFoff = textSegFoff;
    textSize = textSegSize;
  }
  if (!textFoff || !textSize) return null;
  return { format: 'Mach-O', arch, textFoff, textSize, execRanges };
}

function parseContainer(buf) {
  if (!buf || buf.length < 64) return null;
  const magic = buf.readUInt32LE(0);
  if (buf[0] === 0x4d && buf[1] === 0x5a) return parsePE(buf);
  if (magic === 0x464c457f) return parseELF(buf);
  if (magic === 0xfeedfacf) return parseMachO(buf);
  return null;
}

function isInsideRanges(off, ranges) {
  for (const r of ranges) {
    if (off >= r.foff && off < r.foff + r.size) return true;
  }
  return false;
}

function probeName(buf, functab, i, namebase) {
  const entry = functab + i * 8;
  if (entry + 8 > buf.length) return '';
  const funcoff = buf.readUInt32LE(entry + 4);
  if (funcoff === 0) return '';
  const func = functab + funcoff;
  if (func + 8 > buf.length) return '';
  const nameoff = buf.readInt32LE(func + 4);
  const start = namebase + nameoff;
  if (start < 0 || start >= buf.length) return '';
  const end = buf.indexOf(0, start);
  if (end < 0 || end === start || end - start > 4096) return '';
  return buf.toString('utf8', start, end);
}

function validatePclntab(buf, m, container) {
  if (m + 72 > buf.length) return null;
  const minLC = buf[m + 6];
  const ptrSize = buf[m + 7];
  if (ptrSize !== 8 || (minLC !== 1 && minLC !== 2 && minLC !== 4)) return null;

  const nfunc = readU64(buf, m + 8);
  if (nfunc < 1000 || nfunc > 2000000) return null;
  const textStart = readU64(buf, m + 24);
  const fnOff = readU64(buf, m + 32);
  const pcOff = readU64(buf, m + 64);
  if (!(fnOff > 0 && pcOff > fnOff)) return null;
  if (fnOff >= buf.length - m || pcOff >= buf.length - m) return null;

  const functab = m + pcOff;
  const namebase = m + fnOff;
  if (functab + nfunc * 8 > buf.length) return null;

  // Function offsets are relative to runtime.text, which lives at the start
  // of the executable text section. textStart is usually zero in Go >= 1.20.
  if (!container) return null;
  if (textStart >= container.textSize) return null;
  const base = container.textFoff + textStart;
  const limit = container.textSize - textStart;

  let prev = -1;
  for (let i = 0; i < nfunc; i++) {
    const cur = buf.readUInt32LE(functab + i * 8);
    if (cur < prev || cur >= limit) return null;
    prev = cur;
  }

  // Sample names from the beginning, middle, and end of the table.
  const probes = Math.min(nfunc, 17);
  for (let k = 0; k < probes; k++) {
    const i = Math.floor((nfunc - 1) * k / Math.max(1, probes - 1));
    const name = probeName(buf, functab, i, namebase);
    if (!name) return null;
  }

  return { nfunc, functab, namebase, base, limit };
}

function findPclntab(buf, container) {
  const ranges = [];
  if (container) {
    if (container.textFoff > 0) ranges.push([0, container.textFoff]);
    const after = container.textFoff + container.textSize;
    if (after < buf.length) ranges.push([after, buf.length]);
  } else {
    ranges.push([0, buf.length]);
  }

  for (const [r0, r1] of ranges) {
    let pos = r0;
    while (pos < r1) {
      const hit = buf.indexOf(PCLN_PREFIX, pos);
      if (hit < 0 || hit >= r1) break;
      pos = hit + 1;
      if (hit + 8 > buf.length) continue;
      if (buf[hit + 7] !== 8) continue;
      const info = validatePclntab(buf, hit, container);
      if (info) return { pclnOff: hit, ...info };
    }
  }
  return null;
}

function isGoSymbolBoundary(name, suffix) {
  if (!name.endsWith(suffix)) return false;
  const i = name.length - suffix.length;
  if (i === 0) return true;
  return name[i - 1] === '/';
}

class GoSymbols {
  constructor(buf, container) {
    this.buf = buf;
    this.container = container;
    this.info = findPclntab(buf, container);
    this.ok = Boolean(this.info);
    this._cache = new Map();
    this._index = null;
  }

  get nfunc() {
    return this.info ? this.info.nfunc : 0;
  }

  nameAt(i) {
    if (!this.info || i < 0 || i >= this.info.nfunc) return '';
    return probeName(this.buf, this.info.functab, i, this.info.namebase);
  }

  entryAt(i) {
    return this.buf.readUInt32LE(this.info.functab + i * 8);
  }

  bodyAt(i) {
    if (!this.info || i < 0 || i >= this.info.nfunc) return null;
    const start = this.info.base + this.entryAt(i);
    const end = i + 1 < this.info.nfunc
      ? this.info.base + this.entryAt(i + 1)
      : this.container.textFoff + this.container.textSize;
    if (end <= start || start < 0 || end > this.buf.length) return null;
    return { start, end, size: end - start, body: this.buf.subarray(start, end) };
  }

  /**
   * Run a callback for every function name without retaining all names.
   * Used once to build a small index of names we know how to patch.
   */
  indexBySuffixes(suffixes) {
    const key = suffixes.join('\0');
    if (this._index && this._index.key === key) return this._index.map;
    const map = new Map();
    for (const s of suffixes) map.set(s, []);
    if (this.ok) {
      for (let i = 0; i < this.info.nfunc; i++) {
        const name = this.nameAt(i);
        if (!name) continue;
        for (const s of suffixes) {
          if (isGoSymbolBoundary(name, s)) {
            map.get(s).push(i);
            break;
          }
        }
      }
    }
    this._index = { key, map };
    return map;
  }

  lookup(suffix) {
    if (this._cache.has(suffix)) return this._cache.get(suffix);
    const map = this.indexBySuffixes(Array.from(this._cache.keys()).concat(suffix));
    // indexBySuffixes rebuilt with all previous suffixes + this one; cache is
    // updated lazily below for every indexed key.
    for (const [k, list] of map) this._cache.set(k, list);
    return this._cache.get(suffix);
  }

  functionsNamed(suffix) {
    if (!this.ok) return [];
    if (!this._cache.has(suffix)) {
      const suffixes = Array.from(this._cache.keys());
      suffixes.push(suffix);
      const map = this.indexBySuffixes(suffixes);
      for (const [k, list] of map) this._cache.set(k, list);
    }
    return (this._cache.get(suffix) || []).map((i) => {
      const fn = this.bodyAt(i);
      return fn ? { index: i, name: this.nameAt(i), ...fn } : null;
    }).filter(Boolean);
  }
}

module.exports = {
  parseContainer,
  GoSymbols,
  readU64,
  isInsideRanges,
};
