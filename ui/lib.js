// Not Al — DOM'a ve Tauri'ye dokunmayan saf yardımcılar. app.js kullanır, tests/ node ile test eder.

export const KIND = {
  md: 'md', markdown: 'md', txt: 'txt', pdf: 'pdf', docx: 'docx', csv: 'csv',
  xlsx: 'sheet', xls: 'sheet', xlsm: 'sheet', ods: 'sheet', html: 'html', htm: 'html',
  png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', svg: 'img', bmp: 'img',
  mp4: 'video', m4v: 'video', webm: 'video', mkv: 'video', mov: 'video', avi: 'video',
  ogv: 'video', wmv: 'video', flv: 'video', mpg: 'video', mpeg: 'video', '3gp': 'video',
};

export const ext = p => (p.match(/\.([^./]+)$/)?.[1] || '').toLowerCase();
export const base = p => p.slice(p.lastIndexOf('/') + 1);
export const dirname = p => p.slice(0, p.lastIndexOf('/')) || '/';
export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function resolve(dir, rel) {
  const parts = (rel.startsWith('/') ? rel : dir + '/' + rel).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..') out.pop(); else out.push(p);
  }
  return '/' + out.join('/');
}

// [[Not#Başlık|etiket]] hedefi → "Not.md#Başlık". Uzantı yalnız bilinen bir türse sayılır
// ("Toplantı 05.12" bir not adıdır, .12 uzantısı değil).
export function wikiHref(target) {
  const i = target.indexOf('#');
  const name = (i < 0 ? target : target.slice(0, i)).trim();
  const anchor = i < 0 ? '' : target.slice(i);
  if (!name) return anchor;
  return (KIND[ext(name)] ? name : name + '.md') + anchor;
}

// Başlık → kimlik: küçük harf, boşluk → "-", noktalama atılır.
export const slug = t => low(t).trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

// [[Not]] → [Not](<Not.md>),  ![[resim.png]] → ![](<resim.png>)
// Kod blokları ve satır içi kod (`...`) olduğu gibi kalır.
export const CODE_SPANS = /^[ \t]*(?:(?:[-*+]|\d+[.)]|>)[ \t]+)*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t>]*\1[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))|$)|(`+)[^`\n](?:[^\n]*?[^`\n])??\2(?!`)/gm;
// ==vurgu== → <mark>vurgu</mark>: açılış ve kapanış işaretinin yanı boşluk olamaz.
// Renk isteğe bağlı: =={g}vurgu== yeşil, =={r}vurgu== kırmızı, renksiz sarı.
export const HIGHLIGHT = /==(?:\{([gyr])\}\s*)?(?=\S)([^\n]*?\S)==/g;
export function wikify(text) {
  const conv = part => part
    .replace(/(!?)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (m, bang, target, label) => {
      target = target.trim();
      if (bang) return `![](<${target}>)`;
      return `[${label || target}](<${wikiHref(target)}>)`;
    })
    .replace(HIGHLIGHT, (m, color, body) => color ? `<mark class="hl-${color}">${body}</mark>` : `<mark>${body}</mark>`);
  let out = '', last = 0;
  for (const m of text.matchAll(CODE_SPANS)) {
    out += conv(text.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + conv(text.slice(last));
}

// Ayraç: ilk satırlarda tırnak dışında her satırda aynı sayıda geçen aday.
// Eşitlikte ; > sekme > , (Türkçe Excel ";" kullanır, ondalıkta "," vardır).
export function csvSep(text) {
  const sample = text.slice(0, 65536);
  let best = ',', bestScore = -1;
  for (const sep of [';', '\t', ',']) {
    const counts = [];
    let n = 0, q = false;
    for (let i = 0; i < sample.length && counts.length < 20; i++) {
      const c = sample[i];
      if (c === '"') q = !q;
      else if (!q && c === sep) n++;
      else if (!q && (c === '\n' || c === '\r')) {
        if (c === '\r' && sample[i + 1] === '\n') i++;
        counts.push(n); n = 0;
      }
    }
    if (n || !counts.length) counts.push(n);
    const first = counts[0];
    if (!first) continue;
    const same = counts.filter(x => x === first).length / counts.length;
    const score = same * 1000 + Math.min(first, 999);
    if (score > bestScore) { best = sep; bestScore = score; }
  }
  return best;
}
export const csvCell = (v, sep) => (v.includes(sep) || /["\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);

// RFC 4180'e yakın: tırnak yalnız alanın başında açılır (12" boru gibi değerler bozulmaz),
// CRLF / LF / yalnız CR satır sonları. raws: her kaydın dosyadaki özgün metni.
export function parseCsv(text, sep = csvSep(text)) {
  const rows = [], raws = [];
  let row = [], cell = '', q = false, start = true, rec = 0;
  const endRow = (i, skip) => {
    row.push(cell); rows.push(row); raws.push(text.slice(rec, i));
    row = []; cell = ''; start = true; rec = i + skip;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"' && start) { q = true; start = false; }
    else if (c === sep) { row.push(cell); cell = ''; start = true; }
    else if (c === '\n') endRow(i, 1);
    else if (c === '\r') { const crlf = text[i + 1] === '\n'; endRow(i, crlf ? 2 : 1); if (crlf) i++; }
    else { cell += c; start = false; }
  }
  if (text.length) endRow(text.length, 0);   // son kayıt (boş satır da olabilir)
  return { rows, raws };
}

// CSV belgesi: satırlar + dosyanın biçimi (ayraç, satır sonu, BOM, sondaki boş satır).
const csvRaw = new WeakMap();      // satır dizisi → [özgün metin, özgün değerler]
export function csvDoc(text) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = text.slice(bom.length);
  const sep = csvSep(body);
  const eol = body.includes('\r\n') ? '\r\n' : body.includes('\n') ? '\n' : body.includes('\r') ? '\r' : '\n';
  const tail = /(\r\n|\n|\r)$/.test(body) ? eol : '';
  const { rows, raws } = parseCsv(tail ? body.slice(0, -eol.length) : body, sep);
  rows.forEach((r, i) => csvRaw.set(r, [raws[i], [...r]]));
  if (!rows.length) rows.push(['']);
  return { rows, sep, eol, tail, bom, text };
}
export function csvText({ rows, sep, eol, tail, bom }) {
  return bom + rows.map(r => {
    const o = csvRaw.get(r);
    if (o && o[1].length === r.length && o[1].every((v, i) => v === r[i])) return o[0];
    return r.map(v => csvCell(v, sep)).join(sep);
  }).join(eol) + tail;
}

export const low = s => {
  let l = s.toLocaleLowerCase('tr');
  if (l.length !== s.length) l = Array.from(s, ch => { const x = ch.toLocaleLowerCase('tr'); return x.length === ch.length ? x : ch; }).join('');
  return l.replace(/ı/g, 'i');
};

// Sözdizimi: kelime kelime (hepsi aynı dosyada), "tam ifade", -hariç, yol:klasör, -yol:klasör,
// ya da tüm sorgu /düzenli ifade/.
export function parseQuery(raw) {
  const q = { terms: [], not: [], paths: [], notPaths: [], regex: null };
  // /düzenli ifade/ diğer süzgeçlerle birlikte kullanılabilir (içinde boşluk olabilir)
  const re = /(^|\s)\/((?:[^/\\\n]|\\.)+)\/(?=\s|$)/.exec(raw);
  if (re) { q.regex = re[2]; raw = raw.slice(0, re.index) + ' ' + raw.slice(re.index + re[0].length); }
  for (const tok of raw.match(/-?(?:yol:)?"[^"]*"?|\S+/gi) || []) {
    const neg = tok.length > 1 && tok[0] === '-';
    let x = neg ? tok.slice(1) : tok;
    const isPath = /^yol:/i.test(x);
    if (isPath) x = x.slice(4);
    x = x.replace(/^"/, '').replace(/"$/, '');
    if (!x) continue;
    if (isPath) (neg ? q.notPaths : q.paths).push(low(x));
    else (neg ? q.not : q.terms).push(x);
  }
  return q;
}

// Markdown başlıkları (kod blokları atlanır). pos: satırın metindeki konumu.
export function headingsOf(text) {
  const out = [];
  let fence = null, pos = 0;
  for (const line of text.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
    } else if (!fence) {
      const h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
      if (h && h[2]) {
        const label = h[2]
          .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, a, b) => b || a)
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/==(?:\{[gyr]\})?|\*\*|__|~~|`/g, '')
          .replace(/\*+/g, '');
        out.push({ level: h[1].length, text: label.trim() || h[2], pos });
      }
    }
    pos += line.length + 1;
  }
  return out;
}
