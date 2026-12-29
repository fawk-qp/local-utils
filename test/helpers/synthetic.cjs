'use strict';

/**
 * Builders for tiny synthetic PE / ELF / Mach-O files that contain a real
 * Go 1.20+ pclntab structure and arbitrary named function bodies. Used by
 * tests to exercise the symbol parser and every gate without needing real
 * multi-hundred-megabyte binaries for each architecture.
 */

const align = (n, a) => Math.ceil(n / a) * a;

function putU64(buf, off, value) {
  buf.writeBigUInt64LE(BigInt(value), off);
}

function buildPclntab(functions, entries, textSize) {
  const n = functions.length;
  const names = [];
  const nameOffsets = [];
  let namesLen = 0;
  for (const fn of functions) {
    const raw = Buffer.from(fn.name, 'utf8');
    nameOffsets.push(namesLen);
    names.push(raw, Buffer.from([0]));
    namesLen += raw.length + 1;
  }
  const fnOff = 72;
  const pcOff = align(fnOff + namesLen, 8);
  const functabLen = (n + 1) * 8;
  const funcsOff = functabLen; // relative to functab
  const total = pcOff + functabLen + n * 8 + 16;
  const m = Buffer.alloc(total, 0);

  // pcHeader (64-bit): magic, pad1, pad2, minLC, ptrSize, nfunc, nfiles,
  // textStart, funcnameOffset, cuOffset, filetabOffset, pctabOffset, pclnOffset
  Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00, 0x01, 0x08]).copy(m, 0);
  putU64(m, 8, n);
  putU64(m, 16, 0);
  putU64(m, 24, 0); // textStart
  putU64(m, 32, fnOff);
  putU64(m, 40, 0);
  putU64(m, 48, 0);
  putU64(m, 56, 0);
  putU64(m, 64, pcOff);

  const namesBase = fnOff;
  let pos = namesBase;
  for (const chunk of names) {
    chunk.copy(m, pos);
    pos += chunk.length;
  }

  const functab = pcOff;
  for (let i = 0; i <= n; i++) {
    const entryOff = i < n ? entries[i] : textSize;
    m.writeUInt32LE(entryOff, functab + i * 8);
    m.writeUInt32LE(i < n ? funcsOff + i * 8 : 0, functab + i * 8 + 4);
  }
  for (let i = 0; i < n; i++) {
    const fo = functab + funcsOff + i * 8;
    m.writeUInt32LE(entries[i], fo);
    m.writeInt32LE(nameOffsets[i], fo + 4);
  }
  return m;
}

function layoutText(functions) {
  let cursor = 0x10;
  const entries = [];
  for (const fn of functions) {
    cursor = align(cursor, 16);
    entries.push(cursor);
    cursor += fn.body.length;
  }
  const textSize = align(cursor, 16) + 16;
  const text = Buffer.alloc(textSize, 0xcc);
  functions.forEach((fn, i) => fn.body.copy(text, entries[i]));
  return { text, entries, textSize };
}

function writeSectionHeader(buf, off, name, vsize, vaddr, rawSize, rawPtr, chars) {
  buf.write(name.padEnd(8, '\0').slice(0, 8), off, 'latin1');
  buf.writeUInt32LE(vsize, off + 8);
  buf.writeUInt32LE(vaddr, off + 12);
  buf.writeUInt32LE(rawSize, off + 16);
  buf.writeUInt32LE(rawPtr, off + 20);
  buf.writeUInt32LE(chars, off + 36);
}

function buildPE(text, data, arch) {
  const peOff = 0x80;
  const optSize = 0xf0;
  const secTable = peOff + 24 + optSize;
  const rawTextPtr = 0x400;
  const rawTextSize = align(text.length, 0x200);
  const rawDataPtr = rawTextPtr + rawTextSize;
  const rawDataSize = align(data.length, 0x200);
  const buf = Buffer.alloc(rawDataPtr + rawDataSize, 0);

  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(peOff, 0x3c);
  buf.write('PE\0\0', peOff, 'latin1');
  buf.writeUInt16LE(arch === 'arm64' ? 0xaa64 : 0x8664, peOff + 4);
  buf.writeUInt16LE(2, peOff + 6);
  buf.writeUInt16LE(optSize, peOff + 20);
  buf.writeUInt16LE(0x20b, peOff + 24);
  writeSectionHeader(buf, secTable, '.text', text.length, 0x1000, rawTextSize, rawTextPtr, 0x60000020);
  writeSectionHeader(buf, secTable + 40, '.rdata', data.length, 0x10000, rawDataSize, rawDataPtr, 0x40000040);
  text.copy(buf, rawTextPtr);
  data.copy(buf, rawDataPtr);
  return buf;
}

function buildELF(text, data, arch) {
  const textOff = 0x200;
  const dataOff = align(textOff + text.length, 16);
  const strBlob = Buffer.from('\0.text\0.rdata\0.shstrtab\0', 'latin1');
  const strOff = align(dataOff + data.length, 16);
  const shoff = align(strOff + strBlob.length, 8);
  const buf = Buffer.alloc(shoff + 4 * 64, 0);

  // ELF64 header
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(buf, 0);
  buf.writeUInt16LE(2, 16); // ET_EXEC
  buf.writeUInt16LE(arch === 'arm64' ? 0xb7 : 0x3e, 18);
  buf.writeUInt32LE(1, 20);
  putU64(buf, 0x28, shoff);
  buf.writeUInt16LE(64, 0x34);
  buf.writeUInt16LE(64, 0x3a);
  buf.writeUInt16LE(4, 0x3c);
  buf.writeUInt16LE(3, 0x3e);

  text.copy(buf, textOff);
  data.copy(buf, dataOff);
  strBlob.copy(buf, strOff);

  const sec = (i, nameOff, type, flags, addr, off, size) => {
    const o = shoff + i * 64;
    buf.writeUInt32LE(nameOff, o);
    buf.writeUInt32LE(type, o + 4);
    putU64(buf, o + 8, flags);
    putU64(buf, o + 16, addr);
    putU64(buf, o + 24, off);
    putU64(buf, o + 32, size);
    putU64(buf, o + 48, 16);
  };
  sec(1, 1, 1, 0x6, 0x401000, textOff, text.length);
  sec(2, 7, 1, 0x2, 0x402000, dataOff, data.length);
  sec(3, 14, 3, 0, 0, strOff, strBlob.length);
  return buf;
}

function buildMachO(text, data, arch) {
  const textOff = 0x200;
  const dataOff = align(textOff + text.length, 16);
  const buf = Buffer.alloc(dataOff + data.length, 0);

  buf.writeUInt32LE(0xfeedfacf, 0);
  buf.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
  buf.writeUInt32LE(2, 12);
  buf.writeUInt32LE(1, 16); // ncmds
  buf.writeUInt32LE(152, 20); // sizeofcmds

  const cmd = 32;
  buf.writeUInt32LE(0x19, cmd); // LC_SEGMENT_64
  buf.writeUInt32LE(152, cmd + 4);
  buf.write('__TEXT', cmd + 8, 'latin1');
  putU64(buf, cmd + 24, 0x100000000); // vmaddr
  putU64(buf, cmd + 32, align(text.length + data.length, 0x1000)); // vmsize
  putU64(buf, cmd + 40, textOff); // fileoff
  putU64(buf, cmd + 48, text.length); // filesize
  buf.writeUInt32LE(5, cmd + 60); // VM_PROT_READ | VM_PROT_EXECUTE
  buf.writeUInt32LE(1, cmd + 64); // nsects

  const so = cmd + 72;
  buf.write('__text', so, 'latin1');
  buf.write('__TEXT', so + 16, 'latin1');
  putU64(buf, so + 32, 0x100000000);
  putU64(buf, so + 40, text.length);
  buf.writeUInt32LE(textOff, so + 48);

  text.copy(buf, textOff);
  data.copy(buf, dataOff);
  return buf;
}

/**
 * Build a synthetic Go binary.
 * @param {{format?: 'pe'|'elf'|'macho', arch?: 'x64'|'arm64', functions: Array<{name: string, body: Buffer}>}} opts
 */
function buildGoBinary({ format = 'pe', arch = 'x64', functions, minFunctions = 1000 }) {
  // Real Go binaries have hundreds of thousands of functions and the parser
  // rejects tiny tables as false positives, so pad with harmless filler
  // symbols after the caller-provided ones.
  const all = functions.slice();
  for (let i = all.length; i < minFunctions; i++) {
    all.push({ name: `main.filler${String(i).padStart(4, '0')}`, body: Buffer.alloc(16, 0xcc) });
  }
  const { text, entries, textSize } = layoutText(all);
  const data = buildPclntab(all, entries, textSize);
  if (format === 'pe') return buildPE(text, data, arch);
  if (format === 'elf') return buildELF(text, data, arch);
  if (format === 'macho') return buildMachO(text, data, arch);
  throw new Error(`unknown format: ${format}`);
}

module.exports = { buildGoBinary, buildPclntab, layoutText, align };
