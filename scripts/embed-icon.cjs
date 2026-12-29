#!/usr/bin/env node
'use strict';

/**
 * Dependency-free Windows icon embedding.
 *
 * Reads a multi-size .ico file and replaces the RT_GROUP_ICON / RT_ICON
 * resources of a PE executable in place. All other resources (manifest,
 * version info, Node.js SEA blob) are preserved; the resource section keeps
 * its original size and the PE checksum is recomputed.
 *
 * Usage: node scripts/embed-icon.cjs <file.exe> <icon.ico>
 */

const fs = require('fs');

const RT_ICON = 3;
const RT_GROUP_ICON = 14;
const LANG_EN_US = 0x0409;

function align4(n) {
  return (n + 3) & ~3;
}

function parseIco(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 6) throw new Error('icon: file is too small');
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count === 0) throw new Error('icon: not a valid .ico file');
  const images = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if (o + 16 > buf.length) throw new Error('icon: truncated directory entry');
    const width = buf[o] === 0 ? 256 : buf[o];
    const height = buf[o + 1] === 0 ? 256 : buf[o + 1];
    const colors = buf[o + 2];
    const planes = buf.readUInt16LE(o + 4);
    const bitCount = buf.readUInt16LE(o + 6);
    const bytes = buf.readUInt32LE(o + 8);
    const offset = buf.readUInt32LE(o + 12);
    if (offset + bytes > buf.length || bytes === 0) throw new Error(`icon: entry ${i + 1} is out of range`);
    images.push({ width, height, colors, planes, bitCount, data: Buffer.from(buf.subarray(offset, offset + bytes)) });
  }
  return images;
}

function buildIconGroup(images, firstId = 1) {
  const out = Buffer.alloc(6 + images.length * 14);
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // type: icon
  out.writeUInt16LE(images.length, 4);
  images.forEach((img, i) => {
    const o = 6 + i * 14;
    out[o] = img.width >= 256 ? 0 : img.width;
    out[o + 1] = img.height >= 256 ? 0 : img.height;
    out[o + 2] = img.colors || 0;
    out[o + 3] = 0;
    out.writeUInt16LE(img.planes || 1, o + 4);
    out.writeUInt16LE(img.bitCount || 32, o + 6);
    out.writeUInt32LE(img.data.length, o + 8);
    out.writeUInt16LE(firstId + i, o + 12);
  });
  return out;
}

function parsePe(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) throw new Error('pe: missing MZ header');
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.readUInt32LE(peOff) !== 0x00004550) throw new Error('pe: missing PE signature');
  const numSections = buf.readUInt16LE(peOff + 6);
  const sizeOfOptional = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  if (optOff + sizeOfOptional > buf.length) throw new Error('pe: truncated optional header');
  const magic = buf.readUInt16LE(optOff);
  const is64 = magic === 0x20b;
  if (!is64 && magic !== 0x10b) throw new Error('pe: unsupported optional header magic');
  const dataDirOff = optOff + (is64 ? 112 : 96);
  const numRva = buf.readUInt32LE(dataDirOff - 4);
  if (numRva < 3) throw new Error('pe: no resource directory');
  const checksumOff = optOff + 64;
  const sectionOff = optOff + sizeOfOptional;
  const sections = [];
  for (let i = 0; i < numSections; i++) {
    const o = sectionOff + i * 40;
    if (o + 40 > buf.length) throw new Error('pe: truncated section table');
    sections.push({
      name: buf.toString('ascii', o, o + 8).replace(/\0+$/, ''),
      virtualSize: buf.readUInt32LE(o + 8),
      virtualAddress: buf.readUInt32LE(o + 12),
      sizeOfRawData: buf.readUInt32LE(o + 16),
      pointerToRawData: buf.readUInt32LE(o + 20),
    });
  }
  const resourceDirRva = buf.readUInt32LE(dataDirOff + 2 * 8);
  const resourceDirSize = buf.readUInt32LE(dataDirOff + 2 * 8 + 4);
  const resourceSection = sections.find((s) => resourceDirRva >= s.virtualAddress
    && resourceDirRva < s.virtualAddress + Math.max(s.virtualSize, s.sizeOfRawData));
  if (!resourceSection) throw new Error('pe: resource directory is outside all sections');
  const rootRel = resourceDirRva - resourceSection.virtualAddress;
  if (rootRel + resourceDirSize > resourceSection.sizeOfRawData) {
    throw new Error('pe: resource directory does not fit its section');
  }
  return {
    peOff, optOff, checksumOff, sections, resourceDirRva, resourceDirSize, resourceSection, rootRel,
  };
}

function rvaToOffset(pe, rva) {
  for (const s of pe.sections) {
    const span = Math.max(s.virtualSize, s.sizeOfRawData);
    if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
      const off = s.pointerToRawData + (rva - s.virtualAddress);
      if (off >= 0) return off;
    }
  }
  throw new Error(`pe: RVA 0x${rva.toString(16)} is outside all sections`);
}

function parseResources(buf, pe) {
  const sec = pe.resourceSection;
  const secFile = sec.pointerToRawData;
  const secRva = sec.virtualAddress;
  const entries = [];

  function readDir(rel, level, path) {
    if (rel + 16 > sec.sizeOfRawData) throw new Error('pe: resource directory is truncated');
    const off = secFile + rel;
    const named = buf.readUInt16LE(off + 12);
    const ids = buf.readUInt16LE(off + 14);
    const total = named + ids;
    if (rel + 16 + total * 8 > sec.sizeOfRawData) throw new Error('pe: resource directory entries are truncated');
    for (let i = 0; i < total; i++) {
      const eo = off + 16 + i * 8;
      const nameRaw = buf.readUInt32LE(eo);
      const dataRaw = buf.readUInt32LE(eo + 4);
      let name;
      if (nameRaw & 0x80000000) {
        const so = secFile + (nameRaw & 0x7fffffff);
        const len = buf.readUInt16LE(so);
        name = { named: true, value: buf.toString('utf16le', so + 2, so + 2 + len * 2) };
      } else {
        name = { named: false, value: nameRaw };
      }
      if (level === 2) {
        if (dataRaw & 0x80000000) throw new Error('pe: unexpected subdirectory at language level');
        const deo = secFile + dataRaw;
        const dataRva = buf.readUInt32LE(deo);
        const size = buf.readUInt32LE(deo + 4);
        const dataOff = rvaToOffset(pe, dataRva);
        if (dataOff + size > buf.length) throw new Error('pe: resource data is out of range');
        entries.push({
          type: path.type,
          name: path.name,
          lang: name,
          codePage: buf.readUInt32LE(deo + 8),
          reserved: buf.readUInt32LE(deo + 12),
          data: Buffer.from(buf.subarray(dataOff, dataOff + size)),
        });
      } else {
        if (!(dataRaw & 0x80000000)) throw new Error('pe: expected subdirectory in resource tree');
        readDir(dataRaw & 0x7fffffff, level + 1, { ...path, [level === 0 ? 'type' : 'name']: name });
      }
    }
  }

  readDir(pe.rootRel, 0, {});
  return entries;
}

function nameKey(n) {
  return `${n.named ? 'n' : 'i'}:${n.value}`;
}

function compareNames(a, b) {
  if (a.named !== b.named) return a.named ? -1 : 1;
  if (a.named) return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  return a.value - b.value;
}

function serializeResources(entries, sectionRva, capacity) {
  const typeMap = new Map();
  const ensure = (map, name) => {
    const k = nameKey(name);
    if (!map.has(k)) map.set(k, { name, children: new Map() });
    return map.get(k);
  };
  for (const r of entries) {
    const tm = ensure(typeMap, r.type);
    const nm = ensure(tm.children, r.name);
    const lm = ensure(nm.children, r.lang);
    lm.leaf = { codePage: r.codePage || 0, reserved: r.reserved || 0, data: r.data };
  }

  function buildDir(map, level) {
    const entriesOut = [];
    for (const item of map.values()) {
      if (level < 2) entriesOut.push({ name: item.name, dir: buildDir(item.children, level + 1) });
      else entriesOut.push({ name: item.name, leaf: item.leaf });
    }
    entriesOut.sort((a, b) => compareNames(a.name, b.name));
    return {
      entries: entriesOut,
      namedCount: entriesOut.filter((e) => e.name.named).length,
      idCount: entriesOut.filter((e) => !e.name.named).length,
      offset: 0,
    };
  }
  const root = buildDir(typeMap, 0);

  const dirs = [];
  const leaves = [];
  const namedEntries = [];
  let cursor = 0;

  function layoutDir(node) {
    node.offset = cursor;
    cursor += 16 + node.entries.length * 8;
    dirs.push(node);
    for (const e of node.entries) {
      if (e.name.named) namedEntries.push(e);
      if (e.dir) layoutDir(e.dir);
      else leaves.push(e.leaf);
    }
  }
  layoutDir(root);

  const nameOffsets = new Map();
  for (const e of namedEntries) {
    if (!nameOffsets.has(e.name.value)) {
      nameOffsets.set(e.name.value, cursor);
      cursor += 2 + Buffer.byteLength(e.name.value, 'utf16le');
    }
  }
  cursor = align4(cursor);
  for (const leaf of leaves) {
    leaf.dataEntryOffset = cursor;
    cursor += 16;
  }
  cursor = align4(cursor);
  for (const leaf of leaves) {
    cursor = align4(cursor);
    leaf.dataRva = sectionRva + cursor;
    cursor += leaf.data.length;
  }
  const total = cursor;
  if (total > capacity) {
    throw new Error(`pe: icon resources need ${total} bytes but the resource section has ${capacity}`);
  }

  const out = Buffer.alloc(total);
  for (const node of dirs) {
    const o = node.offset;
    out.writeUInt32LE(0, o);
    out.writeUInt32LE(0, o + 4);
    out.writeUInt16LE(0, o + 8);
    out.writeUInt16LE(0, o + 10);
    out.writeUInt16LE(node.namedCount, o + 12);
    out.writeUInt16LE(node.idCount, o + 14);
    node.entries.forEach((e, i) => {
      const eo = o + 16 + i * 8;
      const nameField = e.name.named ? (0x80000000 | nameOffsets.get(e.name.value)) : e.name.value;
      out.writeUInt32LE(nameField >>> 0, eo);
      const offField = e.dir ? (0x80000000 | e.dir.offset) : e.leaf.dataEntryOffset;
      out.writeUInt32LE(offField >>> 0, eo + 4);
    });
  }
  for (const [name, off] of nameOffsets) {
    out.writeUInt16LE(name.length, off);
    out.write(name, off + 2, 'utf16le');
  }
  for (const leaf of leaves) {
    const o = leaf.dataEntryOffset;
    out.writeUInt32LE(leaf.dataRva, o);
    out.writeUInt32LE(leaf.data.length, o + 4);
    out.writeUInt32LE(leaf.codePage, o + 8);
    out.writeUInt32LE(leaf.reserved, o + 12);
    leaf.data.copy(out, leaf.dataRva - sectionRva);
  }
  return out;
}

function computeChecksum(buf, checksumOff) {
  let sum = 0;
  const len = buf.length;
  for (let i = 0; i < len; i += 2) {
    if (i === checksumOff || i === checksumOff + 2) continue;
    const lo = buf[i];
    const hi = i + 1 < len ? buf[i + 1] : 0;
    sum += lo | (hi << 8);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  sum = (sum & 0xffff) + (sum >>> 16);
  return (sum + len) >>> 0;
}

function embedIcon(exePath, icoPath) {
  const buf = fs.readFileSync(exePath);
  const ico = parseIco(fs.readFileSync(icoPath));
  const pe = parsePe(buf);
  const existing = parseResources(buf, pe);
  const preserved = existing.filter((r) => !(
    (!r.type.named && r.type.value === RT_ICON)
    || (!r.type.named && r.type.value === RT_GROUP_ICON)
  ));

  const firstId = 1;
  const group = buildIconGroup(ico, firstId);
  const added = [];
  ico.forEach((img, i) => {
    added.push({
      type: { named: false, value: RT_ICON },
      name: { named: false, value: firstId + i },
      lang: { named: false, value: LANG_EN_US },
      codePage: 0,
      reserved: 0,
      data: img.data,
    });
  });
  added.push({
    type: { named: false, value: RT_GROUP_ICON },
    name: { named: false, value: 1 },
    lang: { named: false, value: LANG_EN_US },
    codePage: 0,
    reserved: 0,
    data: group,
  });

  const sec = pe.resourceSection;
  const tree = serializeResources(
    [...preserved, ...added],
    sec.virtualAddress,
    sec.sizeOfRawData - pe.rootRel,
  );
  buf.fill(0, sec.pointerToRawData, sec.pointerToRawData + sec.sizeOfRawData);
  tree.copy(buf, sec.pointerToRawData + pe.rootRel);

  const oldChecksum = buf.readUInt32LE(pe.checksumOff);
  const newChecksum = computeChecksum(buf, pe.checksumOff);
  if (oldChecksum !== 0 || newChecksum !== 0) buf.writeUInt32LE(newChecksum >>> 0, pe.checksumOff);

  const staging = `${exePath}.icon-${process.pid}`;
  fs.writeFileSync(staging, buf);
  try {
    fs.renameSync(staging, exePath);
  } catch (err) {
    try { fs.unlinkSync(staging); } catch { /* ignore */ }
    throw err;
  }
  return {
    icons: ico.length,
    groupBytes: group.length,
    resourceBytes: tree.length,
    capacity: sec.sizeOfRawData,
    checksum: newChecksum >>> 0,
  };
}

if (require.main === module) {
  try {
    const [exePath, icoPath] = process.argv.slice(2);
    if (!exePath || !icoPath) throw new Error('usage: node scripts/embed-icon.cjs <file.exe> <icon.ico>');
    const info = embedIcon(exePath, icoPath);
    console.log(`embedded ${info.icons} icon(s) into ${exePath} (${info.resourceBytes}/${info.capacity} resource bytes)`);
  } catch (err) {
    console.error(`embed-icon: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  parseIco, buildIconGroup, parsePe, parseResources, serializeResources, computeChecksum, embedIcon,
};
