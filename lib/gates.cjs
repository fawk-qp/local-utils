'use strict';

/**
 * Patch-site definitions for Antigravity's Go backends (language_server / agy).
 *
 * Every site lives inside a named Go function found through the pclntab symbol
 * table. No global "search and replace the first matching bytes" is used: a
 * site is only touched when the expected function exists and its body contains
 * exactly one stock or exactly one already-patched instruction sequence.
 */

const b = (...values) => Buffer.from(values);
const STOCK = 0;
const PATCHED = 1;

function bufStartsWith(buf, prefix, off = 0) {
  return off >= 0 && off + prefix.length <= buf.length
    && buf.compare(prefix, 0, prefix.length, off, off + prefix.length) === 0;
}

function findBuf(buf, needle, from = 0, to = buf.length) {
  if (!needle.length) return -1;
  const limit = Math.min(to, buf.length);
  let pos = Math.max(0, from);
  while (pos + needle.length <= limit) {
    const hit = buf.indexOf(needle, pos);
    if (hit < 0 || hit + needle.length > limit) return -1;
    return hit;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// x86-64 matchers
// ---------------------------------------------------------------------------

/**
 * cmp byte ptr [reg+8], 0 ; je short  ->  mov byte ptr [reg+8], 1 ; nop ; nop
 * ModRM 0x78..0x7f encodes [rax..rdi+8].
 */
function matchX64HasValidAuth(buf, from = 0, to = buf.length) {
  const sites = [];
  const limit = Math.min(to, buf.length) - 6;
  for (let i = Math.max(0, from); i <= limit; i++) {
    if (buf[i] === 0x80 && (buf[i + 1] & 0xf8) === 0x78 && buf[i + 2] === 0x08
      && buf[i + 3] === 0x00 && buf[i + 4] === 0x74) {
      const reg = buf[i + 1] & 0x07;
      sites.push({
        offset: i,
        length: 6,
        kind: STOCK,
        stock: Buffer.from(buf.subarray(i, i + 6)),
        patched: b(0xc6, 0x40 | reg, 0x08, 0x01, 0x90, 0x90),
      });
    } else if (buf[i] === 0xc6 && (buf[i + 1] & 0xf8) === 0x40 && buf[i + 2] === 0x08
      && buf[i + 3] === 0x01 && buf[i + 4] === 0x90 && buf[i + 5] === 0x90) {
      sites.push({ offset: i, length: 6, kind: PATCHED, patched: Buffer.from(buf.subarray(i, i + 6)) });
    }
  }
  return sites;
}

/**
 * x64 inline eligibility gate inside handleAuthResult.func1:
 *   cmp byte ptr [rcx+8], 0 ; jne good ; mov rax, rcx
 * The conditional jump is replaced by an unconditional jump to the same
 * "good" target after forcing [rcx+8] = 1.
 */
function matchX64HandleAuth(buf, from = 0, to = buf.length) {
  const sites = [];
  const end = Math.min(to, buf.length);
  for (let i = Math.max(0, from); i + 13 <= end; i++) {
    // Stock: 80 (79..7f) 08 00 0f 85 disp32 48 89 c8
    if (buf[i] === 0x80 && (buf[i + 1] & 0xf8) === 0x78 && buf[i + 1] >= 0x79
      && buf[i + 2] === 0x08 && buf[i + 3] === 0x00 && buf[i + 4] === 0x0f
      && buf[i + 5] === 0x85 && buf[i + 10] === 0x48 && buf[i + 11] === 0x89
      && buf[i + 12] === 0xc8) {
      const reg = buf[i + 1] & 0x07;
      const disp = buf.readInt32LE(i + 6);
      const rel = (disp + 1) >>> 0;
      const patched = Buffer.alloc(10);
      patched[0] = 0xc6;
      patched[1] = 0x40 | reg;
      patched[2] = 0x08;
      patched[3] = 0x01;
      patched[4] = 0xe9;
      patched.writeUInt32LE(rel, 5);
      patched[9] = 0x90;
      sites.push({
        offset: i,
        length: 10,
        kind: STOCK,
        stock: Buffer.from(buf.subarray(i, i + 10)),
        patched,
      });
    } else if (buf[i] === 0xc6 && (buf[i + 1] & 0xf8) === 0x40 && buf[i + 1] >= 0x41
      && buf[i + 2] === 0x08 && buf[i + 3] === 0x01 && buf[i + 4] === 0xe9
      && buf[i + 9] === 0x90 && buf[i + 10] === 0x48 && buf[i + 11] === 0x89
      && buf[i + 12] === 0xc8) {
      sites.push({ offset: i, length: 10, kind: PATCHED, patched: Buffer.from(buf.subarray(i, i + 10)) });
    }
  }
  return sites;
}

/** x64 ValidateConsumerPlan: je success -> jmp success. */
function matchX64ValidateConsumerPlan(buf, from = 0, to = buf.length) {
  const sites = [];
  const end = Math.min(to, buf.length);
  for (let i = Math.max(0, from); i + 9 <= end; i++) {
    if (buf[i] === 0x48 && buf[i + 1] === 0x85 && buf[i + 2] === 0xc0
      && buf[i + 3] === 0x0f && buf[i + 4] === 0x84) {
      const disp = buf.readInt32LE(i + 5);
      const rel = (disp + 1) >>> 0;
      const patched = Buffer.alloc(9);
      patched[0] = 0x48; patched[1] = 0x85; patched[2] = 0xc0; patched[3] = 0xe9;
      patched.writeUInt32LE(rel, 4);
      patched[8] = 0x90;
      sites.push({
        offset: i, length: 9, kind: STOCK,
        stock: Buffer.from(buf.subarray(i, i + 9)), patched,
      });
    } else if (buf[i] === 0x48 && buf[i + 1] === 0x85 && buf[i + 2] === 0xc0
      && buf[i + 3] === 0xe9 && buf[i + 8] === 0x90) {
      sites.push({ offset: i, length: 9, kind: PATCHED, patched: Buffer.from(buf.subarray(i, i + 9)) });
    }
  }
  return sites;
}

// ---------------------------------------------------------------------------
// ARM64 matchers
// ---------------------------------------------------------------------------

function armMovWReg(t, imm) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE((0x52800000 | ((imm & 0xffff) << 5) | (t & 0x1f)) >>> 0, 0);
  return out;
}

function armStrbImm(rn, t, imm) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE((0x39000000 | ((imm & 0xfff) << 10) | ((rn & 0x1f) << 5) | (t & 0x1f)) >>> 0, 0);
  return out;
}

/** Decode LDRB/STRB (unsigned immediate): base 0x39400000 or 0x39000000. */
function decodeArmByteMem(word, base) {
  if (((word & 0xffc00000) >>> 0) !== base) return null;
  return { t: word & 0x1f, rn: (word >>> 5) & 0x1f, imm: (word >>> 10) & 0xfff };
}

function armTokenSetupNear(buf, afterTbz, end) {
  const tokenSetup = b(0x03, 0x10, 0x06, 0xa9); // stp x3, x4, [sp, #0x60]
  for (const delta of [0, 4, 8]) {
    const off = afterTbz + delta;
    if (off + 4 <= end && bufStartsWith(buf, tokenSetup, off)) return true;
  }
  return false;
}

/**
 * ARM64 hasValidAuth gate:
 *   ldrb wT, [xR, #8] ; tbz wT, #0, skip ; ... ; stp x3, x4, [sp, #0x60]
 * Patch: mov wT, #1 ; strb wT, [xR, #8]
 */
function matchArmHasValidAuth(buf, from = 0, to = buf.length) {
  const sites = [];
  const end = Math.min(to, buf.length);
  for (let i = Math.max(0, from); i + 12 <= end; i++) {
    const w0 = buf.readUInt32LE(i);
    const w1 = buf.readUInt32LE(i + 4);
    // Patched: the 8 stock bytes (ldrb + tbz) became movz wT,#1 ; strb wT,[xR,#imm],
    // followed by the same ldp/stp tail.
    const mov1 = ((w0 & 0xffffffe0) >>> 0) === 0x52800020;
    const strb = decodeArmByteMem(w1, 0x39000000);
    if (mov1 && strb && strb.t === (w0 & 0x1f)) {
      if (armTokenSetupNear(buf, i + 8, end)) {
        sites.push({ offset: i, length: 8, kind: PATCHED, patched: Buffer.from(buf.subarray(i, i + 8)) });
      }
      continue;
    }
    // Stock: ldrb wT,[xR,#8] ; tbz wT,#0,skip ; ... token setup
    const ldrb = decodeArmByteMem(w0, 0x39400000);
    if (!ldrb || ldrb.imm !== 8) continue;
    const t = ldrb.t;
    if ((w1 & 0x1f) !== t || buf[i + 7] !== 0x36) continue;
    if (!armTokenSetupNear(buf, i + 8, end)) continue;
    sites.push({
      offset: i, length: 8, kind: STOCK,
      stock: Buffer.from(buf.subarray(i, i + 8)),
      patched: Buffer.concat([armMovWReg(t, 1), armStrbImm(ldrb.rn, t, ldrb.imm)]),
    });
  }
  return sites;
}

/**
 * ARM64 inline eligibility gate inside handleAuthResult.func1:
 *   ldrb wT,[x0,#8] ; tbnz wT,#0,eligible ; bl ... ; ldp/stp stack stores
 * Patch: mov wT,#1 (the existing tbnz then always takes the eligible branch).
 */
function matchArmHandleAuth(buf, from = 0, to = buf.length) {
  const sites = [];
  const end = Math.min(to, buf.length);
  const tail = b(0xe0, 0x87, 0x0e, 0xa9, 0xe2, 0x8f, 0x0f, 0xa9,
    0xe4, 0x97, 0x10, 0xa9, 0xe6, 0x9f, 0x11, 0xa9);
  for (let i = Math.max(0, from); i + 28 <= end; i++) {
    const w0 = buf.readUInt32LE(i);
    const isPatched = ((w0 & 0xffffffe0) >>> 0) === 0x52800020;
    const ldrb = isPatched ? null : decodeArmByteMem(w0, 0x39400000);
    if (!isPatched && (!ldrb || ldrb.rn !== 0 || ldrb.imm !== 8)) continue;
    const t = w0 & 0x1f;
    if ((buf[i + 4] & 0x1f) !== t || buf[i + 7] !== 0x37) continue; // tbnz wT, #0, eligible
    if ((buf[i + 11] & 0xfc) !== 0x94) continue; // bl opcode (0x94..0x97)
    if (!bufStartsWith(buf, tail, i + 12)) continue;
    if (!isPatched) {
      sites.push({
        offset: i, length: 4, kind: STOCK,
        stock: Buffer.from(buf.subarray(i, i + 4)), patched: armMovWReg(t, 1),
      });
    } else {
      sites.push({ offset: i, length: 4, kind: PATCHED, patched: Buffer.from(buf.subarray(i, i + 4)) });
    }
  }
  return sites;
}

// ---------------------------------------------------------------------------
// Gate descriptors
// ---------------------------------------------------------------------------

function siteUniqueness(sites) {
  const stock = sites.filter((s) => s.kind === STOCK);
  const patched = sites.filter((s) => s.kind === PATCHED);
  return { stock, patched };
}

function resultFromSites(gate, sites, emptyDetail) {
  const { stock, patched } = siteUniqueness(sites);
  if (stock.length === 1 && patched.length === 0) {
    return { id: gate.id, title: gate.title, severity: gate.severity, status: 'stock', sites: stock };
  }
  if (patched.length === 1 && stock.length === 0) {
    return { id: gate.id, title: gate.title, severity: gate.severity, status: 'patched', sites: patched };
  }
  if (stock.length === 0 && patched.length === 0) {
    return { id: gate.id, title: gate.title, severity: gate.severity, status: 'unsupported', detail: emptyDetail, sites: [] };
  }
  return {
    id: gate.id, title: gate.title, severity: gate.severity, status: 'unsupported',
    detail: `ambiguous patch sites (${stock.length} stock, ${patched.length} patched)`, sites: [],
  };
}

function onlyFunction(syms, suffix) {
  const fns = syms.functionsNamed(suffix);
  if (fns.length === 0) return { fn: null, count: 0 };
  if (fns.length > 1) return { fn: null, count: fns.length, fns };
  return { fn: fns[0], count: 1 };
}

// ---------------------------------------------------------------------------
// Individual gates
// ---------------------------------------------------------------------------

const gateUnifiedLoginOff = {
  id: 'unified-login-off',
  title: 'authclient.unifiedLoginEnabled -> false',
  symbol: 'authclient.unifiedLoginEnabled',
  severity: 'present-required',
  analyze({ syms, arch }) {
    const { fn, count } = onlyFunction(syms, this.symbol);
    if (count === 0) return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
    if (!fn) return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: `multiple functions matched (${count})`, sites: [] };
    let fix;
    if (arch === 'x64') fix = b(0x31, 0xc0, 0xc3); // xor eax, eax ; ret
    else if (arch === 'arm64') fix = b(0x00, 0x00, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6); // mov w0,#0 ; ret
    else return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: `unsupported architecture: ${arch}`, sites: [] };

    if (fn.size < fix.length + 12) {
      return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: 'function is too small to be a stock unifiedLoginEnabled', sites: [] };
    }
    if (bufStartsWith(fn.body, fix)) {
      return { id: this.id, title: this.title, severity: this.severity, status: 'patched', sites: [{ offset: fn.start, length: fix.length, kind: PATCHED, patched: fix }] };
    }
    return {
      id: this.id, title: this.title, severity: this.severity, status: 'stock',
      sites: [{ offset: fn.start, length: fix.length, kind: STOCK, stock: Buffer.from(fn.body.subarray(0, fix.length)), patched: fix }],
    };
  },
};

const gatePersonalAuth = {
  id: 'personal-auth-valid',
  title: 'PersonalAuthValidator.Validate: hasValidAuth = true',
  symbol: 'authclient.(*PersonalAuthValidator).Validate',
  severity: 'required',
  analyze({ syms, arch }) {
    const { fn, count } = onlyFunction(syms, this.symbol);
    if (!fn) {
      return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: count > 1 ? `multiple functions matched (${count})` : 'function not found in Go symbol table', sites: [] };
    }
    let sites;
    if (arch === 'x64') sites = matchX64HasValidAuth(fn.body);
    else if (arch === 'arm64') sites = matchArmHasValidAuth(fn.body);
    else return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: `unsupported architecture: ${arch}`, sites: [] };
    for (const s of sites) s.offset += fn.start;
    return resultFromSites(this, sites, 'hasValidAuth check not found inside PersonalAuthValidator.Validate');
  },
};

const gateEnterpriseOnboarding = {
  id: 'enterprise-onboarding-valid',
  title: 'checkEnterpriseOnboarding: hasValidAuth = true',
  symbol: 'authclient.checkEnterpriseOnboarding',
  severity: 'optional',
  analyze({ syms, arch }) {
    const { fn } = onlyFunction(syms, this.symbol);
    if (!fn) return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
    let sites;
    if (arch === 'x64') sites = matchX64HasValidAuth(fn.body);
    else if (arch === 'arm64') sites = matchArmHasValidAuth(fn.body);
    else return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
    if (sites.length === 0) {
      return { id: this.id, title: this.title, severity: this.severity, status: 'absent', detail: 'no hasValidAuth check in this build', sites: [] };
    }
    for (const s of sites) s.offset += fn.start;
    return resultFromSites(this, sites, 'hasValidAuth check not found');
  },
};

const gateHandleAuth = {
  id: 'handle-auth-result-eligibility',
  title: 'handleAuthResult.func1: eligibility gate off',
  symbol: 'backend.(*ServerBackend).handleAuthResult.func1',
  severity: 'present-required',
  analyze({ syms, arch }) {
    const { fn, count } = onlyFunction(syms, this.symbol);
    if (count === 0) return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
    if (!fn) return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: `multiple functions matched (${count})`, sites: [] };
    let sites;
    if (arch === 'x64') sites = matchX64HandleAuth(fn.body);
    else if (arch === 'arm64') sites = matchArmHandleAuth(fn.body);
    else return { id: this.id, title: this.title, severity: this.severity, status: 'unsupported', detail: `unsupported architecture: ${arch}`, sites: [] };
    for (const s of sites) s.offset += fn.start;
    return resultFromSites(this, sites, 'eligibility gate not found inside handleAuthResult.func1');
  },
};

// Best-effort agy extras. A site is touched only when its exact stock (or
// already patched) byte sequence occurs exactly once inside the named Go
// function; a changed build is skipped, never guessed. These gates are not
// applied to language_server, keeping the well-known two-site patch minimal.
function findAllOccurrences(haystack, needle) {
  const out = [];
  if (!needle.length || needle.length > haystack.length) return out;
  let pos = 0;
  for (;;) {
    const hit = haystack.indexOf(needle, pos);
    if (hit < 0) break;
    out.push(hit);
    pos = hit + 1;
  }
  return out;
}

function agyInnerGate(def) {
  return {
    id: def.id,
    title: def.title,
    symbol: def.symbol,
    severity: 'best-effort',
    kinds: ['agy'],
    analyze({ syms, arch }) {
      const pat = def.patterns[arch];
      if (!pat) return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
      const { fn, count } = onlyFunction(syms, def.symbol);
      if (count === 0) return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
      if (!fn) return { id: this.id, title: this.title, severity: this.severity, status: 'skipped', detail: `multiple functions matched (${count})`, sites: [] };
      const body = fn.body;
      const len = pat.patch.length;
      const stockHits = findAllOccurrences(body, pat.stockSignal).filter((off) => off + len <= body.length);
      const patchedHits = findAllOccurrences(body, pat.patchedSignal).filter((off) => off + len <= body.length);
      if (stockHits.length === 1 && patchedHits.length === 0) {
        const off = stockHits[0];
        return {
          id: this.id, title: this.title, severity: this.severity, status: 'stock',
          sites: [{
            offset: fn.start + off, length: len, kind: STOCK,
            stock: Buffer.from(body.subarray(off, off + len)), patched: Buffer.from(pat.patch),
          }],
        };
      }
      if (patchedHits.length === 1 && stockHits.length === 0) {
        const off = patchedHits[0];
        return {
          id: this.id, title: this.title, severity: this.severity, status: 'patched',
          sites: [{ offset: fn.start + off, length: len, kind: PATCHED, patched: Buffer.from(pat.patch) }],
        };
      }
      if (stockHits.length === 0 && patchedHits.length === 0) {
        return { id: this.id, title: this.title, severity: this.severity, status: 'skipped', detail: 'function layout differs from known signatures', sites: [] };
      }
      return {
        id: this.id, title: this.title, severity: this.severity, status: 'skipped',
        detail: `ambiguous layout (${stockHits.length} stock, ${patchedHits.length} patched hits)`, sites: [],
      };
    },
  };
}

const gateAgyUnifiedPlanFree = agyInnerGate({
  id: 'agy-unified-plan-free',
  title: 'unifiedLoginFlow.usesLoginPlanSelection -> false',
  symbol: 'authclient.unifiedLoginFlow.usesLoginPlanSelection',
  patterns: {
    x64: {
      stockSignal: b(0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3),
      patchedSignal: b(0x31, 0xc0, 0x90, 0x90, 0x90, 0xc3),
      patch: b(0x31, 0xc0, 0x90, 0x90, 0x90),
    },
  },
});

const gateAgyUnifiedPlanMethodFree = agyInnerGate({
  id: 'agy-unified-plan-method-free',
  title: '(*unifiedLoginFlow).usesLoginPlanSelection -> false',
  symbol: 'authclient.(*unifiedLoginFlow).usesLoginPlanSelection',
  patterns: {
    x64: {
      stockSignal: b(0xb8, 0x01, 0x00, 0x00, 0x00, 0x5d, 0xc3),
      patchedSignal: b(0x31, 0xc0, 0x5d, 0xc3, 0x90, 0x90, 0x90),
      patch: b(0x31, 0xc0, 0x5d, 0xc3, 0x90, 0x90, 0x90),
    },
  },
});

const gateAgyCheckFreeTier = agyInnerGate({
  id: 'agy-check-free-tier',
  title: 'checkFreeTierEligibility -> nil',
  symbol: 'authclient.checkFreeTierEligibility',
  patterns: {
    x64: {
      stockSignal: b(0x4c, 0x8d, 0xa4, 0x24, 0x68, 0xff, 0xff, 0xff),
      patchedSignal: b(0x31, 0xc0, 0xc3, 0x90, 0x90, 0x90, 0x90, 0x90),
      patch: b(0x31, 0xc0, 0xc3, 0x90, 0x90, 0x90, 0x90, 0x90),
    },
  },
});

const gateAgyHasEligibilityBlock = agyInnerGate({
  id: 'agy-has-eligibility-block',
  title: 'store.HasEligibilityBlock -> false',
  symbol: 'store.(*Store).HasEligibilityBlock',
  patterns: {
    x64: {
      stockSignal: b(0x48, 0x85, 0xc0, 0x74, 0x1f),
      patchedSignal: b(0x31, 0xc0, 0xc3, 0x90, 0x90),
      patch: b(0x31, 0xc0, 0xc3, 0x90, 0x90),
    },
  },
});

const gateAgyShouldStartUnifiedPlan = agyInnerGate({
  id: 'agy-should-start-unified-plan',
  title: 'store.ShouldStartUnifiedPlanSelection -> false',
  symbol: 'store.(*Store).ShouldStartUnifiedPlanSelection',
  patterns: {
    x64: {
      stockSignal: b(0x48, 0x85, 0xc0, 0x74, 0x34),
      patchedSignal: b(0x31, 0xc0, 0xc3, 0x90, 0x90),
      patch: b(0x31, 0xc0, 0xc3, 0x90, 0x90),
    },
  },
});

const gateAgyValidateConsumerPlan = {
  id: 'agy-validate-consumer-plan',
  title: 'ValidateConsumerPlan: probe error -> success',
  symbol: 'authclient.ValidateConsumerPlan',
  severity: 'best-effort',
  kinds: ['agy'],
  analyze({ syms, arch }) {
    if (arch !== 'x64') return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
    const { fn, count } = onlyFunction(syms, this.symbol);
    if (count === 0) return { id: this.id, title: this.title, severity: this.severity, status: 'absent', sites: [] };
    if (!fn) return { id: this.id, title: this.title, severity: this.severity, status: 'skipped', detail: `multiple functions matched (${count})`, sites: [] };
    // Only the exact probe known from agy releases is touched. A generic
    // "test rax,rax; je" scan finds several unrelated branches in this build.
    const probeStock = Buffer.from([0x48, 0x85, 0xc0, 0x0f, 0x84, 0x86, 0x00, 0x00, 0x00]);
    const probePatched = Buffer.from([0x48, 0x85, 0xc0, 0xe9, 0x87, 0x00, 0x00, 0x00, 0x90]);
    const sites = matchX64ValidateConsumerPlan(fn.body, 5, fn.body.length)
      .filter((s) => (s.kind === STOCK ? s.stock.equals(probeStock) : s.patched.equals(probePatched)));
    if (sites.length === 0) {
      return { id: this.id, title: this.title, severity: this.severity, status: 'skipped', detail: 'probe layout differs from known signatures', sites: [] };
    }
    for (const s of sites) s.offset += fn.start;
    const res = resultFromSites(this, sites, 'probe not found');
    if (res.status === 'unsupported') res.status = 'skipped';
    return res;
  },
};

const ALL_GATES = [
  gateUnifiedLoginOff,
  gatePersonalAuth,
  gateEnterpriseOnboarding,
  gateHandleAuth,
  gateAgyUnifiedPlanFree,
  gateAgyUnifiedPlanMethodFree,
  gateAgyCheckFreeTier,
  gateAgyValidateConsumerPlan,
  gateAgyHasEligibilityBlock,
  gateAgyShouldStartUnifiedPlan,
];

function gatesForKind(kind) {
  return ALL_GATES.filter((g) => !g.kinds || g.kinds.includes(kind));
}

function applySitesToBuffer(original, sites) {
  const out = Buffer.from(original);
  for (const site of sites) {
    if (site.kind !== STOCK) continue;
    if (site.offset < 0 || site.offset + site.patched.length > out.length) {
      throw new RangeError(`patch site 0x${site.offset.toString(16)} is outside the buffer`);
    }
    // Refuse to write if the bytes changed since analysis.
    if (site.stock && out.compare(site.stock, 0, site.stock.length, site.offset, site.offset + site.stock.length) !== 0) {
      throw new Error(`bytes at 0x${site.offset.toString(16)} changed during patching`);
    }
    site.patched.copy(out, site.offset);
  }
  return out;
}

module.exports = {
  STOCK,
  PATCHED,
  ALL_GATES,
  gatesForKind,
  applySitesToBuffer,
  matchX64HasValidAuth,
  matchX64HandleAuth,
  matchX64ValidateConsumerPlan,
  matchArmHasValidAuth,
  matchArmHandleAuth,
  armMovWReg,
  agyInnerGate,
};
