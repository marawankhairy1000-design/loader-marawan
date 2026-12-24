'use strict';

/*
 * lib/obfuscate.js — MARAWAN LOADER
 * ---------------------------------------------------------------------------
 * يحوّل أي كود Lua إلى ملف واحد مشفّر + مفكّ (decoder stub) يشتغل على بيئة
 * روبلوكس / Luau (الإكسكيوتوارات) مباشرةً بدون أي مكتبات خارجية.
 *
 * التشفير لكل بايت:
 *     enc = ( (plain XOR key[i % 16]) + roll(i) ) % 256
 * حيث:
 *     roll(i) = ( key[(i*5+7) % 16] + i*13 ) % 256   ← مفتاح + موضع (rolling)
 *
 * المميزات:
 *   - Lua 5.1 / Luau آمن بالكامل (بدون goto، بدون //=، بدون integer division)
 *   - fallback للـ XOR: bit32 → bit → تنفيذ arithmetic بحت (يعمل في أي مكان)
 *   - فحص سلامة (integrity checksum) قبل التنفيذ → أي تعديل على الكود يفشل
 *   - أسماء متغيّرة عشوائية كل مرة + مخرجات منسّقة (pretty-printed)
 *   - يدعم UTF-8 (عربي/إيموجي) والكود الطويل
 *
 * الاستخدام (من api/convert.js):
 *     const { obfuscate } = require('../lib/obfuscate');
 *     const code = obfuscate(rawCode);
 */

const KEY_LEN = 16;          // طول المفتاح (بايت)
const HEX_CHUNK = 128;       // عدد محارف hex في كل سطر (سطر ≈ 140 محرف)
// modulus صغير عشان (sum*31+byte) يفضل ≤ 2^31 في كل الـ VMs
// (فنجري وبعض المحاكيات بيعملوا ضرب int32 → القيم الكبيرة بتتقطع)
const CHECK_MOD = 16777216;  // = 2^24

/* ------------------------------ utilities ------------------------------ */

function randomKey() {
  const key = new Array(KEY_LEN);
  for (let i = 0; i < KEY_LEN; i++) {
    key[i] = 1 + Math.floor(Math.random() * 255); // 1..255
  }
  return key;
}

function encryptBytes(payload, key) {
  const out = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) {
    const k = key[i % KEY_LEN];
    const roll = (key[(i * 5 + 7) % KEY_LEN] + i * 13) % 256;
    out[i] = ((payload[i] ^ k) + roll) % 256;
  }
  return out;
}

function checksum(payload) {
  let sum = 0;
  for (let i = 0; i < payload.length; i++) {
    sum = (sum * 31 + payload[i]) % CHECK_MOD;
  }
  return sum;
}

// أسماء عشوائية بستايل hex كل مرة (مفيش تكرار جوه نفس الملف)
function makeNames() {
  const used = new Set();
  const next = () => {
    let name;
    do {
      name = '_0x' + Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
    } while (used.has(name));
    used.add(name);
    return name;
  };
  return {
    bxor: next(), decoy: next(), key: next(), hex: next(),
    bytes: next(), len: next(), iter: next(), enc: next(),
    pos: next(), k: next(), roll: next(), src: next(),
    sum: next(), i: next(),
  };
}

/* --------------------------- stub generator ---------------------------- */

function buildStub(key, encBytes, sum) {
  const n = makeNames();
  const lines = [];

  // 1) دالة XOR: bit32 (Luau) ← bit (LuaJIT) ← تنفيذ arithmetic احتياطي
  lines.push(
    `local ${n.bxor}=(bit32 and bit32.bxor)or(bit and bit.bxor)or function(a,b) ` +
    `local r,p=0,1 for _=1,8 do local x,y=a%2,b%2 if x~=y then r=r+p end ` +
    `a=math.floor((a-x)/2) b=math.floor((b-y)/2) p=p*2 end return r end`
  );

  // 2) سطر زخرفي (مش بيتأثر بالتنفيذ)
  lines.push(`local ${n.decoy}="MARAWAN"`);

  // 3) جدول المفتاح (16 رقم، موزّع على أكثر من سطر)
  const keyChunks = [];
  for (let i = 0; i < key.length; i += 8) keyChunks.push(key.slice(i, i + 8).join(','));
  lines.push(`local ${n.key}={${keyChunks.join(',\n')}}`);

  // 4) حلقة فك التشفير: كل قطعة hex في do-block مستقل
  //    (بدون سلاسل ".." طويلة → الـ parser مبيوقعش على أي بيئة)
  lines.push(`local ${n.bytes}={}`);
  lines.push(`local ${n.len}=0`);
  const hex = encBytes.toString('hex');
  for (let i = 0; i < hex.length; i += HEX_CHUNK) {
    const chunk = hex.slice(i, i + HEX_CHUNK);
    lines.push(`do local h="${chunk}"`);
    lines.push(`for it in h:gmatch("%x%x")do`);
    lines.push(`local e=tonumber(it,16)`);
    lines.push(`local p=${n.len}`);
    lines.push(`local k=${n.key}[p%#${n.key}+1]`);
    lines.push(`local r=(${n.key}[(p*5+7)%#${n.key}+1]+p*13)%256`);
    lines.push(`${n.len}=${n.len}+1`);
    lines.push(`${n.bytes}[${n.len}]=string.char(${n.bxor}((e-r)%256,k))`);
    lines.push(`end end`);
  }

  // 5) تجميع النص الأصلي
  lines.push(`local ${n.src}=table.concat(${n.bytes})`);

  // 6) فحص السلامة — أي تعديل على الكود المضيف يمنع التنفيذ
  lines.push(`local ${n.sum}=0`);
  lines.push(
    `for ${n.i}=1,#${n.src} do ` +
    `${n.sum}=(${n.sum}*31+string.byte(${n.src},${n.i}))%${CHECK_MOD} end`
  );
  lines.push(`if ${n.sum}~=${sum} then error("MARAWAN: integrity check failed")end`);

  // 7) تنفيذ الكود الأصلي
  lines.push(`loadstring(${n.src})()`);

  return lines.join('\n');
}

/* -------------------------------- API ---------------------------------- */

function obfuscate(source) {
  if (typeof source !== 'string') {
    throw new Error('obfuscate: source must be a string');
  }
  const payload = Buffer.from(source, 'utf8');
  const key = randomKey();
  const enc = encryptBytes(payload, key);
  const sum = checksum(payload);
  return buildStub(key, enc, sum);
}

module.exports = { obfuscate, KEY_LEN, CHECK_MOD };
