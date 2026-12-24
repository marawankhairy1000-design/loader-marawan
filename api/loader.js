// GET /api/loader?src=NAME:pr_XXXX            (قطعة واحدة — الصيغة القديمة)
// GET /api/loader?src=NAME:pr_A+pr_B+dp_C     (أكتر قطعة — بنجمّعهم بالترتيب)
//
// المحتوى المضيف = حروف a-z فقط (الصيغة الجديدة) → الـ loader بيلفّها بالمفكّر
// ويرجّع ملف Lua جاهز للتنفيذ. المحتوى القديم (local ...) بيرجع زي ما هو.

const { wrap } = require('../lib/obfuscate');

const SIGNATURE = '-- obf by MARAWAN\n\n';

const SERVICES = {
  pr: { base: 'https://paste.rs/',   suffix: ''     },
  dp: { base: 'https://dpaste.com/', suffix: '.txt' },
};

const MAX_PARTS = 50;

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const src = String(req.query.src || '').trim();
  if (!src) {
    return res.status(400).send(SIGNATURE + '-- error: missing src parameter');
  }

  // لو في ':' → الجزء قبلها اسم (نتجاهله)، الباقي هو المعرّفات
  let idPart = src;
  const colonIdx = src.indexOf(':');
  if (colonIdx !== -1) {
    idPart = src.substring(colonIdx + 1);
  }

  // قطعة واحدة أو أكتر مفصولين بـ '+'
  const ids = idPart.split('+').filter(Boolean);
  if (!ids.length || ids.length > MAX_PARTS) {
    return res.status(400).send(SIGNATURE + '-- error: invalid src format');
  }

  const urls = [];
  for (const id of ids) {
    const m = id.match(/^(pr|dp)_([A-Za-z0-9]+)$/);
    if (!m) {
      return res.status(400).send(SIGNATURE + '-- error: invalid src format');
    }
    const [, serviceKey, remoteId] = m;
    const svc = SERVICES[serviceKey];
    urls.push(`${svc.base}${remoteId}${svc.suffix}`);
  }

  try {
    // بنجيب كل القطع ونجمّعهم بالترتيب اللي وصلناه
    const texts = await Promise.all(
      urls.map(async (url) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
    );
    const content = texts.join('');

    // الصيغة الجديدة: محتوى حروف فقط → نلفّه بالمفكّر هنا على السيرفر
    let body = content;
    if (/^[a-z]+$/.test(content)) {
      try {
        body = wrap(content);
      } catch (e) {
        return res.status(500).send(SIGNATURE + '-- error: ' + e.message);
      }
    }

    return res.status(200).send(SIGNATURE + body);
  } catch (e) {
    return res.status(500).send(SIGNATURE + `-- error: ${e.message}`);
  }
};
