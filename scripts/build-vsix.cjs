#!/usr/bin/env node
'use strict';

/**
 * Build the Antigravity Clean Patch VSIX with zero dependencies.
 *
 * 1. Syncs the pure-JS CLI (bin/ and lib/) into extension/agpatch/.
 * 2. Generates extension.vsixmanifest and [Content_Types].xml.
 * 3. Packs everything into a ZIP archive (the VSIX format) using only zlib.
 *
 * Usage: node scripts/build-vsix.cjs [--out <file.vsix>]
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const DIST = path.join(ROOT, 'dist');

// ---------------------------------------------------------------------------
// ZIP writer (stored/deflated entries, fixed timestamp, no ZIP64)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01

function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    if (name.includes('\\')) throw new Error(`zip entry must use forward slashes: ${name}`);
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0, 8); // flags
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra length
    cd.writeUInt16LE(0, 32); // comment length
    cd.writeUInt16LE(0, 34); // disk number
    cd.writeUInt16LE(0, 36); // internal attributes
    cd.writeUInt32LE(0, 38); // external attributes
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// ---------------------------------------------------------------------------
// VSIX contents
// ---------------------------------------------------------------------------

function xmlEscape(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function syncCliSources() {
  const destRoot = path.join(EXT, 'agpatch');
  fs.rmSync(destRoot, { recursive: true, force: true });
  const copied = [];
  for (const rel of ['bin/agpatch.cjs', ...fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.cjs')).sort().map((f) => `lib/${f}`)]) {
    const src = path.join(ROOT, rel);
    const dst = path.join(destRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copied.push(`extension/agpatch/${rel}`);
  }
  return copied;
}

function buildManifest(pkg) {
  const engine = pkg.engines && pkg.engines.vscode ? pkg.engines.vscode : '^1.85.0';
  return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xmlEscape(pkg.name)}" Version="${xmlEscape(pkg.version)}" Publisher="${xmlEscape(pkg.publisher)}" />
    <DisplayName>${xmlEscape(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xmlEscape(pkg.description)}</Description>
    <Tags>${xmlEscape((pkg.keywords || []).join(','))}</Tags>
    <Categories>${xmlEscape((pkg.categories || []).join(','))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xmlEscape(engine)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.EnabledApiProposals" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/readme.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/changelog.md" Addressable="true" />
  </Assets>
</PackageManifest>
`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".cjs" ContentType="application/javascript"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".json" ContentType="application/json"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
`;

function readEntry(rel) {
  return { name: rel, data: fs.readFileSync(path.join(EXT, '..', rel)) };
}

function extEntry(rel) {
  return { name: rel, data: fs.readFileSync(path.join(EXT, rel.slice('extension/'.length))) };
}

function build() {
  const argv = process.argv.slice(2);
  let outFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') outFile = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(EXT, 'package.json'), 'utf8'));
  if (!pkg.name || !pkg.version || !pkg.publisher || !pkg.main) {
    throw new Error('extension/package.json is missing name/version/publisher/main');
  }

  const cliEntries = syncCliSources();
  const entries = [
    { name: 'extension.vsixmanifest', data: Buffer.from(buildManifest(pkg), 'utf8') },
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES, 'utf8') },
    extEntry('extension/package.json'),
    extEntry('extension/readme.md'),
    extEntry('extension/changelog.md'),
  ];
  const outDir = path.join(EXT, 'out');
  for (const f of fs.readdirSync(outDir).filter((n) => n.endsWith('.js')).sort()) {
    entries.push(extEntry(`extension/out/${f}`));
  }
  for (const name of cliEntries) entries.push(readEntry(name));

  // No native binaries and no unexpected entry types may slip into the VSIX.
  for (const e of entries) {
    if (!/\.(cjs|js|json|md|xml|vsixmanifest)$/.test(e.name) && e.name !== 'extension.vsixmanifest') {
      throw new Error(`unexpected file type in VSIX: ${e.name}`);
    }
  }

  const zip = makeZip(entries);
  const target = path.resolve(outFile || path.join(DIST, `${pkg.name}-${pkg.version}.vsix`));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, zip);

  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  console.log(`built ${target}`);
  console.log(`  ${entries.length} files, ${zip.length} bytes, sha256 ${sha}`);
  for (const e of entries) console.log(`  ${String(e.data.length).padStart(7)}  ${e.name}`);
  return { target, entries, zip, sha256: sha };
}

if (require.main === module) {
  try {
    build();
  } catch (err) {
    console.error(`build-vsix: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { makeZip, crc32, buildManifest, syncCliSources, build };
