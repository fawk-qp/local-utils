'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { buildGoBinary } = require('./helpers/synthetic.cjs');
const { makeTmpDir, body } = require('./helpers/common.cjs');
const { parseContainer, GoSymbols } = require('../lib/go-symbols.cjs');
const {
  analyzeBinary, patchTarget, restoreTarget, checkTarget,
} = require('../lib/binary-target.cjs');
const {
  matchX64HasValidAuth, matchX64HandleAuth, matchArmHasValidAuth, matchArmHandleAuth,
  applySitesToBuffer,
} = require('../lib/gates.cjs');
const {
  createBackup, listBackups, backupStamp, sha256,
} = require('../lib/fileops.cjs');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const X64_VALIDATE_STOCK = [0x80, 0x78, 0x08, 0x00, 0x74, 0x47];
const X64_VALIDATE_PATCHED = [0xc6, 0x40, 0x08, 0x01, 0x90, 0x90];
const UNIFIED_FIX = [0x31, 0xc0, 0xc3];
const ARM_UNIFIED_FIX = [0x00, 0x00, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6];

function x64ValidateBody(gateBytes = X64_VALIDATE_STOCK, gateOff = 0x142, extra = []) {
  const patches = [[gateOff, gateBytes], ...extra];
  return body(0x3e0, 0x90, patches);
}

function unifiedStockX64() {
  return body(0xa0, 0x90);
}

function unifiedPatchedX64() {
  return body(0xa0, 0x90, [[0, UNIFIED_FIX]]);
}

function x64HandleAuthBody(disp = 0x20) {
  const tail = Buffer.alloc(13, 0x90);
  tail[0] = 0x80; tail[1] = 0x79; tail[2] = 0x08; tail[3] = 0x00;
  tail[4] = 0x0f; tail[5] = 0x85;
  tail.writeInt32LE(disp, 6);
  tail[10] = 0x48; tail[11] = 0x89; tail[12] = 0xc8;
  return Buffer.concat([Buffer.alloc(18, 0x90), tail, Buffer.alloc(0x30, 0x90)]);
}

function buildLanguageServerX64(opts = {}) {
  const functions = [
    { name: 'main.main', body: body(0x40, 0xcc) },
  ];
  if (!opts.noUnified) {
    functions.push({
      name: 'authclient.unifiedLoginEnabled',
      body: opts.unified === 'patched' ? unifiedPatchedX64() : unifiedStockX64(),
    });
  }
  if (!opts.noValidate) {
    functions.push({
      name: 'authclient.(*PersonalAuthValidator).Validate',
      body: opts.validateBody || x64ValidateBody(),
    });
  }
  if (opts.enterpriseBody) {
    functions.push({ name: 'authclient.checkEnterpriseOnboarding', body: opts.enterpriseBody });
  }
  if (opts.handleAuthBody) {
    functions.push({ name: 'backend.(*ServerBackend).handleAuthResult.func1', body: opts.handleAuthBody });
  }
  return buildGoBinary({ format: 'pe', arch: 'x64', functions });
}

function armValidateBody() {
  // ldrb w3,[x0,#8] ; tbz w3,#0,+20 ; ldp x3,x4,[sp,#0x80] ; stp x3,x4,[sp,#0x60]
  return body(0x3e0, 0x90, [[0x142, Buffer.from(
    '03204039a3000036e31348a9031006a9', 'hex',
  )]]);
}

function buildLanguageServerArm64(opts = {}) {
  const functions = [
    { name: 'main.main', body: body(0x40, 0xcc) },
    {
      name: 'authclient.unifiedLoginEnabled',
      body: opts.unified === 'patched'
        ? body(0xa0, 0x90, [[0, ARM_UNIFIED_FIX]])
        : body(0xa0, 0x90),
    },
    {
      name: 'authclient.(*PersonalAuthValidator).Validate',
      body: opts.validateBody || armValidateBody(),
    },
  ];
  if (opts.handleAuthBody) {
    functions.push({ name: 'backend.(*ServerBackend).handleAuthResult.func1', body: opts.handleAuthBody });
  }
  return buildGoBinary({ format: 'macho', arch: 'arm64', functions });
}

function armHandleAuthBody() {
  // ldrb w2,[x0,#8] ; tbnz w2,#0,+16 ; bl ; stp x0,x1.. stp x2,x3.. stp x4,x5.. stp x6,x7..
  const seq = Buffer.from('022040398200003700000094e0870ea9e28f0fa9e49710a9e69f11a9', 'hex');
  return Buffer.concat([Buffer.alloc(0x20, 0x90), seq, Buffer.alloc(0x20, 0x90)]);
}

function buildAgyX64(opts = {}) {
  const functions = [
    { name: 'main.main', body: body(0x40, 0xcc) },
    {
      name: 'authclient.(*PersonalAuthValidator).Validate',
      body: opts.validateBody || x64ValidateBody(),
    },
    {
      name: 'authclient.unifiedLoginEnabled',
      body: unifiedStockX64(),
    },
    {
      name: 'authclient.unifiedLoginFlow.usesLoginPlanSelection',
      body: Buffer.from('b801000000c3', 'hex'),
    },
    {
      name: 'authclient.(*unifiedLoginFlow).usesLoginPlanSelection',
      body: Buffer.from(
        '554889e54885c07407b8010000005dc3e8cb1aa8fd90', 'hex',
      ),
    },
    {
      name: 'authclient.checkFreeTierEligibility',
      body: Buffer.concat([
        Buffer.from('4c8da42468ffffffff', 'hex'),
        Buffer.alloc(0x30, 0x90),
      ]),
    },
    {
      name: 'authclient.ValidateConsumerPlan',
      body: Buffer.concat([
        Buffer.alloc(0x20, 0x90),
        Buffer.from('4885c00f8486000000', 'hex'),
        Buffer.alloc(0x40, 0x90),
      ]),
    },
    {
      name: 'store.(*Store).HasEligibilityBlock',
      body: Buffer.from('4885c0741f', 'hex'),
    },
    {
      name: 'store.(*Store).ShouldStartUnifiedPlanSelection',
      body: Buffer.from('4885c07434', 'hex'),
    },
  ];
  return buildGoBinary({ format: 'elf', arch: 'x64', functions });
}

// ---------------------------------------------------------------------------
// Container + pclntab parsing
// ---------------------------------------------------------------------------

test('parses PE, ELF and 64-bit Mach-O containers with a Go pclntab', () => {
  const cases = [
    ['pe', 'x64', 'PE'],
    ['pe', 'arm64', 'PE'],
    ['elf', 'x64', 'ELF'],
    ['elf', 'arm64', 'ELF'],
    ['macho', 'x64', 'Mach-O'],
    ['macho', 'arm64', 'Mach-O'],
  ];
  for (const [format, arch, expectedFormat] of cases) {
    const buf = buildGoBinary({
      format,
      arch,
      functions: [
        { name: 'main.main', body: body(0x40, 0xcc) },
        { name: 'example.com/pkg.(*Thing).Do', body: body(0x20, 0x90) },
      ],
    });
    const c = parseContainer(buf);
    assert.ok(c, `${format}/${arch}: container`);
    assert.equal(c.format, expectedFormat);
    assert.equal(c.arch, arch);

    const syms = new GoSymbols(buf, c);
    assert.equal(syms.ok, true, `${format}/${arch}: pclntab`);
    assert.equal(syms.nfunc, 1000);
    assert.equal(syms.nameAt(0), 'main.main');
    const fns = syms.functionsNamed('example.com/pkg.(*Thing).Do');
    assert.equal(fns.length, 1);
    assert.equal(fns[0].size, 0x20);
    assert.equal(fns[0].name, 'example.com/pkg.(*Thing).Do');

    // Suffix matching must happen on a Go symbol boundary, not mid-identifier.
    assert.equal(syms.functionsNamed('Thing).Do').length, 0);
    assert.equal(syms.functionsNamed('Do').length, 0);
  }
});

test('rejects non-binaries, truncated files and binaries without pclntab', () => {
  assert.equal(parseContainer(Buffer.alloc(0)), null);
  assert.equal(parseContainer(Buffer.from('just some text, not a binary at all')), null);
  assert.equal(parseContainer(Buffer.from('MZ' + 'x'.repeat(200))), null);

  const trash = Buffer.alloc(4096, 0x41);
  assert.equal(new GoSymbols(trash, null).ok, false);

  // Random magic bytes without a valid table must not be accepted.
  const fake = Buffer.alloc(4096, 0);
  Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00, 0x01, 0x08]).copy(fake, 16);
  fake.writeBigUInt64LE(100000n, 16 + 8);
  assert.equal(new GoSymbols(fake, null).ok, false);
});

// ---------------------------------------------------------------------------
// x64 language_server gates
// ---------------------------------------------------------------------------

test('x64 language_server: stock -> patched with the two known sites', () => {
  const buf = buildLanguageServerX64();
  const analysis = analyzeBinary(buf, 'language_server');
  assert.equal(analysis.report.status, 'stock');
  assert.equal(analysis.report.format, 'PE');
  assert.equal(analysis.report.arch, 'x64');

  const byId = Object.fromEntries(analysis.report.gates.map((g) => [g.id, g]));
  assert.equal(byId['unified-login-off'].status, 'stock');
  assert.equal(byId['personal-auth-valid'].status, 'stock');
  assert.equal(byId['enterprise-onboarding-valid'].status, 'absent');
  assert.equal(byId['handle-auth-result-eligibility'].status, 'absent');
  assert.equal(analysis.writeSites.length, 2);

  const patched = applySitesToBuffer(buf, analysis.writeSites);
  const re = analyzeBinary(patched, 'language_server');
  assert.equal(re.report.status, 'patched');
  assert.equal(re.writeSites.length, 0);
  for (const g of re.report.gates) {
    if (g.id === 'unified-login-off' || g.id === 'personal-auth-valid') assert.equal(g.status, 'patched');
  }

  // Exactly 8 bytes change: 3 in unifiedLoginEnabled and 5 of 6 in Validate
  // (the [reg+8] displacement byte stays 0x08 in both encodings).
  const diff = [];
  for (let i = 0; i < buf.length; i++) if (buf[i] !== patched[i]) diff.push(i);
  assert.equal(diff.length, 8);
  const unifiedStart = analysis.writeSites.find((s) => s.length === 3).offset;
  const validateStart = analysis.writeSites.find((s) => s.length === 6).offset;
  assert.deepEqual(patched.subarray(unifiedStart, unifiedStart + 3), Buffer.from(UNIFIED_FIX));
  assert.deepEqual(patched.subarray(validateStart, validateStart + 6), Buffer.from(X64_VALIDATE_PATCHED));
  assert.deepEqual([...buf.subarray(unifiedStart, unifiedStart + 3)], [0x90, 0x90, 0x90]);
  assert.deepEqual([...buf.subarray(validateStart, validateStart + 6)], X64_VALIDATE_STOCK);
});

test('x64 language_server: optional enterprise and handleAuthResult gates', () => {
  const enterpriseBody = body(0x100, 0x90, [[0x40, [0x80, 0x7b, 0x08, 0x00, 0x74, 0x20]]]);
  const buf = buildLanguageServerX64({
    enterpriseBody,
    handleAuthBody: x64HandleAuthBody(0x20),
  });
  const analysis = analyzeBinary(buf, 'language_server');
  assert.equal(analysis.report.status, 'stock');
  const byId = Object.fromEntries(analysis.report.gates.map((g) => [g.id, g]));
  assert.equal(byId['enterprise-onboarding-valid'].status, 'stock');
  assert.equal(byId['handle-auth-result-eligibility'].status, 'stock');
  assert.equal(analysis.writeSites.length, 4);

  // [rbx+8] variant: cmp -> mov uses ModRM 0x43, not a hard-coded rax.
  const enterpriseSite = analysis.writeSites.find((s) => s.length === 6 && s.stock[1] === 0x7b);
  assert.ok(enterpriseSite);
  assert.deepEqual([...enterpriseSite.patched], [0xc6, 0x43, 0x08, 0x01, 0x90, 0x90]);

  const handleSite = analysis.writeSites.find((s) => s.length === 10);
  assert.ok(handleSite);
  assert.deepEqual([...handleSite.stock], [0x80, 0x79, 0x08, 0x00, 0x0f, 0x85, 0x20, 0x00, 0x00, 0x00]);
  assert.deepEqual([...handleSite.patched], [0xc6, 0x41, 0x08, 0x01, 0xe9, 0x21, 0x00, 0x00, 0x00, 0x90]);

  const patched = applySitesToBuffer(buf, analysis.writeSites);
  const re = analyzeBinary(patched, 'language_server');
  assert.equal(re.report.status, 'patched');
  assert.equal(re.report.gates.find((g) => g.id === 'handle-auth-result-eligibility').status, 'patched');
  assert.equal(re.report.gates.find((g) => g.id === 'enterprise-onboarding-valid').status, 'patched');
});

test('x64 language_server: missing required function blocks patching', () => {
  const buf = buildLanguageServerX64({ noValidate: true });
  const analysis = analyzeBinary(buf, 'language_server');
  assert.equal(analysis.report.status, 'unsupported');
  assert.match(analysis.report.detail, /personal-auth-valid/);
  assert.equal(analysis.writeSites.length, 0);
});

test('x64 language_server: missing optional unifiedLoginEnabled does not block', () => {
  const buf = buildLanguageServerX64({ noUnified: true });
  const analysis = analyzeBinary(buf, 'language_server');
  assert.equal(analysis.report.status, 'stock');
  assert.equal(analysis.report.gates.find((g) => g.id === 'unified-login-off').status, 'absent');
  assert.equal(analysis.writeSites.length, 1);
  const patched = applySitesToBuffer(buf, analysis.writeSites);
  assert.equal(analyzeBinary(patched, 'language_server').report.status, 'patched');
});

test('x64 language_server: ambiguous or unrecognised gate blocks patching', () => {
  const ambiguous = buildLanguageServerX64({
    validateBody: x64ValidateBody(X64_VALIDATE_STOCK, 0x100, [[0x200, X64_VALIDATE_STOCK]]),
  });
  let analysis = analyzeBinary(ambiguous, 'language_server');
  assert.equal(analysis.report.status, 'unsupported');
  const gate = analysis.report.gates.find((g) => g.id === 'personal-auth-valid');
  assert.equal(gate.status, 'unsupported');
  assert.match(gate.detail, /ambiguous/);
  assert.equal(analysis.writeSites.length, 0);

  const unrecognised = buildLanguageServerX64({ validateBody: body(0x3e0, 0x90) });
  analysis = analyzeBinary(unrecognised, 'language_server');
  assert.equal(analysis.report.status, 'unsupported');
  assert.match(analysis.report.detail, /hasValidAuth check not found/);
  assert.equal(analysis.writeSites.length, 0);
});

test('x64 language_server: partial patch is detected and completed', () => {
  const stock = buildLanguageServerX64();
  const full = applySitesToBuffer(stock, analyzeBinary(stock, 'language_server').writeSites);

  // Revert only unifiedLoginEnabled to its stock bytes.
  const partial = Buffer.from(full);
  const stockAnalysis = analyzeBinary(stock, 'language_server');
  const unifiedSite = stockAnalysis.writeSites.find((s) => s.length === 3);
  stock.copy(partial, unifiedSite.offset, unifiedSite.offset, unifiedSite.offset + 3);

  const analysis = analyzeBinary(partial, 'language_server');
  assert.equal(analysis.report.status, 'partial');
  assert.equal(analysis.writeSites.length, 1);
  assert.equal(analysis.writeSites[0].offset, unifiedSite.offset);
  const completed = applySitesToBuffer(partial, analysis.writeSites);
  assert.equal(Buffer.compare(completed, full), 0);
  assert.equal(analyzeBinary(completed, 'language_server').report.status, 'patched');
});

// ---------------------------------------------------------------------------
// ARM64 gates
// ---------------------------------------------------------------------------

test('ARM64 language_server: unifiedLoginEnabled + Validate gates', () => {
  const buf = buildLanguageServerArm64();
  const analysis = analyzeBinary(buf, 'language_server');
  assert.equal(analysis.report.status, 'stock');
  assert.equal(analysis.report.arch, 'arm64');
  const byId = Object.fromEntries(analysis.report.gates.map((g) => [g.id, g]));
  assert.equal(byId['unified-login-off'].status, 'stock');
  assert.equal(byId['personal-auth-valid'].status, 'stock');
  assert.equal(analysis.writeSites.length, 2);

  const patched = applySitesToBuffer(buf, analysis.writeSites);
  const re = analyzeBinary(patched, 'language_server');
  assert.equal(re.report.status, 'patched');

  const unifiedStart = analysis.writeSites.find((s) => s.length === 8 && s.patched[7] === 0xd6).offset;
  const validateSite = analysis.writeSites.find((s) => s.length === 8 && s.patched[7] === 0x39);
  assert.deepEqual(patched.subarray(unifiedStart, unifiedStart + 8), Buffer.from(ARM_UNIFIED_FIX));
  // ldrb w3,[x0,#8] ; tbz -> mov w3,#1 ; strb w3,[x0,#8]
  assert.deepEqual([...validateSite.patched], [0x23, 0x00, 0x80, 0x52, 0x03, 0x20, 0x00, 0x39]);
  assert.deepEqual([...validateSite.stock], [0x03, 0x20, 0x40, 0x39, 0xa3, 0x00, 0x00, 0x36]);
});

test('ARM64 handleAuthResult.func1 inline eligibility gate', () => {
  const buf = buildLanguageServerArm64({ handleAuthBody: armHandleAuthBody() });
  const analysis = analyzeBinary(buf, 'language_server');
  assert.equal(analysis.report.status, 'stock');
  const gate = analysis.report.gates.find((g) => g.id === 'handle-auth-result-eligibility');
  assert.equal(gate.status, 'stock');
  assert.equal(analysis.writeSites.length, 3);

  const site = analysis.writeSites.find((s) => s.length === 4);
  assert.deepEqual([...site.stock], [0x02, 0x20, 0x40, 0x39]);
  assert.deepEqual([...site.patched], [0x22, 0x00, 0x80, 0x52]);

  const patched = applySitesToBuffer(buf, analysis.writeSites);
  const re = analyzeBinary(patched, 'language_server');
  assert.equal(re.report.status, 'patched');
  assert.equal(re.report.gates.find((g) => g.id === 'handle-auth-result-eligibility').status, 'patched');
});

test('ARM64 matchers handle non-default register fields and ambiguity', () => {
  // ldrb w5,[x3,#8] ; tbz w5,#0,+12 ; stp x3,x4,[sp,#0x60]
  const ldrb5 = Buffer.from('65204039', 'hex');
  const tbz5 = Buffer.alloc(4);
  tbz5.writeUInt32LE((0x36000000 | (3 << 5) | 5) >>> 0, 0);
  const token = Buffer.from('031006a9', 'hex');
  const arr = Buffer.concat([ldrb5, tbz5, token]);
  const sites = matchArmHasValidAuth(arr);
  // tbz's Rt is 5 only when the low 5 bits match; the immediate bits are free.
  assert.equal(sites.length, 1);
  assert.equal(sites[0].kind, 0);
  assert.deepEqual([...sites[0].patched], [0x25, 0x00, 0x80, 0x52, 0x65, 0x20, 0x00, 0x39]);

  const ambiguous = Buffer.concat([arr, Buffer.alloc(4, 0), arr]);
  assert.equal(matchArmHasValidAuth(ambiguous).length, 2);

  assert.equal(matchArmHandleAuth(Buffer.alloc(64, 0)).length, 0);
  assert.equal(matchX64HasValidAuth(Buffer.alloc(64, 0x90)).length, 0);
  assert.equal(matchX64HandleAuth(Buffer.alloc(64, 0x90)).length, 0);
});

// ---------------------------------------------------------------------------
// agy extras
// ---------------------------------------------------------------------------

test('agy x64: best-effort gates apply only to agy and produce a patched image', () => {
  const buf = buildAgyX64();
  const agy = analyzeBinary(buf, 'agy');
  assert.equal(agy.report.status, 'stock');
  assert.equal(agy.report.format, 'ELF');
  const byId = Object.fromEntries(agy.report.gates.map((g) => [g.id, g]));
  for (const id of [
    'unified-login-off', 'personal-auth-valid', 'agy-unified-plan-free',
    'agy-unified-plan-method-free', 'agy-check-free-tier',
    'agy-validate-consumer-plan', 'agy-has-eligibility-block',
    'agy-should-start-unified-plan',
  ]) {
    assert.equal(byId[id].status, 'stock', `${id} should be stock`);
  }

  // The same buffer scanned as language_server must NOT use agy extras.
  const asLs = analyzeBinary(buf, 'language_server');
  assert.equal(asLs.report.status, 'stock');
  assert.equal(asLs.writeSites.length, 2);
  assert.equal(asLs.report.gates.some((g) => g.id.startsWith('agy-')), false);

  const patched = applySitesToBuffer(buf, agy.writeSites);
  const re = analyzeBinary(patched, 'agy');
  assert.equal(re.report.status, 'patched');
  for (const g of re.report.gates) {
    if (g.status !== 'absent' && g.status !== 'skipped') assert.equal(g.status, 'patched', g.id);
  }

  // Spot-check the inner sites: the method's stock bytes start after prologue.
  const methodGate = agy.report.gates.find((g) => g.id === 'agy-unified-plan-method-free');
  assert.equal(agy.writeSites.find((s) => s.offset === methodGate.sites[0].offset).patched.length, 7);
  // The method function is 32 bytes, the patched bytes live at offset 9.
  const methodPatch = agy.writeSites.find((s) => s.length === 7 && s.patched[2] === 0x5d);
  assert.ok(methodPatch);
  assert.deepEqual([...methodPatch.stock], [0xb8, 0x01, 0x00, 0x00, 0x00, 0x5d, 0xc3]);
  assert.deepEqual([...methodPatch.patched], [0x31, 0xc0, 0x5d, 0xc3, 0x90, 0x90, 0x90]);
});

test('agy x64: optional gates with changed layout are skipped, not guessed', () => {
  // ValidateConsumerPlan without the exact known probe displacement must be skipped.
  const functions = [
    { name: 'main.main', body: body(0x40, 0xcc) },
    { name: 'authclient.(*PersonalAuthValidator).Validate', body: x64ValidateBody() },
    {
      name: 'authclient.ValidateConsumerPlan',
      body: Buffer.concat([Buffer.alloc(0x20, 0x90), Buffer.from('4885c00f8483000000', 'hex'), Buffer.alloc(0x40, 0x90)]),
    },
    {
      name: 'authclient.unifiedLoginFlow.usesLoginPlanSelection',
      body: Buffer.from('b801000000c3', 'hex'),
    },
    {
      // Same symbol, unexpected body: must be skipped.
      name: 'authclient.checkFreeTierEligibility',
      body: body(0x40, 0x90),
    },
  ];
  const buf = buildGoBinary({ format: 'elf', arch: 'x64', functions });
  const agy = analyzeBinary(buf, 'agy');
  assert.equal(agy.report.status, 'stock');
  const byId = Object.fromEntries(agy.report.gates.map((g) => [g.id, g]));
  assert.equal(byId['agy-validate-consumer-plan'].status, 'skipped');
  assert.equal(byId['agy-check-free-tier'].status, 'skipped');
  assert.equal(byId['agy-unified-plan-free'].status, 'stock');
  assert.equal(agy.writeSites.length, 2); // Validate + agy plan flag
  const patched = applySitesToBuffer(buf, agy.writeSites);
  assert.equal(analyzeBinary(patched, 'agy').report.status, 'patched');
});

// ---------------------------------------------------------------------------
// File-level patch / restore behaviour (synthetic target)
// ---------------------------------------------------------------------------

test('patchTarget and restoreTarget: backup, idempotency, verification', async (t) => {
  const dir = makeTmpDir('agpatch-binary-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'language_server.exe');
  const stock = buildLanguageServerX64();
  fs.writeFileSync(file, stock);

  const statBefore = fs.statSync(file);
  const chk = checkTarget({ path: file, kind: 'language_server' });
  assert.equal(chk.report.status, 'stock');
  assert.equal(chk.report.sha256, sha256(stock));

  // Dry run must not write anything.
  const dry = await patchTarget({ path: file, kind: 'language_server' }, { dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.wouldPatch, true);
  assert.ok(!dry.alreadyPatched);
  assert.equal(fs.readFileSync(file).equals(stock), true);
  assert.equal(listBackups(file).length, 0);

  const res = await patchTarget({ path: file, kind: 'language_server' });
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.equal(res.exitCode, 0);
  assert.ok(!res.alreadyPatched);
  assert.ok(res.backup);
  assert.equal(path.basename(res.backup), `language_server.exe.${statBefore.size}-${backupStamp(statBefore.mtimeMs)}.orig`);
  assert.equal(fs.readFileSync(res.backup).equals(stock), true);
  assert.equal(analyzeBinary(fs.readFileSync(file), 'language_server').report.status, 'patched');
  assert.notEqual(res.hashAfter, res.hashBefore);

  // Second patch is a no-op and must not create another backup.
  const backupsAfterFirst = listBackups(file).length;
  const again = await patchTarget({ path: file, kind: 'language_server' });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(again.alreadyPatched, true);
  assert.equal(listBackups(file).length, backupsAfterFirst);

  // Restore returns the exact stock bytes.
  const restored = await restoreTarget({ path: file, kind: 'language_server' });
  assert.equal(restored.ok, true);
  assert.equal(restored.changed, true);
  assert.equal(restored.restored, true);
  assert.equal(restored.exitCode, 0);
  assert.equal(fs.readFileSync(file).equals(stock), true);
  assert.equal(analyzeBinary(fs.readFileSync(file), 'language_server').report.status, 'stock');

  // Restoring stock is a no-op.
  const noop = await restoreTarget({ path: file, kind: 'language_server' });
  assert.equal(noop.ok, true);
  assert.equal(noop.changed, false);
  assert.equal(noop.alreadyStock, true);
});

test('restoreTarget refuses missing or non-stock backups and skips invalid newer ones', async (t) => {
  const dir = makeTmpDir('agpatch-restore-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'language_server.exe');
  const stock = buildLanguageServerX64();
  fs.writeFileSync(file, stock);

  // Patch without backup: restore must fail with NO_BACKUP.
  const noBackupDir = path.join(dir, 'nobackup');
  fs.mkdirSync(noBackupDir);
  const nbFile = path.join(noBackupDir, 'language_server.exe');
  fs.writeFileSync(nbFile, stock);
  const p = await patchTarget({ path: nbFile, kind: 'language_server' }, { backup: false });
  assert.equal(p.ok, true);
  assert.equal(p.backup, null);
  assert.equal(listBackups(nbFile).length, 0);
  const r = await restoreTarget({ path: nbFile, kind: 'language_server' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NO_BACKUP');
  assert.equal(r.exitCode, 1);

  // Partial input: patch completes it and saves the partial bytes as backup.
  const partial = applySitesToBuffer(stock, analyzeBinary(stock, 'language_server').writeSites);
  const firstSite = analyzeBinary(stock, 'language_server').writeSites.find((s) => s.length === 3);
  stock.copy(partial, firstSite.offset, firstSite.offset, firstSite.offset + 3);
  fs.writeFileSync(file, partial);
  const completed = await patchTarget({ path: file, kind: 'language_server' });
  assert.equal(completed.ok, true);
  assert.equal(completed.changed, true);
  assert.equal(analyzeBinary(fs.readFileSync(file), 'language_server').report.status, 'patched');

  // The newest backup is the partial file, which is not a valid stock backup.
  const newest = listBackups(file)[0];
  assert.equal(analyzeBinary(fs.readFileSync(newest.path), 'language_server').report.status, 'partial');
  const onlyInvalid = await restoreTarget({ path: file, kind: 'language_server' });
  assert.equal(onlyInvalid.ok, false);
  assert.match(onlyInvalid.error, /no valid stock backup/);

  // An older stock backup is found and used even though a newer invalid one exists.
  const older = path.join(dir, `language_server.exe.${stock.length}-20200101-000000.orig`);
  fs.writeFileSync(older, stock);
  const past = new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(older, past, past);
  const r2 = await restoreTarget({ path: file, kind: 'language_server' });
  assert.equal(r2.ok, true);
  assert.equal(r2.changed, true);
  assert.equal(r2.backup, older);
  assert.equal(fs.readFileSync(file).equals(stock), true);
});

test('restoreTarget refuses to overwrite an unrecognised binary', async (t) => {
  const dir = makeTmpDir('agpatch-unknown-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'language_server.exe');
  fs.writeFileSync(file, Buffer.from('not a binary'));
  fs.writeFileSync(`${file}.100-20200101-000000.orig`, buildLanguageServerX64());
  const r = await restoreTarget({ path: file, kind: 'language_server' });
  assert.equal(r.ok, false);
  assert.equal(r.exitCode, 3);
  assert.match(r.error, /refusing to restore/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'not a binary');
});

test('createBackup never overwrites a different existing backup', () => {
  const dir = makeTmpDir('agpatch-backup-');
  try {
    const file = path.join(dir, 'sample.bin');
    const a = Buffer.from('first-version');
    const b = Buffer.from('second-version');
    fs.writeFileSync(file, a);
    const st = fs.statSync(file);
    const first = createBackup(file, a, st);
    assert.equal(first.created, true);
    const same = createBackup(file, a, st);
    assert.equal(same.created, false);
    assert.equal(same.path, first.path);
    const other = createBackup(file, b, st);
    assert.equal(other.created, true);
    assert.notEqual(other.path, first.path);
    assert.match(other.path, /-1\.orig$/);
    assert.equal(fs.readFileSync(first.path).equals(a), true);
    assert.equal(fs.readFileSync(other.path).equals(b), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('patchTarget handles unsupported input without writing', async (t) => {
  const dir = makeTmpDir('agpatch-unsupported-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'language_server.exe');
  fs.writeFileSync(file, buildLanguageServerX64({ noValidate: true }));
  const before = fs.readFileSync(file);
  const res = await patchTarget({ path: file, kind: 'language_server' });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 3);
  assert.equal(res.changed, false);
  assert.equal(fs.readFileSync(file).equals(before), true);
  assert.equal(listBackups(file).length, 0);
});
