'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  parseIco, parsePe, parseResources, computeChecksum,
} = require('../scripts/embed-icon.cjs');

const ROOT = path.join(__dirname, '..');
const ICO = path.join(ROOT, 'assets', 'agpatch.ico');
const EXE = path.join(ROOT, 'agpatch.exe');

test('icon file: multi-size .ico with PNG images', () => {
  const images = parseIco(fs.readFileSync(ICO));
  assert.deepEqual(images.map((i) => i.width), [16, 24, 32, 48, 64, 128, 256]);
  for (const img of images) {
    assert.equal(img.width, img.height);
    assert.equal(img.bitCount, 32);
    assert.deepEqual([...img.data.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
});

test('agpatch.exe carries the application icon and keeps other resources', { skip: !fs.existsSync(EXE) }, () => {
  const ico = parseIco(fs.readFileSync(ICO));
  const buf = fs.readFileSync(EXE);
  const pe = parsePe(buf);
  const resources = parseResources(buf, pe);

  const icons = resources.filter((r) => !r.type.named && r.type.value === 3);
  const groups = resources.filter((r) => !r.type.named && r.type.value === 14);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name.value, 1);
  assert.equal(icons.length, ico.length);

  for (let i = 0; i < ico.length; i++) {
    const res = icons.find((r) => r.name.value === i + 1);
    assert.ok(res, `missing RT_ICON ${i + 1}`);
    assert.equal(res.lang.value, 0x0409);
    assert.equal(Buffer.compare(res.data, ico[i].data), 0);
  }

  const group = groups[0].data;
  assert.equal(group.readUInt16LE(0), 0);
  assert.equal(group.readUInt16LE(2), 1);
  assert.equal(group.readUInt16LE(4), ico.length);
  for (let i = 0; i < ico.length; i++) {
    const o = 6 + i * 14;
    assert.equal(group[o], ico[i].width === 256 ? 0 : ico[i].width);
    assert.equal(group[o + 1], ico[i].height === 256 ? 0 : ico[i].height);
    assert.equal(group.readUInt32LE(o + 8), ico[i].data.length);
    assert.equal(group.readUInt16LE(o + 12), i + 1);
  }

  // The Node.js SEA blob and the manifest/version resources must survive.
  const sea = resources.find((r) => !r.type.named && r.type.value === 10 && r.name.named && r.name.value === 'NODE_SEA_BLOB');
  assert.ok(sea && sea.data.length > 0, 'NODE_SEA_BLOB is missing');
  assert.ok(resources.some((r) => !r.type.named && r.type.value === 24));
  assert.ok(resources.some((r) => !r.type.named && r.type.value === 16));

  assert.equal(buf.readUInt32LE(pe.checksumOff), computeChecksum(buf, pe.checksumOff));
});
