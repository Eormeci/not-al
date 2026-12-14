// ui/lib.js saf yardımcılarının testleri: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KIND, ext, base, dirname, esc, resolve, low, slug, wikiHref, wikify,
  csvSep, csvCell, parseCsv, csvDoc, csvText, parseQuery, headingsOf,
} from '../ui/lib.js';

test('yol yardımcıları', () => {
  assert.equal(ext('/a/b/Not.MD'), 'md');
  assert.equal(ext('/a/b.c/README'), '');
  assert.equal(ext('/a/.gizli'), 'gizli');
  assert.equal(base('/a/b/c.txt'), 'c.txt');
  assert.equal(dirname('/a/b/c.txt'), '/a/b');
  assert.equal(dirname('/c.txt'), '/');
  assert.equal(resolve('/v/notlar', '../ekler/./r.png'), '/v/ekler/r.png');
  assert.equal(resolve('/v/notlar', '/mutlak/x.md'), '/mutlak/x.md');
  assert.equal(resolve('/v', '../../..'), '/');
  assert.equal(esc('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
});

test('KIND her video ve tablo uzantısını tanır', () => {
  for (const x of ['mp4', 'webm', 'mkv', 'mov', '3gp']) assert.equal(KIND[x], 'video');
  for (const x of ['xlsx', 'xls', 'xlsm', 'ods']) assert.equal(KIND[x], 'sheet');
  assert.equal(KIND.markdown, 'md');
  assert.equal(KIND.zip, undefined);
});

test('low: Türkçe büyük/küçük harf ve ı/i katlanır, uzunluk korunur', () => {
  assert.equal(low('IŞIK İzmir'), 'işik izmir');
  assert.equal(low('ılık'), 'ilik');
  const s = 'İİİ ABC';
  assert.equal(low(s).length, s.length);
});

test('slug', () => {
  assert.equal(slug('Toplantı Notları: 2024!'), 'toplanti-notlari-2024');
  assert.equal(slug('  Çok   boşluk  '), 'çok-boşluk');
});

test('wikiHref: bilinmeyen uzantı not adıdır', () => {
  assert.equal(wikiHref('Not'), 'Not.md');
  assert.equal(wikiHref('Toplantı 05.12'), 'Toplantı 05.12.md');
  assert.equal(wikiHref('rapor.pdf'), 'rapor.pdf');
  assert.equal(wikiHref('Not#Başlık'), 'Not.md#Başlık');
  assert.equal(wikiHref('#Yalnız başlık'), '#Yalnız başlık');
});

test('wikify: bağlantılar, resimler, vurgu; kod olduğu gibi kalır', () => {
  assert.equal(wikify('bak [[Not]]'), 'bak [Not](<Not.md>)');
  assert.equal(wikify('[[Not|etiket]]'), '[etiket](<Not.md>)');
  assert.equal(wikify('![[resim.png]]'), '![](<resim.png>)');
  assert.equal(wikify('==sarı== =={g}yeşil=='), '<mark>sarı</mark> <mark class="hl-g">yeşil</mark>');
  assert.equal(wikify('== boşluk=='), '== boşluk==');
  assert.equal(wikify('`[[kod]]` [[a]]'), '`[[kod]]` [a](<a.md>)');
  const fenced = '```\n[[içeride]]\n==x==\n```\n[[dışarıda]]';
  assert.equal(wikify(fenced), '```\n[[içeride]]\n==x==\n```\n[dışarıda](<dışarıda.md>)');
  // kapanmamış blok dosya sonuna kadar kod sayılır
  assert.equal(wikify('```\n[[a]]'), '```\n[[a]]');
});

test('csvSep: ; > sekme > , ve tırnak içi sayılmaz', () => {
  assert.equal(csvSep('a;b;c\n1;2;3\n'), ';');
  assert.equal(csvSep('a,b\n1,2\n'), ',');
  assert.equal(csvSep('a\tb\n1\t2'), '\t');
  assert.equal(csvSep('ad;tutar\nx;"1,5"\ny;"2,5"\n'), ';');
  assert.equal(csvSep('"a;b",c\n"d;e",f\n'), ',');
  assert.equal(csvSep('tek'), ',');
});

test('csvCell tırnaklar', () => {
  assert.equal(csvCell('düz', ','), 'düz');
  assert.equal(csvCell('a,b', ','), '"a,b"');
  assert.equal(csvCell('12" boru', ';'), '"12"" boru"');
  assert.equal(csvCell('iki\nsatır', ';'), '"iki\nsatır"');
});

test('parseCsv: tırnak, çift tırnak, satır sonları, 12" boru', () => {
  const { rows } = parseCsv('a,"b,c","d""e"\r\n12" boru,x\ry\n', ',');
  assert.deepEqual(rows, [['a', 'b,c', 'd"e'], ['12" boru', 'x'], ['y'], ['']]);
  assert.deepEqual(parseCsv('"çok\nsatırlı",2', ',').rows, [['çok\nsatırlı', '2']]);
  assert.deepEqual(parseCsv('', ',').rows, []);
});

test('csvDoc → csvText: dokunulmayan dosya bayt bayt aynı', () => {
  const samples = [
    'a;b\r\n1;"2;3"\r\n',
    '﻿ad,soyad\nAli,"Veli ""V"""\n',
    'x\ty\n1\t2',
    'a,b\n\n1,2\n',
    'tuhaf,  "boşluklu" ,son\n',
  ];
  for (const s of samples) assert.equal(csvText(csvDoc(s)), s, JSON.stringify(s));
});

test('csvDoc → csvText: yalnız düzenlenen satır yeniden yazılır, biçim korunur', () => {
  const doc = csvDoc('﻿a;b\r\n"x";  y  \r\n1;2\r\n');
  assert.equal(doc.sep, ';');
  assert.equal(doc.eol, '\r\n');
  assert.equal(doc.bom, '﻿');
  doc.rows[2][1] = 'iki;nokta';
  assert.equal(csvText(doc), '﻿a;b\r\n"x";  y  \r\n1;"iki;nokta"\r\n');
  doc.rows.push(['yeni', 'satır']);
  assert.ok(csvText(doc).endsWith('\r\nyeni;satır\r\n'));
});

test('csvDoc: boş dosya tek boş hücre', () => {
  assert.deepEqual(csvDoc('').rows, [['']]);
});

test('parseQuery', () => {
  assert.deepEqual(parseQuery('elma armut'), { terms: ['elma', 'armut'], not: [], paths: [], notPaths: [], regex: null });
  const q = parseQuery('"tam ifade" -hariç yol:Projeler -yol:"Eski Notlar" /a\\/b+c/');
  assert.deepEqual(q.terms, ['tam ifade']);
  assert.deepEqual(q.not, ['hariç']);
  assert.deepEqual(q.paths, ['projeler']);
  assert.deepEqual(q.notPaths, ['eski notlar']);
  assert.equal(q.regex, 'a\\/b+c');
  assert.equal(parseQuery('/içinde boşluk var/').regex, 'içinde boşluk var');
  assert.deepEqual(parseQuery('- "" yol:').terms, ['-']);
  assert.deepEqual(parseQuery('"kapanmamış ifade').terms, ['kapanmamış ifade']);
});

test('headingsOf: kod blokları atlanır, biçim işaretleri temizlenir', () => {
  const text = [
    '# Bir',
    '```md',
    '# kod içi',
    '```',
    '## **Kalın** [[Not|etiket]] ##',
    '#etiket değil',
    '~~~',
    '## yine kod',
    '```',
    '## hâlâ kod (``` ~~~ ile kapanmaz)',
    '~~~',
    '   ### girintili `kod` [bağ](x.md)',
    '    # dört boşluk: kod bloğu, ama burada da başlık sayılmaz',
  ].join('\n');
  const h = headingsOf(text);
  assert.deepEqual(h.map(x => [x.level, x.text]), [
    [1, 'Bir'], [2, 'Kalın etiket'], [3, 'girintili kod bağ'],
  ]);
  assert.equal(text.slice(h[1].pos, h[1].pos + 2), '##');
});
