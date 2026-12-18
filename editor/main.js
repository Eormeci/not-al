// Not Al — canlı önizlemeli Markdown düzenleyici (CodeMirror 6).
// `npm run editor` ile ui/vendor/editor.js olarak paketlenir.
import { EditorState, StateField, StateEffect, Prec, Transaction, Facet } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, WidgetType, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';
import { markdownKeymap } from '@codemirror/lang-markdown';
import { mdRow, pipeParts, readTables, tableCellChange, tableMode, wholeTableDrag } from '../ui/lib.js';
import { noteMarkdown } from './markdown.js';
import { syntaxTree, syntaxHighlighting, HighlightStyle, LanguageDescription, LanguageSupport, StreamLanguage,
  codeFolding, foldable, foldEffect, unfoldEffect, foldedRanges, foldAll, unfoldAll } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { java } from '@codemirror/lang-java';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { sql } from '@codemirror/lang-sql';
import { cpp } from '@codemirror/lang-cpp';
import { rust } from '@codemirror/lang-rust';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { tags as t } from '@lezer/highlight';

// ---------- satır içi stiller ----------
const style = HighlightStyle.define([
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--acc)' },
  { tag: t.url, color: 'var(--dim)' },
  { tag: t.monospace, fontSize: '.9em' },
  { tag: t.processingInstruction, color: 'var(--dim)' },
  { tag: t.heading, fontWeight: '700' },
  { tag: t.quote, color: '#57606a' },
  { tag: t.contentSeparator, color: 'var(--dim)' },
  // kod bloklarındaki sözdizimi renkleri
  { tag: [t.keyword, t.moduleKeyword, t.controlKeyword, t.operatorKeyword, t.self, t.modifier], color: '#a626a4' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character, t.attributeValue], color: '#0a7d33' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6e7781', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.null, t.atom, t.integer, t.float], color: '#0550ae' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: '#8250df' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: '#953800' },
  { tag: [t.propertyName, t.attributeName, t.definition(t.propertyName)], color: '#0550ae' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: '#64707d' },
  { tag: t.invalid, color: '#cf222e' },
]);

// ---------- kod bloklarında dil desteği ----------
const stream = mode => new LanguageSupport(StreamLanguage.define(mode));
const codeLanguages = [
  LanguageDescription.of({ name: 'bash', alias: ['sh', 'zsh', 'shell', 'console'], support: stream(shell) }),
  LanguageDescription.of({ name: 'python', alias: ['py'], support: python() }),
  LanguageDescription.of({ name: 'java', support: java() }),
  LanguageDescription.of({ name: 'javascript', alias: ['js', 'jsx', 'mjs'], support: javascript() }),
  LanguageDescription.of({ name: 'typescript', alias: ['ts', 'tsx'], support: javascript({ typescript: true, jsx: true }) }),
  LanguageDescription.of({ name: 'json', alias: ['jsonc'], support: json() }),
  LanguageDescription.of({ name: 'html', alias: ['htm', 'xml', 'svg'], support: html() }),
  LanguageDescription.of({ name: 'css', support: css() }),
  LanguageDescription.of({ name: 'sql', support: sql() }),
  LanguageDescription.of({ name: 'cpp', alias: ['c', 'cc', 'c++', 'h', 'hpp'], support: cpp() }),
  LanguageDescription.of({ name: 'rust', alias: ['rs'], support: rust() }),
  LanguageDescription.of({ name: 'yaml', alias: ['yml'], support: stream(yaml) }),
];
const langLabel = info => (info.trim().split(/\s+/)[0] || '')
  .replace(/^language-/, '').replace(/^\{?\.?/, '').replace(/\}$/, '').toLowerCase();

// ---------- widget'lar ----------
class ImageWidget extends WidgetType {
  constructor(src, alt) { super(); this.src = src; this.alt = alt; }
  eq(o) { return o.src === this.src; }
  toDOM(view) {
    const img = document.createElement('img');
    img.className = 'cm-img';
    img.src = this.src;
    img.alt = this.alt;
    // tıklayınca kaynağı göster (imleci resmin satırına koy)
    img.addEventListener('mousedown', e => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(img) } });
      view.focus();
    });
    return img;
  }
  ignoreEvent() { return true; }
}

class CheckWidget extends WidgetType {
  constructor(on) { super(); this.on = on; }
  eq(o) { return o.on === this.on; }
  toDOM(view) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-check';
    box.checked = this.on;
    box.addEventListener('mousedown', e => {
      e.preventDefault();
      const pos = view.posAtDOM(box);          // "[ ]" başlangıcı
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.on ? ' ' : 'x' } });
    });
    return box;
  }
  ignoreEvent() { return true; }
}

class TextWidget extends WidgetType {
  constructor(text, cls) { super(); this.text = text; this.cls = cls; }
  eq(o) { return o.text === this.text && o.cls === this.cls; }
  toDOM() {
    const s = document.createElement('span');
    s.className = this.cls;
    s.textContent = this.text;
    return s;
  }
}

// kapalı kod bloğunun üst şeridi: dil etiketi (solda) + "Kopyala" düğmesi (sağda)
class CodeLangWidget extends WidgetType {
  constructor(lang, code, onCopy) { super(); this.lang = lang; this.code = code; this.onCopy = onCopy; }
  eq(o) { return o.lang === this.lang && o.code === this.code; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-cb-lang';
    if (this.lang) {
      const t = document.createElement('span');
      t.textContent = this.lang;
      s.append(t);
    }
    if (this.code) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cm-cb-copy';
      b.textContent = 'Kopyala';
      b.title = 'Kodu kopyala';
      b.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        this.onCopy?.(this.code);
      });
      s.append(b);
    }
    return s;
  }
}

const bullet = Decoration.replace({ widget: new TextWidget('•', 'cm-bullet') });
const hrWidget = Decoration.replace({ widget: new TextWidget('', 'cm-hr') });
const hidden = Decoration.replace({});

// ---------- callout: > [!note] Başlık ----------
export const CALLOUT = {
  note: ['blue', 'Not'], info: ['blue', 'Bilgi'], todo: ['blue', 'Yapılacak'],
  abstract: ['cyan', 'Özet'], summary: ['cyan', 'Özet'], tldr: ['cyan', 'Özet'],
  tip: ['green', 'İpucu'], hint: ['green', 'İpucu'], important: ['cyan', 'Önemli'],
  success: ['green', 'Başarılı'], check: ['green', 'Tamam'], done: ['green', 'Bitti'],
  question: ['orange', 'Soru'], help: ['orange', 'Yardım'], faq: ['orange', 'SSS'],
  warning: ['orange', 'Uyarı'], caution: ['orange', 'Dikkat'], attention: ['orange', 'Dikkat'],
  failure: ['red', 'Başarısız'], fail: ['red', 'Başarısız'], missing: ['red', 'Eksik'],
  danger: ['red', 'Tehlike'], error: ['red', 'Hata'], bug: ['red', 'Hata'],
  example: ['purple', 'Örnek'], quote: ['gray', 'Alıntı'], cite: ['gray', 'Alıntı'],
};
export const calloutOf = type => CALLOUT[type.toLowerCase()] || ['blue', type.charAt(0).toUpperCase() + type.slice(1)];
const CALLOUT_RE = /^(\s*>\s?)\[!([\w-]+)\][+-]?( ?)(.*)$/;

// Scroll sırasında görünür alan her karede değişir. Dekorasyonları yalnız
// görünür satırlar için kurmak yerine üstten/alttan bir miktar payla (overscan)
// kurup kaydırma bu aralığın içindeyken yeniden hesaplamayı atlıyoruz.
const OVERSCAN_LINES = 80;

function visibleCover(view) {
  const { state } = view;
  let folded = false;
  foldedRanges(state).between(0, state.doc.length, () => { folded = true; return false; });
  if (folded) return view.visibleRanges;
  const { doc } = state;
  return view.visibleRanges.map(({ from, to }) => {
    const a = Math.max(1, doc.lineAt(from).number - OVERSCAN_LINES);
    const b = Math.min(doc.lines, doc.lineAt(to).number + OVERSCAN_LINES);
    return { from: doc.line(a).from, to: doc.line(b).to };
  });
}

function coveredBy(cover, ranges) {
  return ranges.every(({ from, to }) => cover.some(c => c.from <= from && c.to >= to));
}

// ---------- canlı önizleme ----------
function livePreview(opts) {
  const build = (view, ranges = view.visibleRanges) => {
    const { state } = view;
    const doc = state.doc;
    const selection = state.selection.main;
    const first = view.hasFocus ? doc.lineAt(selection.from).number : 0;
    const last = view.hasFocus ? doc.lineAt(selection.to).number : 0;
    // a..b aralığının kapsadığı satırlardan biri seçimle kesişiyorsa öğe "aktif":
    // kaynağı göster. (Çok satırlı öğelerde yalnızca ilk satıra bakmak yetmez.)
    const on = (a, b = a) => {
      if (!first) return false;
      return doc.lineAt(b).number >= first && doc.lineAt(a).number <= last;
    };
    const out = [];
    // ViewPlugin'den gelen replace dekorasyonu satır sonunu aşamaz (CodeMirror
    // RangeError fırlatır). Gizleme satır satır bölünür; widget'lı replace ise
    // satır sonunu aşıyorsa hiç eklenmez.
    const crosses = (a, b) => b > doc.lineAt(a).to;
    const hide = (a, b) => {
      while (a < b) {
        const end = Math.min(b, doc.lineAt(a).to);
        if (end > a) out.push(hidden.range(a, end));
        a = end + 1;
      }
    };
    const replace = (deco, a, b) => {
      if (b > a && !crosses(a, b)) { out.push(deco.range(a, b)); return true; }
      return false;
    };
    const line = (pos, cls) => out.push(Decoration.line({ class: cls }).range(doc.lineAt(pos).from));
    const mark = (a, b, spec) => { if (b > a) out.push(Decoration.mark(spec).range(a, b)); };
    const space = p => (doc.sliceString(p, p + 1) === ' ' ? p + 1 : p);
    const parentOn = node => {
      const p = node.node.parent;
      return p ? on(p.from, p.to) : on(node.from, node.to);
    };

    for (const { from, to } of ranges) {
      const code = [];                       // kod aralıkları: [[wiki]] burada aranmaz
      const rangeFirst = doc.lineAt(from).number, rangeLast = doc.lineAt(to).number;
      syntaxTree(state).iterate({
        from, to,
        enter: node => {
          const n = node.name;
          const m = /^(ATX|Setext)Heading(\d)$/.exec(n);
          if (m) { line(node.from, 'cm-h cm-h' + m[2]); return; }
          switch (n) {
            case 'HeaderMark':
              if (!on(node.from)) {
                // baştaki "## " ya da sondaki " ##"
                if (node.from === doc.lineAt(node.from).from) hide(node.from, space(node.to));
                else hide(node.from, node.to);
              }
              return;
            case 'EmphasisMark':
            case 'StrikethroughMark':
              if (!parentOn(node)) hide(node.from, node.to);
              return;
            case 'InlineCode':
              code.push([node.from, node.to]);
              mark(node.from, node.to, { class: 'cm-icode' });
              return;
            case 'CodeMark':
              if (node.node.parent?.name === 'InlineCode' && !parentOn(node)) hide(node.from, node.to);
              return;
            case 'FencedCode':
            case 'CodeBlock': {
              code.push([node.from, node.to]);
              const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
              // imleç bloğun içindeyken kaynağı göster, dışındayken çitleri gizle
              const active = first > 0 && first <= b && last >= a;
              const marks = n === 'FencedCode' ? node.node.getChildren('CodeMark') : [];
              const closed = marks.length >= 2 && b > a && !active;
              const info = closed ? node.node.getChild('CodeInfo') : null;
              const lang = info ? langLabel(doc.sliceString(info.from, info.to)) : '';
              // çitler arasındaki ham kod: "Kopyala" düğmesi bunu kopyalar; şeridi de belirler
              const bodyCode = closed && b > a + 1 ? doc.sliceString(doc.line(a + 1).from, doc.line(b).from - 1) : '';
              const bar = Boolean(lang) || Boolean(bodyCode);
              for (let l = Math.max(a, rangeFirst); l <= Math.min(b, rangeLast); l++) {
                const ln = doc.line(l);
                let cls = 'cm-codeblock' + (l === a ? ' cm-cb-first' : '') + (l === b ? ' cm-cb-last' : '');
                if (closed && (l === a || l === b)) {
                  cls += ' cm-cb-fence' + (l === a ? (bar ? ' cm-cb-fence-open' : ' cm-cb-fence-open cm-cb-fence-bare') : ' cm-cb-fence-end');
                }
                out.push(Decoration.line({ class: cls }).range(ln.from));
              }
              if (closed) {
                // satır başından değil çit işaretinden (```) gizle: "- ```js" ya da
                // "> ```py" satırındaki madde/alıntı işareti görünür kalsın
                const open = marks[0], close = marks[marks.length - 1];
                const headTo = doc.lineAt(open.from).to, footTo = doc.lineAt(close.from).to;
                let placed = false;
                if (bar) {
                  // şerit tam genişlik yayılsın diye çitten önceki girinti (yalnız boşluk) gizlenir
                  const openLine = doc.lineAt(open.from);
                  if (!doc.sliceString(openLine.from, open.from).trim()) hide(openLine.from, open.from);
                  placed = replace(Decoration.replace({ widget: new CodeLangWidget(lang, bodyCode, opts.onCopy) }), open.from, headTo);
                }
                if (!placed) hide(open.from, headTo);
                hide(close.from, footTo);
              }
              return false;
            }
            case 'Blockquote': {
              const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
              const head = doc.line(a);
              const cm = node.node.parent?.name !== 'Blockquote' && CALLOUT_RE.exec(head.text);
              if (!cm) {
                for (let l = Math.max(a, rangeFirst); l <= Math.min(b, rangeLast); l++) out.push(Decoration.line({ class: 'cm-quote' }).range(doc.line(l).from));
                return;
              }
              const [color, label] = calloutOf(cm[2]);
              for (let l = Math.max(a, rangeFirst); l <= Math.min(b, rangeLast); l++) {
                out.push(Decoration.line({
                  class: `cm-callout cm-co-${color}` + (l === a ? ' cm-co-title' : '') + (l === b ? ' cm-co-last' : ''),
                }).range(doc.line(l).from));
              }
              if (!on(head.from)) {
                // "[!note] " gizle; başlık yoksa türün adını göster
                const ta = head.from + cm[1].length, tb = ta + cm[0].length - cm[1].length - cm[4].length;
                if (cm[4].trim()) hide(ta, tb);
                else replace(Decoration.replace({ widget: new TextWidget(label, 'cm-co-label') }), ta, tb);
              }
              return;
            }
            case 'QuoteMark':
              if (!on(node.from)) hide(node.from, space(node.to));
              return;
            case 'ListMark': {
              if (on(node.from)) return;
              const next = node.node.nextSibling;
              const parent = node.node.parent?.parent?.name;
              if (next?.name === 'Task') hide(node.from, space(node.to));
              else if (parent === 'BulletList') replace(bullet, node.from, node.to);
              return;
            }
            case 'TaskMarker':
              if (!on(node.from)) {
                const done = /x/i.test(doc.sliceString(node.from, node.to));
                replace(Decoration.replace({ widget: new CheckWidget(done) }), node.from, space(node.to));
                if (done) {
                  const ln = doc.lineAt(node.to);
                  mark(space(node.to), ln.to, { class: 'cm-done' });
                }
              }
              return;
            case 'HorizontalRule':
              if (!on(node.from)) replace(hrWidget, node.from, node.to);
              return;
            case 'Image': {
              // satırlara bölünmüş resim widget'a çevrilmez, kaynak görünür kalır
              if (on(node.from, node.to) || crosses(node.from, node.to)) return false;
              const urlNode = node.node.getChild('URL');
              if (!urlNode) return false;
              const url = doc.sliceString(urlNode.from, urlNode.to).replace(/^<|>$/g, '');
              const src = opts.resolveImage?.(url);
              if (src) {
                const txt = doc.sliceString(node.from, node.to);
                const alt = /^!\[([^\]]*)\]/.exec(txt)?.[1] || '';
                replace(Decoration.replace({ widget: new ImageWidget(src, alt) }), node.from, node.to);
              }
              return false;
            }
            case 'Link': {
              // yalnızca hedefi olan satır içi bağlantı: "[TODO] düzelt", "a[0]" ya da
              // referans biçimli "[x][y]" düz metin kalır (önizlemeyle aynı)
              const urlNode = node.node.getChild('URL');
              const marks = node.node.getChildren('LinkMark');
              if (!urlNode || marks.length < 2) return;
              const textFrom = marks[0].to, textTo = marks[1].from;
              const href = doc.sliceString(urlNode.from, urlNode.to).replace(/^<|>$/g, '');
              mark(textFrom, textTo, { class: 'cm-link', attributes: { 'data-href': href } });
              if (!on(node.from, node.to)) { hide(node.from, textFrom); hide(textTo, node.to); }
              return false;
            }
            case 'URL':
              if (node.node.parent?.name === 'Autolink' || !node.node.parent || node.node.parent.name === 'Paragraph') {
                const href = doc.sliceString(node.from, node.to);
                mark(node.from, node.to, { class: 'cm-link', attributes: { 'data-href': href } });
              }
              return;
          }
        },
      });

      // [[wiki bağlantıları]] (markdown sözdiziminde yok, elle bulunur); kod içinde aranmaz
      const text = doc.sliceString(from, to);
      for (const mm of text.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
        const a = from + mm.index, b = a + mm[0].length;
        if (code.some(([ca, cb]) => a < cb && b > ca)) continue;
        const inner = mm[2];
        const bar = inner.indexOf('|');
        const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
        if (mm[1]) {                         // ![[resim.png]]
          const src = !on(a) && opts.resolveImage?.(target);
          if (src) replace(Decoration.replace({ widget: new ImageWidget(src, target) }), a, b);
          continue;
        }
        const labelFrom = a + 2 + (bar >= 0 ? bar + 1 : 0);
        mark(labelFrom, b - 2, { class: 'cm-link', attributes: { 'data-wiki': target } });
        if (!on(a)) { hide(a, labelFrom); hide(b - 2, b); }
      }

      // ==vurgu== / =={g}vurgu== / =={r}vurgu== (markdown sözdiziminde yok, elle bulunur); kod içinde aranmaz
      for (const mm of text.matchAll(/==(?:\{([gyr])\}\s*)?(?=\S)([^\n]*?\S)==/g)) {
        const a = from + mm.index, b = a + mm[0].length;
        if (code.some(([ca, cb]) => a < cb && b > ca)) continue;
        const color = mm[1] ? ` cm-hl-${mm[1]}` : '';
        const labelFrom = b - 2 - mm[2].length;
        mark(labelFrom, b - 2, { class: 'cm-hl' + color });
        if (!on(a)) { hide(a, labelFrom); hide(b - 2, b); }
      }
    }
    return Decoration.set(out, true);
  };

  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.cover = visibleCover(view);
      this.decorations = build(view, this.cover);
    }
    update(u) {
      const before = u.startState.selection.main;
      const after = u.state.selection.main;
      const activeLinesChanged = !u.docChanged && u.selectionSet && u.view.hasFocus && (
        u.state.doc.lineAt(before.from).number !== u.state.doc.lineAt(after.from).number ||
        u.state.doc.lineAt(before.to).number !== u.state.doc.lineAt(after.to).number
      );
      const force = u.docChanged || activeLinesChanged || u.focusChanged ||
        foldedRanges(u.startState) !== foldedRanges(u.state) ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||     // arka plan ayrıştırması ilerledi
        u.transactions.some(tr => tr.effects.some(e => e.is(refresh)));
      if (force || (u.viewportChanged && !coveredBy(this.cover, u.view.visibleRanges))) {
        this.cover = visibleCover(u.view);
        this.decorations = build(u.view, this.cover);
      }
    }
  }, {
    decorations: v => v.decorations,
    eventHandlers: {
      mousedown(e, view) {
        const el = e.target.closest?.('[data-href],[data-wiki]');
        if (!el || e.button !== 0) return false;
        // hedefsiz bağlantı tıklamayı yutmasın: imleç normal yerleşsin
        if (!el.dataset.href && !el.dataset.wiki?.trim()) return false;
        // gizli işaretli (aktif olmayan) satırda tek tık açar; aktif satırda Ctrl+tık.
        // "Aktif" build()'deki on() ile aynı: satır ana seçimin satır aralığında.
        // Çok satırlı bağlantıda bağlantının kapsadığı tüm satırlara bakılır.
        const { doc, selection } = view.state;
        const pos = view.posAtDOM(el);
        let a = pos, b = pos;
        for (let n = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
          if (n.name === 'Link') { a = n.from; b = n.to; break; }
        }
        const lineActive = view.hasFocus &&
          doc.lineAt(b).number >= doc.lineAt(selection.main.from).number &&
          doc.lineAt(a).number <= doc.lineAt(selection.main.to).number;
        if (lineActive && !(e.ctrlKey || e.metaKey)) return false;
        e.preventDefault();
        opts.openLink?.(el.dataset.href ?? null, el.dataset.wiki ?? null);
        return true;
      },
    },
  });
}

// ---------- arama vurguları ----------
const setHits = StateEffect.define();
const refresh = StateEffect.define();
const hitField = StateField.define({
  create: () => Decoration.none,
  update(d, tr) {
    d = d.map(tr.changes);
    for (const e of tr.effects) if (e.is(setHits)) d = e.value;
    return d;
  },
  provide: f => EditorView.decorations.from(f),
});

// Tables stay as Markdown source on disk. The block widget only changes the view.
// Sütun genişlikleri csv görünümüyle aynı desende, oturum boyunca hatırlanır.
const tableColWidths = new Map();
const docKeyFacet = Facet.define();

class TableWidget extends WidgetType {
  constructor(rows, key, selected) { super(); this.rows = rows; this.key = key; this.selected = selected; }
  eq(other) { return this.rows === other.rows && this.selected === other.selected; }
  toDOM(view) {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-table-block';
    wrapper.classList.toggle('selected', this.selected);
    const table = document.createElement('table');
    const heading = table.createTHead().insertRow();
    const body = table.createTBody();
    const cols = this.rows[0].length;

    // sütun genişlikleri: ilk sürükleyişte ölçülenler sabitlenir, çift tık otomatiğe döndürür
    const group = document.createElement('colgroup');
    while (group.children.length < cols) group.append(document.createElement('col'));
    table.prepend(group);
    const remember = () => tableColWidths.set(this.key, [...group.children].map(col => parseFloat(col.style.width) || 0));
    const apply = widths => {
      let total = 0;
      widths.forEach((w, k) => { group.children[k].style.width = w + 'px'; total += w; });
      table.style.tableLayout = 'fixed';
      table.style.width = total + 'px';
      table.classList.add('fixed-cols');
    };
    const freeze = () => {
      if (!table.classList.contains('fixed-cols')) apply([...table.rows[0].cells].map(td => td.getBoundingClientRect().width));
    };
    const saved = tableColWidths.get(this.key);
    if (saved && saved.length === cols) apply(saved);
    const addGrip = (td, k) => {
      const grip = document.createElement('span');
      grip.className = 'col-grip';
      grip.contentEditable = 'false';
      grip.title = 'Sürükle: sütun genişliği · Çift tıkla: otomatik';
      grip.addEventListener('pointerdown', ev => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        freeze();
        const col = group.children[k];
        const startX = ev.clientX;
        const startW = parseFloat(col.style.width) || td.getBoundingClientRect().width;
        const startTotal = parseFloat(table.style.width) || table.offsetWidth;
        grip.setPointerCapture(ev.pointerId);
        const move = e => {
          const w = Math.round(Math.max(40, startW + (e.clientX - startX)));
          col.style.width = w + 'px';
          table.style.width = Math.round(startTotal + w - startW) + 'px';
          remember();
        };
        const end = () => {
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', end);
          grip.removeEventListener('pointercancel', end);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', end);
        grip.addEventListener('pointercancel', end);
      });
      grip.addEventListener('dblclick', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        for (const col of group.children) col.style.width = '';
        table.style.tableLayout = '';
        table.style.width = '';
        table.classList.remove('fixed-cols');
        tableColWidths.delete(this.key);
      });
      td.append(grip);
    };

    this.rows.forEach((cells, r) => {
      const row = r === 0 ? heading : body.insertRow();
      cells.forEach((text, k) => {
        const cell = document.createElement(r === 0 ? 'th' : 'td');
        if (r === 0) cell.scope = 'col';
        const field = document.createElement('label');
        field.className = 'cm-table-cell';
        const mirror = document.createElement('span');
        mirror.setAttribute('aria-hidden', 'true');
        const input = document.createElement('textarea');
        input.rows = 1;
        input.wrap = 'off';
        input.spellcheck = false;
        input.setAttribute('aria-label', `Satır ${r + 1}, sütun ${k + 1}`);
        input.value = mirror.textContent = text;
        input.addEventListener('input', () => {
          // Yapıştırılan satır sonları Markdown tablosunu bölmesin.
          if (input.value.includes('\n')) {
            const caret = input.selectionStart;
            input.value = input.value.replace(/\n/g, ' ');
            input.setSelectionRange(caret, caret);
          }
          mirror.textContent = input.value;
          const doc = view.state.doc;
          const first = doc.lineAt(view.posAtDOM(wrapper)).number;
          const line = doc.line(first + (r === 0 ? 0 : r + 1));
          const change = tableCellChange(line.text, k, input.value);
          if (!change) return;
          view.dispatch({
            changes: { from: line.from + change.from, to: line.from + change.to, insert: change.insert },
            userEvent: 'input.type',
          });
        });
        input.addEventListener('keydown', event => {
          if (event.isComposing || event.altKey) return;
          if (event.ctrlKey || event.metaKey) {
            const key = event.key.toLowerCase();
            if (key !== 'z' && key !== 'y') return;
            event.preventDefault();
            if (key === 'y' || event.shiftKey) redo(view);
            else undo(view);
            return;
          }
          const step = event.shiftKey ? -1 : 1;
          const index = r * cols + k + step;
          let next;
          if (event.key === 'Enter') next = table.rows[r + step]?.cells[k];
          else if (event.key === 'Tab') next = table.rows[Math.floor(index / cols)]?.cells[index % cols];
          else if (event.key !== 'Escape') return;
          event.preventDefault();
          if (next) next.querySelector('textarea').focus();
          else view.focus();
        });
        field.append(mirror, input);
        cell.append(field);
        if (r === 0) addGrip(cell, k);
        row.append(cell);
      });
    });
    wrapper.append(table);
    wrapper.addEventListener('mousedown', ev => {
      if (ev.button === 0 && ev.target.closest('td, th')) leaveTableSelection(view, wrapper);
      dragSelectTable(view, wrapper, ev);
    });
    wrapper.addEventListener('focusin', () => leaveTableSelection(view, wrapper));
    wrapper.addEventListener('dragstart', ev => ev.preventDefault());
    // Sağ tık: satır/sütun ekle-sil menüsü (format çubuğu yerine).
    // Tablo konumu menü açılışında çözülür; belge değişince menü kapanır (aşağıda).
    table.addEventListener('contextmenu', ev => {
      const cellEl = ev.target.closest?.('td, th');
      if (!cellEl || !table.contains(cellEl)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const pos = view.posAtDOM(wrapper);
      if (pos < 0) return;
      showTableMenu(view, { rows: this.rows, key: this.key, first: view.state.doc.lineAt(pos).number },
        ev.clientX, ev.clientY, cellEl.parentElement.rowIndex, cellEl.cellIndex);
    });
    return wrapper;
  }

  updateDOM(wrapper) {
    const table = wrapper.querySelector('table');
    if (table.rows.length !== this.rows.length || table.rows[0].cells.length !== this.rows[0].length) return false;
    wrapper.classList.toggle('selected', this.selected);
    this.rows.forEach((cells, r) => cells.forEach((text, k) => {
      const field = table.rows[r].cells[k].firstElementChild;
      const [mirror, input] = field.children;
      if (input !== wrapper.ownerDocument.activeElement || input.value.trim() !== text) {
        input.value = mirror.textContent = text;
      }
    }));
    return true;
  }
}

// ---------- tabloyu bütün olarak seçme ----------
function tableAt(view, wrapper) {
  const pos = view.posAtDOM(wrapper);
  return view.state.field(tableField).tables.find(t => pos >= t.from && pos <= t.to);
}

// Hücreye girilince tablo seçimi kalkar: yoksa sonra yazılan harf bütün tablonun yerine geçerdi.
function leaveTableSelection(view, wrapper) {
  const t = tableAt(view, wrapper);
  const { from, to } = view.state.selection.main;
  if (!t || from === to || from > t.from || to < t.to) return;
  view.dispatch({ selection: { anchor: t.to < view.state.doc.length ? t.to + 1 : Math.max(0, t.from - 1) } });
}

// Hücreden başlayıp dışına taşan (ya da tablonun yanındaki boşluktan başlayan) sürükleme tabloyu seçer.
// Bu sırada WebKit kendi metin seçimini de sürükler ve ucunu alt satıra kaydırır; tableDrag onu yok saydırır.
let tableDrag = null;

function dragSelectTable(view, wrapper, down) {
  if (down.button !== 0 || down.target.closest('.col-grip')) return;
  const cell = down.target.closest('td, th');
  const table = tableAt(view, wrapper);
  if (!table) return;
  const select = ev => {
    const pos = ev && !wrapper.contains(ev.target) ? view.posAtCoords({ x: ev.clientX, y: ev.clientY }, false) : table.from;
    const up = pos < table.from;
    const range = up ? { anchor: table.to, head: pos } : { anchor: table.from, head: Math.max(table.to, pos) };
    const { anchor, head } = view.state.selection.main;
    tableDrag = { view, range };
    if (!view.hasFocus) view.focus();
    if (anchor !== range.anchor || head !== range.head) view.dispatch({ selection: range, userEvent: 'select.table' });
  };
  let on = !cell;
  if (on) { down.preventDefault(); select(); }
  const doc = wrapper.ownerDocument;
  const move = ev => {
    if (!(ev.buttons & 1)) return end();
    if (!on && cell.contains(doc.elementFromPoint(ev.clientX, ev.clientY))) return;
    on = true;
    ev.preventDefault();
    select(ev);
  };
  const noNative = ev => { if (on) ev.preventDefault(); };
  const end = () => {
    doc.removeEventListener('mousemove', move, true);
    doc.removeEventListener('mouseup', end, true);
    doc.removeEventListener('selectstart', noNative, true);
    const drag = tableDrag;
    setTimeout(() => { if (tableDrag === drag) tableDrag = null; }, 80);   // son selectionchange gecikmeli gelir
  };
  doc.addEventListener('mousemove', move, true);
  doc.addEventListener('mouseup', end, true);
  doc.addEventListener('selectstart', noNative, true);
}

// Fareyle seçim tablonun yarısında bitmez: ucu tabloya değdiyse tablo bütünüyle seçilir.
const wholeTableSelection = EditorState.transactionFilter.of(tr => {
  if (tableDrag && tr.selection && !tr.docChanged && tr.startState === tableDrag.view.state && !tr.isUserEvent('select.table'))
    return [tr, { selection: tableDrag.range, sequential: true }];
  if (!tr.selection || tr.docChanged || !tr.isUserEvent('select.pointer')) return tr;
  const { tables, decorations } = tr.startState.field(tableField);
  const shown = tables.filter(t => {
    let hit = false;
    decorations.between(t.from, t.to, from => { if (from === t.from) hit = true; });
    return hit;
  });
  const { anchor, head } = tr.selection.main;
  const next = wholeTableDrag(shown, anchor, head);
  return next === head ? tr : [tr, { selection: { anchor, head: next }, sequential: true }];
});

// Tablonun hemen altında Backspace / hemen üstünde Delete: önce tabloyu seç, ikinci basış siler.
const selectTableBeside = after => view => {
  const { head, empty } = view.state.selection.main;
  if (!empty) return false;
  const table = view.state.field(tableField).tables.find(t => after ? t.to + 1 === head : t.from - 1 === head);
  if (!table) return false;
  view.dispatch({ selection: { anchor: table.from, head: table.to }, scrollIntoView: true });
  return true;
};

// ---------- tablo menüsü (sağ tık) ----------
let tableMenuEl = null;

function closeTableMenu() {
  if (tableMenuEl) tableMenuEl.hidden = true;
}

function showTableMenu(view, tw, x, y, r, k) {
  closeTableMenu();
  const rows = tw.rows;
  const cols = rows[0].length;
  const n = rows.length;
  if (!tableMenuEl) {
    tableMenuEl = document.createElement('div');
    tableMenuEl.id = 'tablemenu';
    tableMenuEl.hidden = true;
    document.body.append(tableMenuEl);
    document.addEventListener('pointerdown', ev => {
      if (!tableMenuEl.hidden && !tableMenuEl.contains(ev.target)) closeTableMenu();
    }, true);
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && !tableMenuEl.hidden) { closeTableMenu(); ev.preventDefault(); }
    });
  }
  if (!view.dom.__tmScroll) {
    view.dom.__tmScroll = 1;
    view.dom.addEventListener('scroll', closeTableMenu, true);
  }
  const items = [
    { label: 'Üstüne satır ekle', disabled: r === 0, run: () => tableRowOp(view, tw, r, 'above') },
    { label: 'Altına satır ekle', run: () => tableRowOp(view, tw, r, 'below') },
    { label: 'Satırı sil', disabled: r === 0 || n <= 1, run: () => tableRowOp(view, tw, r, 'del') },
    { sep: true },
    { label: 'Soluna sütun ekle', run: () => tableColOp(view, tw, k, 'add', -1) },
    { label: 'Sağına sütun ekle', run: () => tableColOp(view, tw, k, 'add', 1) },
    { label: 'Sütunu sil', disabled: cols <= 1, run: () => tableColOp(view, tw, k, 'del') },
  ];
  tableMenuEl.replaceChildren(...items.map(it => {
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'sep';
      return s;
    }
    const b = document.createElement('button');
    b.textContent = it.label;
    b.disabled = Boolean(it.disabled);
    b.onclick = () => {
      closeTableMenu();
      if (!view.dom.isConnected) return;   // sekme kapanmışsa çalışma
      it.run();
    };
    return b;
  }));
  tableMenuEl.hidden = false;
  tableMenuEl.style.left = Math.max(0, Math.min(x, innerWidth - tableMenuEl.offsetWidth - 4)) + 'px';
  tableMenuEl.style.top = Math.max(0, Math.min(y, innerHeight - tableMenuEl.offsetHeight - 4)) + 'px';
}

// Satır işlemleri: tablo satırları markdown kaynak satırlarıdır.
// rows[0] başlık (first), first+1 ayraç, rows[r] (r>=1) → first+r+1.
function tableRowOp(view, tw, r, kind) {
  const doc = view.state.doc;
  const cols = tw.rows[0].length;
  const first = tw.first;
  const rowLine = i => first + (i === 0 ? 0 : i + 1);
  const blank = mdRow(Array(cols).fill(''));
  let change;
  if (kind === 'above') {
    change = { from: doc.line(rowLine(r)).from, insert: blank + '\n' };
  } else if (kind === 'below') {
    const line = doc.line(r === 0 ? first + 1 : rowLine(r));
    change = { from: line.to, insert: '\n' + blank };
  } else {
    const line = doc.line(rowLine(r));
    change = { from: line.from, to: Math.min(line.to + 1, doc.length) };
  }
  view.dispatch({ changes: [change], scrollIntoView: true });
}

// Sütun işlemleri: başlık + ayraç + tüm gövde satırları normalleştirilerek yeniden yazılır.
function tableColOp(view, tw, k, kind, dir) {
  const doc = view.state.doc;
  const cols = tw.rows[0].length;
  const n = tw.rows.length;
  if (kind === 'del' && cols <= 1) return;
  const first = tw.first;
  const changes = [];
  for (let i = 0; i <= n; i++) {
    const line = doc.line(first + i);
    const parts = pipeParts(line.text);
    if (!parts || parts.length !== cols) return;
    const cells = parts.map(p => p.text);
    if (kind === 'add') cells.splice(dir < 0 ? k : k + 1, 0, i === 1 ? '---' : '');
    else cells.splice(k, 1);
    changes.push({ from: line.from, to: line.to, insert: mdRow(cells) });
  }
  tableColWidths.delete(tw.key);
  view.dispatch({ changes, scrollIntoView: true });
}

function tableDecorations(state, tables) {
  const { main } = state.selection;
  const hits = state.field(hitField);
  const key = state.facet(docKeyFacet) || '';
  return Decoration.set(tables.flatMap((table, ti) => {
    const mode = tableMode(table, main.from, main.to);
    if (mode === 'source') return [];
    let hasHit = false;
    hits.between(table.from, table.to, () => { hasHit = true; return false; });
    if (hasHit) return [];
    return [Decoration.replace({ block: true, widget: new TableWidget(table.rows, `${key}#${ti}`, mode === 'selected') }).range(table.from, table.to)];
  }));
}

const tableField = StateField.define({
  create(state) {
    const tables = readTables(state.doc);
    return { tables, decorations: tableDecorations(state, tables) };
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && !tr.effects.some(effect => effect.is(setHits))) return value;
    let { tables } = value;
    if (tr.docChanged) {
      let needsScan = false;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        const before = tr.startState.doc;
        const after = tr.newDoc;
        const changed = (doc, from, to) =>
          /[|`~]/.test(doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to));
        needsScan ||= changed(before, fromA, toA) || changed(after, fromB, toB);
      });
      tables = needsScan ? readTables(tr.newDoc) : tables.map(table => ({
        ...table,
        from: tr.changes.mapPos(table.from, 1),
        to: tr.changes.mapPos(table.to, -1),
      }));
    }
    return { tables, decorations: tableDecorations(tr.state, tables) };
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations),
});

// ---------- başlık katlama ----------
// Başlık satırının solunda, fareyle üstüne gelince görünen ▾ / ▸ düğmesi.
// Katlanan aralığı lang-markdown'ın başlık bölümü (headerIndent) belirler.
function foldedAt(state, line) {
  let hit = null;
  foldedRanges(state).between(line.to, line.to + 1, (from, to) => { if (from === line.to) hit = { from, to }; });
  return hit;
}

function toggleFoldAt(view, pos) {
  const line = view.state.doc.lineAt(pos);
  const folded = foldedAt(view.state, line);
  if (folded) return view.dispatch({ effects: unfoldEffect.of(folded) });
  const range = foldable(view.state, line.from, line.to);
  if (range) view.dispatch({ effects: foldEffect.of(range) });
}

class FoldWidget extends WidgetType {
  constructor(open) { super(); this.open = open; }
  eq(o) { return o.open === this.open; }
  toDOM(view) {
    const b = document.createElement('span');
    b.className = 'cm-fold-btn' + (this.open ? '' : ' cm-fold-closed');
    b.textContent = this.open ? '▾' : '▸';
    b.title = this.open ? 'Başlığı katla' : 'Başlığı aç';
    b.addEventListener('mousedown', e => {
      e.preventDefault();
      toggleFoldAt(view, view.posAtDOM(b));
    });
    return b;
  }
  ignoreEvent() { return true; }
}

function foldButtons(view, ranges = view.visibleRanges) {
  const deco = [];
  const { state } = view;
  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from, to,
      enter: node => {
        if (!/^ATXHeading\d$/.test(node.name)) return node.name === 'Document' ? undefined : false;
        const line = state.doc.lineAt(node.from);
        const open = !foldedAt(state, line);
        if (open && !foldable(state, line.from, line.to)) return false;
        deco.push(Decoration.widget({ widget: new FoldWidget(open), side: -1 }).range(line.from));
        return false;
      },
    });
  }
  return Decoration.set(deco, true);
}

const headingFold = [
  codeFolding({
    placeholderDOM: (view, onclick) => {
      const s = document.createElement('span');
      s.className = 'cm-fold-ph';
      s.textContent = '…';
      s.title = 'Katlanmış bölümü aç';
      s.onclick = onclick;
      return s;
    },
  }),
  ViewPlugin.fromClass(class {
    constructor(view) {
      this.cover = visibleCover(view);
      this.decorations = foldButtons(view, this.cover);
    }
    update(u) {
      const force = u.docChanged || foldedRanges(u.startState) !== foldedRanges(u.state)
        || syntaxTree(u.startState) !== syntaxTree(u.state);
      if (force || (u.viewportChanged && !coveredBy(this.cover, u.view.visibleRanges))) {
        this.cover = visibleCover(u.view);
        this.decorations = foldButtons(u.view, this.cover);
      }
    }
  }, { decorations: v => v.decorations }),
];

// ---------- tema ----------
const theme = EditorView.theme({
  '&': { height: '100%', fontSize: 'calc(16px * var(--z, 1))', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  // Not kaydırılabilir hale geldiği an metin kaymasın ve rengi değişmesin: çubuğun yeri hep
  // ayrılı, kaydırıcı da baştan kendi katmanında (WebKitGTK aksi halde o an katmana alıp
  // yazıyı farklı, daha koyu çiziyor).
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.7', overflow: 'auto', scrollbarGutter: 'stable', willChange: 'transform' },
  '.cm-content': { maxWidth: '1200px', margin: '0 auto', padding: '28px 24px 45vh', caretColor: 'var(--fg)' },
  '.cm-line': { padding: '0' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: '#cfdcf8 !important' },
});

// ---------- kurulum ----------
// opts: { doc, md, onChange, onSelect, keys, onPaste, onContextMenu, resolveImage, openLink }
export function createEditor(parent, opts) {
  const ext = [
    history(),
    EditorView.lineWrapping,
    theme,
    docKeyFacet.of(opts.docKey || ''),
    hitField,
    EditorState.allowMultipleSelections.of(false),
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    Prec.highest(keymap.of(Object.entries(opts.keys || {}).map(([key, run]) => ({ key, run: () => (run(), true) })))),
    keymap.of([...(opts.md ? markdownKeymap : []), indentWithTab, ...defaultKeymap, ...historyKeymap]),
    EditorView.updateListener.of(u => {
      if (u.docChanged) opts.onChange?.(u.state.doc, u.view, u.changes);
      if (u.docChanged || u.selectionSet) opts.onSelect?.(u.view);
    }),
    EditorView.domEventHandlers({
      paste: e => opts.onPaste?.(e) === true,
      contextmenu: e => opts.onContextMenu?.(e) === true,
    }),
  ];
  if (opts.md) {
    ext.push(tableField, wholeTableSelection, Prec.high(keymap.of([
      { key: 'Backspace', run: selectTableBeside(true) },
      { key: 'Delete', run: selectTableBeside(false) },
    ])), keymap.of([{ key: 'Escape', run(view) {
      const { state } = view;
      const { head, empty } = state.selection.main;
      if (!empty || state.field(hitField).size) return false;
      const table = state.field(tableField).tables.find(t => head >= t.from && head <= t.to);
      if (!table) return false;
      const anchor = table.to < state.doc.length ? table.to + 1 : Math.max(0, table.from - 1);
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      return true;
    } }]), ViewPlugin.fromClass(class {
      update(u) { if (u.docChanged) closeTableMenu(); }
      destroy() { closeTableMenu(); }
    }));
    ext.push(noteMarkdown({ codeLanguages }), syntaxHighlighting(style), livePreview(opts), headingFold);
  }
  const view = new EditorView({ parent, state: opts.state ?? EditorState.create({ doc: opts.doc, extensions: ext }) });

  // textarea'ya benzeyen küçük arayüz: uygulamanın geri kalanı bununla konuşur
  return {
    view,
    get state() { return view.state; },
    get value() { return view.state.doc.toString(); },
    get selectionStart() { return view.state.selection.main.from; },
    get selectionEnd() { return view.state.selection.main.to; },
    setSelectionRange(a, b = a) {
      const len = view.state.doc.length;
      view.dispatch({ selection: { anchor: Math.min(a, len), head: Math.min(b, len) }, scrollIntoView: true });
    },
    replaceRange(a, b, text, selA, selB) {
      view.dispatch({
        changes: { from: a, to: b, insert: text },
        selection: { anchor: selA, head: selB },
        scrollIntoView: true,
        userEvent: 'input',
      });
    },
    syncChanges(changes) { view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) }); },
    focus() { view.focus(); },
    select() { view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } }); },
    get scrollTop() { return view.scrollDOM.scrollTop; },
    set scrollTop(v) { view.scrollDOM.scrollTop = v; },
    // arama: ranges = [[a,b],...], cur = seçili indeks
    setHits(ranges, cur, scroll) {
      const deco = Decoration.set(ranges.map(([a, b], i) =>
        Decoration.mark({ class: i === cur ? 'cm-hit cm-hit-cur' : 'cm-hit' }).range(a, b)));
      const effects = [setHits.of(deco)];
      // seçili eşleşme katlanmış bir başlığın içindeyse o katı aç
      if (ranges[cur]) foldedRanges(view.state).between(ranges[cur][0], ranges[cur][1], (from, to) => {
        effects.push(unfoldEffect.of({ from, to }));
      });
      if (scroll && ranges[cur]) effects.push(EditorView.scrollIntoView(ranges[cur][0], { y: 'center' }));
      view.dispatch({ effects });
    },
    refresh() { view.dispatch({ effects: refresh.of(null) }); view.requestMeasure(); },
    foldAll() { foldAll(view); },
    unfoldAll() { unfoldAll(view); },
    // ana hat: başlığı ekranın üstüne getir, imleci oraya koy
    revealPos(pos) {
      pos = Math.min(pos, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) });
    },
    toggleFold() { toggleFoldAt(view, view.state.selection.main.head); },
    destroy() { view.destroy(); },
  };
}
