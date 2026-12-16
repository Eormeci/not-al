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

const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;
// Dosya adındaki # başlık ayracı olmasın. %23 içeren gerçek adları bir kez çöz.
export function mdPath(path) {
  try { return decodeURI(path.replace(/%23/g, '#')); } catch { return path; }
}

export function mdLink(abs, path) {
  const dir = dirname(path);
  const rel = abs.startsWith(dir + '/') ? abs.slice(dir.length + 1) : abs;
  const target = rel.replace(/[%#<>\\|\r\n]/g, encodeURIComponent);
  const label = base(abs).replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&');
  return IMG.test(abs) ? '![](<'+target+'>)' : '['+label+'](<'+target+'>)';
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

// Markdown tabloları
const mdEsc = s => s.replace(/[\\|]/g, '\\$&');
export const mdRow = cells => '| ' + cells.map(mdEsc).join(' | ') + ' |';

export function pipeParts(text) {
  if (!text.includes('|')) return null;
  const parts = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === '\\' && (text[i + 1] === '|' || text[i + 1] === '\\')) {
      i++;
    } else if (i === text.length || text[i] === '|') {
      const raw = text.slice(start, i);
      // "|  |" içindeki iki boşluğun ortasına yaz, kaynakta "| değer |" kalsın.
      const from = start + (raw.trim() ? raw.length - raw.trimStart().length : Math.ceil(raw.length / 2));
      const to = Math.max(from, start + raw.trimEnd().length);
      parts.push({ from, to, text: raw.trim().replace(/\\([\\|])/g, '$1') });
      start = i + 1;
    }
  }
  if (parts.length < 2) return null; // yalnız kaçışlı çizgiler
  if (parts[0].text === '') parts.shift();
  if (parts.at(-1)?.text === '') parts.pop();
  return parts.length ? parts : null;
}

function pipeCells(text) {
  return pipeParts(text)?.map(part => part.text) ?? null;
}

export function readTables(doc) {
  const tables = [];
  let fence;
  for (let n = 1; n < doc.lines; n++) {
    const line = doc.line(n);
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      continue;
    }
    if (fence || /^( {4}|\t)/.test(line.text)) continue;
    const header = pipeCells(line.text);
    if (!header) continue;
    const separator = pipeCells(doc.line(n + 1).text);
    if (separator?.length !== header.length || !separator.every(cell => /^:?-+:?$/.test(cell))) continue;
    const rows = [header];
    let end = doc.line(++n).to;
    while (n < doc.lines) {
      const next = doc.line(n + 1);
      const cells = pipeCells(next.text);
      if (cells?.length !== header.length) break;
      rows.push(cells);
      end = next.to;
      n++;
    }
    tables.push({ from: line.from, to: end, rows });
  }
  return tables;
}

// Tablo nasıl çizilsin: imleç içindeyse 'source' (ham Markdown), bütünüyle seçiliyse 'selected', yoksa 'cells'.
// Seçimin yalnız kenara değmesi tabloyu açmaz. Tabloyla başlayan not ilk açıldığında (imleç 0) hücreli kalır.
export function tableMode(table, from, to) {
  if (from === to) return from && from >= table.from && from <= table.to ? 'source' : 'cells';
  if (from <= table.from && to >= table.to) return 'selected';
  return from < table.to && to > table.from ? 'source' : 'cells';
}

// Fareyle sürüklenen seçimin ucu tablonun yakın kenarındaysa uzak kenarına taşı.
export function wholeTableDrag(tables, anchor, head) {
  for (const t of tables) {
    if (anchor < t.from && head >= t.from && head < t.to) return t.to;
    if (anchor > t.to && head <= t.to && head > t.from) return t.from;
  }
  return head;
}

// Hücreyi değiştirirken komşulara ve mevcut hizalama boşluklarına dokunma.
export function tableCellChange(line, column, value) {
  const part = pipeParts(line)?.[column];
  const text = value.replace(/[\r\n]+/g, ' ').trim();
  if (!part || part.text === text) return null;
  let insert = mdEsc(text);
  if (!insert) {
    if (!line.slice(0, part.from).trim()) insert = '| ';
    if (!line.slice(part.to).trim()) insert += ' |';
  }
  return { from: part.from, to: part.to, insert };
}

// ---------- takvim ----------
// Planlar kasadaki Takvim.md'de: "- 2026-12-17 14:30 Toplantı" ya da saatsiz "- 2026-12-18 Fatura öde".
// Kurallar src-tauri/src/takvim.rs `parse_line` ile aynı olmalı (uyarıları o verir).
const two = n => String(n).padStart(2, '0');
export const dayKey = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const keyDate = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

export function parsePlans(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*-\s+(\d{4}-\d\d-\d\d)\s+(\S.*?)\s*$/.exec(raw);
    if (!m || dayKey(keyDate(m[1])) !== m[1]) continue;
    const t = /^(\d\d:\d\d)\s+(\S.*)$/.exec(m[2]);
    const timed = t && validTime(t[1]);
    out.push({ day: m[1], time: timed ? t[1] : '', text: timed ? t[2] : m[2], raw });
  }
  // saatsiz planlar günün başında
  return out.sort((a, b) => (a.day + a.time < b.day + b.time ? -1 : a.day + a.time > b.day + b.time ? 1 : 0));
}

// "14:30 Toplantı", "9:00 Spor", "14.30 Toplantı" ya da yalnız "Fatura öde". Boşsa null, saat geçersizse hata.
export function parsePlanInput(s) {
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const m = /^(\d{1,2}:\d\d|\d\d\.\d\d)(?: (.*))?$/.exec(s);
  if (!m) return { time: '', text: s };
  const time = m[1].replace('.', ':').padStart(5, '0');
  if (!validTime(time)) throw new Error('Geçersiz saat: ' + m[1]);
  if (!m[2]) throw new Error('Saatten sonra planı yaz: ' + time + ' Toplantı');
  return { time, text: m[2] };
}

export const planLine = p => `- ${p.day} ${p.time ? p.time + ' ' : ''}${p.text}`;

// Planı tarih sırasındaki yerine ekler; dosyadaki diğer satırlara dokunmaz.
export function addPlan(text, plan) {
  if (!text.trim()) text = '# Takvim\n\n';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const key = plan.day + plan.time;
  let at = -1, last = -1;
  lines.forEach((l, i) => {
    const [p] = parsePlans(l);
    if (!p) return;
    last = i;
    if (at < 0 && p.day + p.time > key) at = i;
  });
  if (at < 0) at = last >= 0 ? last + 1 : lines.length - (lines.at(-1) === '' ? 1 : 0);
  lines.splice(at, 0, planLine(plan));
  const out = lines.join(eol);
  return out.endsWith('\n') ? out : out + eol;
}

// Satırı siler; dosya bu arada değişip satır kaybolduysa null.
export function removePlan(text, raw) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const i = lines.indexOf(raw);
  if (i < 0) return null;
  lines.splice(i, 1);
  return lines.join(eol);
}

// Ayın günleri, pazartesiden başlayan 6 hafta (ay değişince altındaki liste kaymasın).
export function monthDays(year, month) {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => dayKey(new Date(year, month, 1 - lead + i)));
}

// Plana kalan süre: "12 dk", "3 sa", "yarın", "5 gün". Geçtiyse ''.
export function untilPlan(p, now) {
  const days = Math.round((keyDate(p.day) - keyDate(dayKey(now))) / 864e5);
  if (days < 0) return '';
  if (days === 1) return 'yarın';
  if (days > 1) return `${days} gün`;
  if (!p.time) return 'bugün';
  const [h, m] = p.time.split(':').map(Number);
  const left = h * 60 + m - now.getHours() * 60 - now.getMinutes();
  if (left < 0) return '';
  return left === 0 ? 'şimdi' : left < 60 ? `${left} dk` : `${Math.floor(left / 60)} sa${left % 60 ? ` ${left % 60} dk` : ''}`;
}
