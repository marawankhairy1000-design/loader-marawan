'use strict';

/*
 * lib/obfuscate.js — MARAWAN LOADER v3
 * ---------------------------------------------------------------------------
 * حروف فقط · صفر أرقام · صفر رياضيات ظاهرة · شغال على روبلوكس/Luau
 *
 * الملف المخرَج (obfuscate) حروف إنجليزي فقط — ولا local ولا function ولا رموز:
 *     "suisozoapwowlsabcdefghijklmnopqr..."   ← a-z بس، مفيش أي شيء تاني
 *
 * الترتيب: مفتاح(64 حرف) + فحص(2 حرف) + الكود كله مشفر
 *
 * والملف المنفّذ بيبنيه /api/loader عن طريق wrap(letters):
 *     wrap("suisozoap...") → ملف فيه المفكّر + الحروف → loadstring ينفّذه
 *
 * التشفير (قوّي، دورين لكل بايت):
 *   الدور الأول: t = ( plain XOR K1[i%16] + (K1[(i*5+7)%16] + i) ) % 256
 *   الدور الثاني: e = ( t   XOR K2[i%16] + (K2[(i*3+11)%16] + 2i) ) % 256
 *   ثم ترميز كل بايت حرفين من a-z (قاعدة 26) → الملف كله حروف
 *
 * الصفر أرقام:
 *   - كل الثوابت مشتقة من طول نصوص ( #".." = 2 ، #"aaaaaaaa" = 8 ، ... )
 *   - كل الأسماء حروف عشوائية (مفيش _0x123 ولا bit32 فيه رقم)
 *   - XOR نفسه مبني بجدول جاهز مرة واحدة عند التشغيل
 *
 * فحص سلامة: مجموع البايتات % 256 → أي تعديل على الملف = رفض التنفيذ
 *
 * الاستخدام (من api/convert.js):
 *     const { obfuscate } = require('../lib/obfuscate');
 *     const code = obfuscate(rawCode);
 */

const ALPHA = 'abcdefghijklmnopqrstuvwxyz'; // 26 حرف
const KEY_LEN = 16; // طول كل مفتاح (جولتان → 32 بايت)
const KEY_LETTERS = KEY_LEN * 4; // 32 بايت × حرفين = 64 حرف
const FOLD_LETTERS = 2;         // قيمة الفحص = بايت واحد × حرفين

// كلمات محظورة عشان الأسماء العشوائية ما تكسرش الكود
const DENY = new Set([
  // keywords
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
  'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return',
  'then', 'true', 'until', 'while',
  // globals بنستخدمها بالاسم
  'string', 'table', 'math', 'loadstring', 'error', 'tostring', 'tonumber',
  'pcall', 'ipairs', 'pairs', 'type', 'next', 'select', 'unpack', 'require',
  'bit32', 'bit', 'coroutine', 'io', 'os', 'debug', 'print', 'assert',
  'game', 'wait', 'spawn', 'task', 'rawget', 'rawset', 'setmetatable',
  'getmetatable', 'load', 'dofile', 'collectgarbage',
]);

/* ------------------------------ utilities ------------------------------ */

function randomKeyBytes() {
  const key = new Array(KEY_LEN);
  for (let i = 0; i < KEY_LEN; i++) {
    key[i] = 1 + Math.floor(Math.random() * 255); // 1..255 (بدون NUL عشان الـ # يشتغل صح)
  }
  return key;
}

// كل بايت → حرفين من a-z ( hi = floor(b/26) ∈ 0..9 ، lo = b%26 )
function base26(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += ALPHA[Math.floor(b / 26)] + ALPHA[b % 26];
  }
  return out;
}

// دورين تشفير لكل بايت (مطابقين حرفياً للمفكّر في الجواه)
function encrypt(payload, k1, k2) {
  const n = payload.length;
  const out = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i++) {
    const t = ((payload[i] ^ k1[i % KEY_LEN]) + (k1[(i * 5 + 7) % KEY_LEN] + i)) % 256;
    out[i] = ((t ^ k2[i % KEY_LEN]) + (k2[(i * 3 + 11) % KEY_LEN] + i + i)) % 256;
  }
  return out;
}

// مجموع البايتات % 256 → قيمة الفحص (مطابقة للـ Lua بالظبط)
// بتتحسب على الكود الأصلي (payload) عشان أي تغيير في الملف يفشل الفحص
function foldSum(bytes) {
  let f = 0;
  for (let i = 0; i < bytes.length; i++) f = (f + bytes[i]) % 256;
  return f;
}

// أسماء مشتقة من المحتوى نفسه (PRNG محدّد) → نفس الحروف = نفس الملف المنفّض
// كلها حروف (4..6) ومش محظورة
function makeNames(seed) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rnd = () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const used = new Set();
  const next = () => {
    for (;;) {
      const len = 4 + Math.floor(rnd() * 3);
      let name = '';
      for (let i = 0; i < len; i++) name += ALPHA[Math.floor(rnd() * 26)];
      if (!DENY.has(name) && !used.has(name)) {
        used.add(name);
        return name;
      }
    }
  };
  return next;
}

/* --------------------------- stub generator ---------------------------- */

function buildStub(D, K, F) {
  const pick = makeNames(D + K + F);

  const n = {
    D: pick(), K: pick(), F: pick(), decoy: pick(),
    A: pick(), S: pick(), Z: pick(), T: pick(),
    b: pick(), c: pick(), d: pick(),
    Q: pick(), xa: pick(), xb: pick(), qr: pick(), qp: pick(),
    qh: pick(), qw: pick(), qy1: pick(), qy2: pick(),
    G: pick(), j: pick(), c7: pick(), c11: pick(),
    kA: pick(), kB: pick(), XT: pick(), YT: pick(),
    m: pick(), kb: pick(), ka: pick(), tb: pick(), tc: pick(),
    v: pick(), w: pick(),
    R: pick(), cnt: pick(), idx: pick(), pos: pick(), fld: pick(),
    eb: pick(), m1: pick(), ri2: pick(), rr: pick(), v1: pick(), t1: pick(),
    m2: pick(), ix: pick(), r2: pick(), u1: pick(), pl: pick(),
  };

  const L = [];
  const q = (s) => `"${s}"`;

  // — الكود المشفر كله حروف (أول سطر) —
  L.push(`local ${n.D}=${q(D)}`);
  L.push(`local ${n.K}=${q(K)}`);
  L.push(`local ${n.F}=${q(F)}`);
  L.push(`local ${n.decoy}="MARAWAN"`);

  // — الحروف والأرقام المشتقة من الطول (صفر أرقام) —
  L.push(`local ${n.A}=${q(ALPHA)}`);
  L.push(`local ${n.S}=${q(ALPHA.slice(0, 16))}`);
  L.push(`local ${n.Z}=#${n.S} * #${n.S}`); // 16*16 = 256

  // — بناء جدول: زوج حرفين → بايت (مرة واحدة) —
  L.push(`local ${n.T}={}`);
  L.push(`local ${n.b}=#""`);
  L.push(`while ${n.b} < ${n.Z} do`);
  L.push(`local ${n.c}=math.floor(${n.b} / #${n.A})`);
  L.push(`local ${n.d}=${n.b} % #${n.A}`);
  L.push(
    `${n.T}[string.sub(${n.A},${n.c} + #".",${n.c} + #".") .. ` +
    `string.sub(${n.A},${n.d} + #".",${n.d} + #".")]=string.char(${n.b})`
  );
  L.push(`${n.b}=${n.b} + #"."`);
  L.push(`end`);

  // — دالة XOR بدون أي رقم (8 دورات من طول نص) —
  L.push(`local function ${n.Q}(${n.xa},${n.xb})`);
  L.push(`local ${n.qr}=#"" local ${n.qp}=#"." local ${n.qh}=#"aaaaaaaa" local ${n.qw}=#".."`);
  L.push(`while ${n.qh} > #"" do`);
  L.push(`${n.qh}=${n.qh} - #"."`);
  L.push(`local ${n.qy1}=${n.xa} % ${n.qw} local ${n.qy2}=${n.xb} % ${n.qw}`);
  L.push(`if ${n.qy1} ~= ${n.qy2} then ${n.qr}=${n.qr} + ${n.qp} end`);
  L.push(`${n.xa}=(${n.xa} - ${n.qy1}) / ${n.qw} ${n.xb}=(${n.xb} - ${n.qy2}) / ${n.qw}`);
  L.push(`${n.qp}=${n.qp} + ${n.qp}`);
  L.push(`end`);
  L.push(`return ${n.qr}`);
  L.push(`end`);

  // — فك حروف المفتاح (32 بايت) —
  L.push(`local ${n.G}={}`);
  L.push(`local ${n.j}=#""`);
  L.push(`while ${n.j} < #${n.K} do`);
  L.push(`${n.G}[#${n.G} + #"."]=${n.T}[string.sub(${n.K},${n.j} + #".",${n.j} + #"..")]`);
  L.push(`${n.j}=${n.j} + #".."`);
  L.push(`end`);
  L.push(`${n.G}=table.concat(${n.G})`);
  L.push(`local ${n.c7}=#"aaaaaaa"`);
  L.push(`local ${n.c11}=#"bbbbbbbbbbb"`);
  L.push(`local ${n.kA}=string.sub(${n.G},#".",#${n.S})`);
  L.push(`local ${n.kB}=string.sub(${n.G},#${n.S} + #".",#${n.S} + #${n.S})`);

  // — جداول XOR جاهزة لكل موضع مفتاح (16 × 256) —
  L.push(`local ${n.XT}={}`);
  L.push(`local ${n.YT}={}`);
  L.push(`local ${n.m}=#""`);
  L.push(`while ${n.m} < #${n.kB} do`);
  L.push(`local ${n.kb}=string.byte(${n.kB},${n.m} + #".")`);
  L.push(`local ${n.tb}={} local ${n.v}=#""`);
  L.push(`while ${n.v} < ${n.Z} do`);
  L.push(`${n.tb}[${n.v}]=${n.Q}(${n.v},${n.kb})`);
  L.push(`${n.v}=${n.v} + #"."`);
  L.push(`end`);
  L.push(`${n.XT}[${n.m}]=${n.tb}`);
  L.push(`local ${n.ka}=string.byte(${n.kA},${n.m} + #".")`);
  L.push(`local ${n.tc}={} local ${n.w}=#""`);
  L.push(`while ${n.w} < ${n.Z} do`);
  L.push(`${n.tc}[${n.w}]=${n.Q}(${n.w},${n.ka})`);
  L.push(`${n.w}=${n.w} + #"."`);
  L.push(`end`);
  L.push(`${n.YT}[${n.m}]=${n.tc}`);
  L.push(`${n.m}=${n.m} + #"."`);
  L.push(`end`);

  // — الحلقة الرئيسية: زوج حرفين → بايت → فك الجولتين → الحرف الأصلي —
  L.push(`local ${n.R}={}`);
  L.push(`local ${n.cnt}=#"" local ${n.idx}=#"" local ${n.pos}=#"" local ${n.fld}=#""`);
  L.push(`while ${n.idx} < #${n.D} do`);
  L.push(`local ${n.eb}=string.byte(${n.T}[string.sub(${n.D},${n.idx} + #".",${n.idx} + #"..")])`);
  L.push(`local ${n.m1}=${n.pos} % #${n.kB}`);
  L.push(`local ${n.ri2}=(${n.pos} + ${n.pos} + ${n.pos} + ${n.c11}) % #${n.kB}`);
  L.push(`local ${n.rr}=string.byte(${n.kB},${n.ri2} + #".") + ${n.pos} + ${n.pos}`);
  L.push(`local ${n.v1}=(${n.eb} - ${n.rr}) % ${n.Z}`);
  L.push(`local ${n.t1}=${n.XT}[${n.m1}][${n.v1}]`);
  L.push(`local ${n.m2}=${n.pos} % #${n.kA}`);
  L.push(`local ${n.ix}=(${n.pos} + ${n.pos} + ${n.pos} + ${n.pos} + ${n.pos} + ${n.c7}) % #${n.kA}`);
  L.push(`local ${n.r2}=string.byte(${n.kA},${n.ix} + #".") + ${n.pos}`);
  L.push(`local ${n.u1}=(${n.t1} - ${n.r2}) % ${n.Z}`);
  L.push(`local ${n.pl}=${n.YT}[${n.m2}][${n.u1}]`);
  L.push(`${n.fld}=(${n.fld} + ${n.pl}) % ${n.Z}`);
  L.push(`${n.R}[${n.cnt} + #"."]=string.char(${n.pl})`);
  L.push(`${n.cnt}=${n.cnt} + #"."`);
  L.push(`${n.pos}=${n.pos} + #"."`);
  L.push(`${n.idx}=${n.idx} + #".."`);
  L.push(`end`);

  // — فحص السلامة —
  L.push(
    `if ${n.fld} ~= string.byte(${n.T}[string.sub(${n.F},#".",#"..")]) ` +
    `then error("MARAWAN: integrity check failed")end`
  );

  // — تنفيذ —
  L.push(`loadstring(table.concat(${n.R}))()`);

  return L.join('\n');
}

/* -------------------------------- API ---------------------------------- */

function obfuscate(source) {
  if (typeof source !== 'string') {
    throw new Error('obfuscate: source must be a string');
  }
  const payload = Buffer.from(source, 'utf8');
  const k1 = randomKeyBytes();
  const k2 = randomKeyBytes();
  const cipher = encrypt(payload, k1, k2);
  const D = base26(cipher);
  const K = base26(Buffer.from([...k1, ...k2]));
  const F = base26(Buffer.from([foldSum(payload)]));
  // الترتيب: مفتاح(64) + فحص(2) + الكود كله — كلها حروف a-z فقط
  return K + F + D;
}

/*
 * wrap(letters) — بيحوّل الحروف المشفرة لملف Lua جاهز للتنفيذ.
 * بتستخدمه /api/loader بعد ما يجيب الحروف من paste:
 *   الحروف (المضيف كحروف فقط) → ملف فيه المفكّر + الحروف → يشتغل على روبلوكس
 */
function wrap(letters) {
  if (typeof letters !== 'string' || !/^[a-z]+$/.test(letters)) {
    throw new Error('wrap: payload must be english letters only');
  }
  if (letters.length < KEY_LETTERS + FOLD_LETTERS) {
    throw new Error('wrap: payload too short');
  }
  const K = letters.slice(0, KEY_LETTERS);
  const F = letters.slice(KEY_LETTERS, KEY_LETTERS + FOLD_LETTERS);
  const D = letters.slice(KEY_LETTERS + FOLD_LETTERS);
  return buildStub(D, K, F);
}

module.exports = { obfuscate, wrap };
