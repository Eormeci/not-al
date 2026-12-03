// Not Al — canlı önizlemeli Markdown düzenleyici (CodeMirror 6).
// `npm run editor` ile ui/vendor/editor.js olarak paketlenir.
import { EditorState, StateField, StateEffect, Prec, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, WidgetType, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { syntaxTree, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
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
]);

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

// ---------- canlı önizleme ----------
function livePreview(opts) {
  const build = view => {
    const { state } = view;
    const doc = state.doc;
    const selection = state.selection.main;
    const first = view.hasFocus ? doc.lineAt(selection.from).number : 0;
    const last = view.hasFocus ? doc.lineAt(selection.to).number : 0;
    const on = pos => {
      if (!first) return false;
      const line = doc.lineAt(pos).number;
      return line >= first && line <= last;
    };
    const out = [];
    const hide = (a, b) => { if (b > a) out.push(hidden.range(a, b)); };
    const line = (pos, cls) => out.push(Decoration.line({ class: cls }).range(doc.lineAt(pos).from));
    const mark = (a, b, spec) => { if (b > a) out.push(Decoration.mark(spec).range(a, b)); };
    const space = p => (doc.sliceString(p, p + 1) === ' ' ? p + 1 : p);

    for (const { from, to } of view.visibleRanges) {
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
              if (!on(node.from)) hide(node.from, node.to);
              return;
            case 'InlineCode':
              mark(node.from, node.to, { class: 'cm-icode' });
              return;
            case 'CodeMark':
              if (node.node.parent?.name === 'InlineCode' && !on(node.from)) hide(node.from, node.to);
              return;
            case 'FencedCode':
            case 'CodeBlock': {
              const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
              for (let l = a; l <= b; l++) {
                const ln = doc.line(l);
                out.push(Decoration.line({
                  class: 'cm-codeblock' + (l === a ? ' cm-cb-first' : '') + (l === b ? ' cm-cb-last' : ''),
                }).range(ln.from));
              }
              return false;
            }
            case 'Blockquote': {
              const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
              const head = doc.line(a);
              const cm = node.node.parent?.name !== 'Blockquote' && CALLOUT_RE.exec(head.text);
              if (!cm) {
                for (let l = a; l <= b; l++) out.push(Decoration.line({ class: 'cm-quote' }).range(doc.line(l).from));
                return;
              }
              const [color, label] = calloutOf(cm[2]);
              for (let l = a; l <= b; l++) {
                out.push(Decoration.line({
                  class: `cm-callout cm-co-${color}` + (l === a ? ' cm-co-title' : '') + (l === b ? ' cm-co-last' : ''),
                }).range(doc.line(l).from));
              }
              if (!on(head.from)) {
                // "[!note] " gizle; başlık yoksa türün adını göster
                const ta = head.from + cm[1].length, tb = ta + cm[0].length - cm[1].length - cm[4].length;
                if (cm[4].trim()) hide(ta, tb);
                else out.push(Decoration.replace({ widget: new TextWidget(label, 'cm-co-label') }).range(ta, tb));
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
              else if (parent === 'BulletList') out.push(bullet.range(node.from, node.to));
              return;
            }
            case 'TaskMarker':
              if (!on(node.from)) {
                const done = /x/i.test(doc.sliceString(node.from, node.to));
                out.push(Decoration.replace({ widget: new CheckWidget(done) }).range(node.from, space(node.to)));
                if (done) {
                  const ln = doc.lineAt(node.to);
                  mark(space(node.to), ln.to, { class: 'cm-done' });
                }
              }
              return;
            case 'HorizontalRule':
              if (!on(node.from)) out.push(hrWidget.range(node.from, node.to));
              return;
            case 'Image': {
              if (on(node.from)) return false;
              const urlNode = node.node.getChild('URL');
              if (!urlNode) return false;
              const url = doc.sliceString(urlNode.from, urlNode.to).replace(/^<|>$/g, '');
              const src = opts.resolveImage?.(url);
              if (src) {
                const txt = doc.sliceString(node.from, node.to);
                const alt = /^!\[([^\]]*)\]/.exec(txt)?.[1] || '';
                out.push(Decoration.replace({ widget: new ImageWidget(src, alt) }).range(node.from, node.to));
              }
              return false;
            }
            case 'Link': {
              const marks = node.node.getChildren('LinkMark');
              const urlNode = node.node.getChild('URL');
              if (marks.length < 2) return;
              const textFrom = marks[0].to, textTo = marks[1].from;
              const href = urlNode ? doc.sliceString(urlNode.from, urlNode.to).replace(/^<|>$/g, '') : '';
              mark(textFrom, textTo, { class: 'cm-link', attributes: { 'data-href': href } });
              if (!on(node.from)) { hide(node.from, textFrom); hide(textTo, node.to); }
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

      // [[wiki bağlantıları]] (markdown sözdiziminde yok, elle bulunur)
      const text = doc.sliceString(from, to);
      for (const mm of text.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
        const a = from + mm.index, b = a + mm[0].length;
        const inner = mm[2];
        const bar = inner.indexOf('|');
        const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
        if (mm[1]) {                         // ![[resim.png]]
          const src = !on(a) && opts.resolveImage?.(target);
          if (src) out.push(Decoration.replace({ widget: new ImageWidget(src, target) }).range(a, b));
          continue;
        }
        const labelFrom = a + 2 + (bar >= 0 ? bar + 1 : 0);
        mark(labelFrom, b - 2, { class: 'cm-link', attributes: { 'data-wiki': target } });
        if (!on(a)) { hide(a, labelFrom); hide(b - 2, b); }
      }
    }
    return Decoration.set(out, true);
  };

  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = build(view); }
    update(u) {
      const before = u.startState.selection.main;
      const after = u.state.selection.main;
      const activeLinesChanged = !u.docChanged && u.selectionSet && u.view.hasFocus && (
        u.state.doc.lineAt(before.from).number !== u.state.doc.lineAt(after.from).number ||
        u.state.doc.lineAt(before.to).number !== u.state.doc.lineAt(after.to).number
      );
      if (u.docChanged || u.viewportChanged || activeLinesChanged || u.focusChanged ||
          u.transactions.some(tr => tr.effects.some(e => e.is(refresh)))) {
        this.decorations = build(u.view);
      }
    }
  }, {
    decorations: v => v.decorations,
    eventHandlers: {
      mousedown(e, view) {
        const el = e.target.closest?.('[data-href],[data-wiki]');
        if (!el || e.button !== 0) return false;
        // gizli işaretli (aktif olmayan) satırda tek tık açar; aktif satırda Ctrl+tık
        const lineActive = view.hasFocus && view.state.selection.ranges.some(r =>
          view.state.doc.lineAt(r.head).number === view.state.doc.lineAt(view.posAtDOM(el)).number);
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
class TableWidget extends WidgetType {
  constructor(rows) { super(); this.rows = rows; }
  eq(other) { return this.rows === other.rows; }
  toDOM(view) {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-table-block';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Düzenle';
    edit.addEventListener('click', () => {
      const pos = view.posAtDOM(wrapper) + 1;
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
      view.focus();
    });
    const table = document.createElement('table');
    const heading = table.createTHead().insertRow();
    const body = table.createTBody();
    this.rows.forEach((cells, r) => {
      const row = r === 0 ? heading : body.insertRow();
      cells.forEach((text, k) => {
        const cell = document.createElement(r === 0 ? 'th' : 'td');
        if (r === 0) cell.scope = 'col';
        const field = document.createElement('label');
        field.className = 'cm-table-cell';
        const mirror = document.createElement('span');
        mirror.setAttribute('aria-hidden', 'true');
        const input = document.createElement('input');
        input.type = 'text';
        input.spellcheck = false;
        input.setAttribute('aria-label', `Satır ${r + 1}, sütun ${k + 1}`);
        input.value = mirror.textContent = text;
        input.addEventListener('input', () => {
          mirror.textContent = input.value;
          const doc = view.state.doc;
          const first = doc.lineAt(view.posAtDOM(wrapper)).number;
          const line = doc.line(first + (r === 0 ? 0 : r + 1));
          const part = pipeParts(line.text)?.[k];
          if (!part || part.text === input.value.trim()) return;
          let insert = input.value.trim().replace(/[\\|]/g, '\\$&');
          // Boş kenar hücresi, dış ayraç olmadan tablonun sütun sayısını değiştirir.
          if (!insert) {
            if (!line.text.slice(0, part.from).trim()) insert = '| ' + insert;
            if (!line.text.slice(part.to).trim()) insert += ' |';
          }
          view.dispatch({
            changes: { from: line.from + part.from, to: line.from + part.to, insert },
            userEvent: 'input.type',
          });
        });
        input.addEventListener('keydown', event => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          view.focus();
        });
        field.append(mirror, input);
        cell.append(field);
        row.append(cell);
      });
    });
    wrapper.append(edit, table);
    return wrapper;
  }

  updateDOM(wrapper) {
    const table = wrapper.querySelector('table');
    if (table.rows.length !== this.rows.length || table.rows[0].cells.length !== this.rows[0].length) return false;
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

function pipeParts(text) {
  if (!text.includes('|')) return null;
  const parts = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === '\\' && (text[i + 1] === '|' || text[i + 1] === '\\')) {
      i++;
    } else if (i === text.length || text[i] === '|') {
      const raw = text.slice(start, i);
      const from = start + raw.length - raw.trimStart().length;
      const to = Math.max(from, start + raw.trimEnd().length);
      parts.push({ from, to, text: raw.trim().replace(/\\([\\|])/g, '$1') });
      start = i + 1;
    }
  }
  if (parts[0].text === '') parts.shift();
  if (parts.at(-1)?.text === '') parts.pop();
  return parts.length >= 2 ? parts : null;
}

function pipeCells(text) {
  return pipeParts(text)?.map(part => part.text) ?? null;
}

function readTables(doc) {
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
    if (separator?.length !== header.length || !separator.every(cell => /^:?-{3,}:?$/.test(cell))) continue;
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

function tableDecorations(state, tables) {
  const { from, to } = state.selection.main;
  const hits = state.field(hitField);
  return Decoration.set(tables.flatMap(table => {
    if (from < table.to && to > table.from) return [];
    let hasHit = false;
    hits.between(table.from, table.to, () => { hasHit = true; return false; });
    if (hasHit) return [];
    return [Decoration.replace({ block: true, widget: new TableWidget(table.rows) }).range(table.from, table.to)];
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

// ---------- tema ----------
const theme = EditorView.theme({
  '&': { height: '100%', fontSize: 'calc(16px * var(--z, 1))', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.7', overflow: 'auto' },
  '.cm-content': { maxWidth: '1200px', margin: '0 auto', padding: '28px 24px 45vh', caretColor: 'var(--fg)' },
  '.cm-line': { padding: '0' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: '#cfdcf8 !important' },
});

// ---------- kurulum ----------
// opts: { doc, md, onChange, keys, onPaste, onContextMenu, resolveImage, openLink }
export function createEditor(parent, opts) {
  const ext = [
    history(),
    EditorView.lineWrapping,
    theme,
    hitField,
    tableField,
    EditorState.allowMultipleSelections.of(false),
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    Prec.highest(keymap.of(Object.entries(opts.keys || {}).map(([key, run]) => ({ key, run: () => (run(), true) })))),
    keymap.of([...(opts.md ? markdownKeymap : []), indentWithTab, ...defaultKeymap, ...historyKeymap]),
    EditorView.updateListener.of(u => { if (u.docChanged) opts.onChange?.(u.state.doc, u.view, u.changes); }),
    EditorView.domEventHandlers({
      paste: e => opts.onPaste?.(e) === true,
      contextmenu: e => opts.onContextMenu?.(e) === true,
    }),
  ];
  if (opts.md) {
    ext.push(markdown({ base: markdownLanguage, extensions: [{ remove: ['SetextHeading'] }] }), syntaxHighlighting(style), livePreview(opts));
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
      if (scroll && ranges[cur]) effects.push(EditorView.scrollIntoView(ranges[cur][0], { y: 'center' }));
      view.dispatch({ effects });
    },
    refresh() { view.dispatch({ effects: refresh.of(null) }); view.requestMeasure(); },
    destroy() { view.destroy(); },
  };
}
