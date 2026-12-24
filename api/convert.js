// POST /api/convert  →  { loadstring, note }
// loadstring(game:HttpGet("https://marawan-loader-obf.vercel.app/api/loader?src=NAME:pr_ID+pr_ID2"))()
//
// v2: تقسيم الملف المشفّر لقطع صغيرة (48KB) لأن:
//   - paste.rs بيرفض فوق ~80-100KB
//   - dpaste بيرفض فوق ~50-90KB
// والـ loader بيدمجهم تاني بالترتيب عبر '+' في بارامتر src.

const { obfuscate, wrap } = require('../lib/obfuscate'); // put obfuscate.js in /lib, NOT /api

const MY_DOMAIN = 'https://marawan-loader-obf.vercel.app';
const CHUNK_SIZE = 48000; // أقل من حدود الخدمات الاتنين
const MAX_CHUNKS = 40;    // ≈ 1.9MB ملف مشفّر ≈ سكربت ~930KB
const UPLOAD_TIMEOUT = 8000;

async function uploadPasteRs(code) {
  try {
    const r = await fetch('https://paste.rs/', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: code,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT),
    });
    if (r.ok) {
      const url = (await r.text()).trim();
      const m = url.match(/^https?:\/\/paste\.rs\/([A-Za-z0-9]+)$/);
      if (m) return { id: m[1], service: 'pr' };
    }
  } catch (e) { console.error('[paste.rs]', e.message); }
  return null;
}

async function uploadDpaste(code) {
  try {
    const r = await fetch('https://dpaste.com/api/v2/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        content: code,
        syntax: 'lua',
        expiry_days: '365',
      }),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT),
    });
    if (r.ok) {
      let url = (await r.text()).trim();
      const m = url.match(/^https?:\/\/dpaste\.com\/([A-Za-z0-9]+)(\.txt)?$/);
      if (m) return { id: m[1], service: 'dp' };
    }
  } catch (e) { console.error('[dpaste]', e.message); }
  return null;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  const rawCode = body.code || '';
  const rawName = (body.name || '').trim();

  if (!rawCode.trim()) {
    return res.status(400).json({ error: 'Please enter Lua code first' });
  }

  // Obfuscate BEFORE it ever touches a paste service, so the only thing
  // that ever leaves your server (and the only thing that's ever hosted
  // publicly) is the obfuscated version.
  let code;
  try {
    code = obfuscate(rawCode);
  } catch (e) {
    console.error('[obfuscate]', e.message);
    return res.status(500).json({ error: 'Obfuscation failed: ' + e.message });
  }

  // تقسيم الملف المشفّر لقطع صغيرة
  const chunks = [];
  for (let i = 0; i < code.length; i += CHUNK_SIZE) {
    chunks.push(code.slice(i, i + CHUNK_SIZE));
  }

  if (chunks.length > MAX_CHUNKS) {
    return res.status(413).json({
      error: `Script too large (max ~${Math.floor((CHUNK_SIZE * MAX_CHUNKS) / 2 / 1024)}KB)`,
    });
  }

  const safeName = rawName.replace(/[^A-Za-z0-9_-]/g, '');

  // رفع القطع بالترتيب — لو paste.rs فشل مرة بنسيبه ونكمّل على dpaste
  let preferPaste = true;
  const ids = [];
  for (let ci = 0; ci < chunks.length; ci++) {
    let uploaded = null;
    if (preferPaste) {
      uploaded = await uploadPasteRs(chunks[ci]);
      if (!uploaded) preferPaste = false; // circuit breaker
    }
    if (!uploaded) uploaded = await uploadDpaste(chunks[ci]);
    if (!uploaded) {
      // كل الرفعات فشلت → fallback للـ base64 لو الملف صغير
      // (بنلفّ الحروف بالمفكّر الأول عشان الملف اللي يوصل للإكسكيوتوار يكون منفّض)
      if (code.length <= 150000) {
        const runnable = wrap(code);
        const b64 = Buffer.from(runnable, 'utf-8').toString('base64');
        const dataUrl = `data:text/plain;base64,${b64}`;
        const loadstring = `loadstring(game:HttpGet("${dataUrl}"))()`;
        return res.status(200).json({
          loadstring,
          method: 'base64',
          note: '⚠️ Base64 fallback — obf by MARAWAN',
        });
      }
      return res.status(502).json({ error: 'Upload failed — try again or use a smaller script' });
    }
    ids.push(`${uploaded.service}_${uploaded.id}`);
  }

  const idStr = ids.join('+');
  const srcParam = safeName ? `${safeName}:${encodeURIComponent(idStr)}` : encodeURIComponent(idStr);
  const rawUrl = `${MY_DOMAIN}/api/loader?src=${srcParam}`;
  const loadstring = `loadstring(game:HttpGet("${rawUrl}"))()`;

  return res.status(200).json({
    loadstring,
    method: 'url',
    name: safeName || '',
    chunks: ids.length,
    note: ids.length > 1
      ? `✅ Ready (${ids.length} chunks) — obf by MARAWAN`
      : '✅ Ready — obf by MARAWAN',
  });
};
