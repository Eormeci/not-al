// Not Al — arayüz. Framework yok, sadece düz JS.
import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
import { createEditor, calloutOf } from './vendor/editor.js';

const T = window.__TAURI__;
const invoke = T.core.invoke;
const fileSrc = p => T.core.convertFileSrc(p);

const $ = s => document.querySelector(s);
const treeEl = $('#tree'), view = $('#view'), tabsEl = $('#tabs'), statusEl = $('#status');
const workspace = $('#workspace'), primaryPane = $('#primary-pane'), secondPane = $('#second-pane');
const secondView = $('#second-view'), secondTabsEl = $('#second-tabs'), secondMode = $('#second-mode');
let second = null, secondTabs = [], secondActive = -1, focusSecond = false;
const focusedNote = () => focusSecond ? second : current;
const focusedView = () => focusSecond ? secondView : view;
const modeBtn = $('#mode'), filterEl = $('#filter'), askEl = $('#ask'), menuEl = $('#menu');

const KIND = {
  md: 'md', markdown: 'md', txt: 'txt', pdf: 'pdf', docx: 'docx', csv: 'csv',
  xlsx: 'sheet', xls: 'sheet', xlsm: 'sheet', ods: 'sheet', html: 'html', htm: 'html',
  png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', svg: 'img', bmp: 'img',
};
const FILE_ICONS = {
  md: 'M', txt: 'T', pdf: 'P', docx: 'W',
  csv: 'C', sheet: 'E', html: 'H', img: 'I',
};
const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

// ---------- yardımcılar ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const ext = p => (p.match(/\.([^./]+)$/)?.[1] || '').toLowerCase();
const base = p => p.slice(p.lastIndexOf('/') + 1);
const dirname = p => p.slice(0, p.lastIndexOf('/')) || '/';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function resolve(dir, rel) {
  const parts = (rel.startsWith('/') ? rel : dir + '/' + rel).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..') out.pop(); else out.push(p);
  }
  return '/' + out.join('/');
}
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const say = (msg, ms = 2500) => {
  statusEl.textContent = msg;
  if (ms) setTimeout(() => statusEl.textContent === msg && (statusEl.textContent = ''), ms);
};

// ---------- durum ----------
let root = store.get('root');
let tree = [];
let current = null;   // { path, kind, text?, editing? }
let selected = null;  // ağaçta seçili yol (dosya ya da klasör)
let openToken = 0;
const folderColors = new Map(JSON.parse(store.get('folderColors') || '[]'));
const saveFolderColors = () => store.set('folderColors', JSON.stringify([...folderColors]));
const openDirs = new Set(JSON.parse(store.get('openDirs') || '[]'));

// ---------- kenar çubuğu genişliği ----------
const sideEl = $('#side'), gripEl = $('#grip');
const SIDE_DEFAULT = 240;
let sideWidth = +store.get('sidew') || SIDE_DEFAULT;
function setSideWidth(w) {
  const max = Math.max(SIDE_DEFAULT, Math.min(600, innerWidth - 220));
  const px = Math.round(Math.min(max, Math.max(160, w)));
  document.documentElement.style.setProperty('--sidew', px + 'px');
  return px;
}
sideWidth = setSideWidth(sideWidth);

gripEl.addEventListener('mousedown', ev => {
  if (ev.button !== 0) return;
  ev.preventDefault();
  const startX = ev.clientX;
  const startW = sideEl.getBoundingClientRect().width;
  document.body.classList.add('resizing');
  let x = startX, frame = 0;
  const resize = () => {
    frame = 0;
    sideWidth = setSideWidth(startW + x - startX);
  };
  const move = e => {
    x = e.clientX;
    if (!frame) frame = requestAnimationFrame(resize);
  };
  const up = () => {
    cancelAnimationFrame(frame);
    resize();
    document.body.classList.remove('resizing');
    removeEventListener('mousemove', move, true);
    removeEventListener('mouseup', up, true);
    store.set('sidew', sideWidth);
    edOf()?.refresh();
  };
  addEventListener('mousemove', move, true);
  addEventListener('mouseup', up, true);
});
gripEl.addEventListener('dblclick', () => {
  sideWidth = setSideWidth(SIDE_DEFAULT);
  store.set('sidew', sideWidth);
  edOf()?.refresh();
});
// pencere daralınca çubuk içeriği boğmasın
addEventListener('resize', () => { sideWidth = setSideWidth(sideWidth); });

// ---------- ağaç ----------
function flat(list = tree, acc = []) {
  for (const e of list) e.dir ? flat(e.children, acc) : acc.push(e.path);
  return acc;
}

let treeSig = '';
async function loadTree() {
  const dir = root;
  const next = await invoke('list_tree', { root: dir });
  if (root !== dir) return;
  const sig = JSON.stringify(next);
  tree = next;
  if (sig === treeSig && treeEl.childElementCount) return;
  treeSig = sig;
  renderTree();
}

// Kasa dışarıdan değişince (dosya atma, silme, yeniden adlandırma) ağacı yenile.
let treeReload = 0;
const vaultChanges = T.event.listen('vault-changed', () => {
  clearTimeout(treeReload);
  treeReload = setTimeout(() => loadTree().catch(() => {}), 250);
});
addEventListener('focus', () => { if (root) loadTree().catch(() => {}); });

let treeFrame = 0;
let treeRows;
let activeRow, selectedRow;
function updateTreeSelection() {
  activeRow?.classList.remove('active');
  selectedRow?.classList.remove('sel');
  activeRow = treeRows?.get(focusedNote()?.path);
  selectedRow = treeRows?.get(selected);
  activeRow?.classList.add('active');
  selectedRow?.classList.add('sel');
}

function renderTree() {
  cancelAnimationFrame(treeFrame);
  treeFrame = 0;
  const q = filterEl.value.trim().toLocaleLowerCase('tr');
  treeEl.replaceChildren(build(tree, q, 0));
  treeRows = new Map(Array.from(treeEl.children, row => [row.dataset.path, row]));
  updateTreeSelection();
}

function build(list, q, depth) {
  const frag = document.createDocumentFragment();
  for (const e of list) {
    if (e.dir) {
      const isOpen = !!q || openDirs.has(e.path);
      const kids = isOpen ? build(e.children, q, depth + 1) : null;
      if (q && !kids.childNodes.length) continue;
      frag.append(row(e, depth, isOpen));
      if (isOpen) frag.append(kids);
    } else {
      if (q && !e.name.toLocaleLowerCase('tr').includes(q)) continue;
      frag.append(row(e, depth));
    }
  }
  return frag;
}

function row(e, depth, isOpen) {
  const d = document.createElement('div');
  d.className = 'row' + (e.dir ? ' dir' : '') + (isOpen ? ' open' : '');
  d.style.paddingLeft = 10 + depth * 14 + 'px';
  d.dataset.path = e.path;
  d.dataset.dir = e.dir ? '1' : '';
  if (e.dir) d.dataset.color = folderColors.get(e.path) || '';
  const x = ext(e.name);
  const icon = document.createElement('span');
  icon.className = 'tree-icon';
  if (!e.dir) {
    const kind = KIND[x] || 'txt';
    icon.dataset.kind = kind;
    icon.textContent = FILE_ICONS[kind];
  }
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'row-label';
  label.title = e.name;
  label.textContent = e.dir || !x ? e.name : e.name.slice(0, -(x.length + 1));
  d.append(icon, label);
  return d;
}

let treeDrag;
let movingEntry = false;
let ignoreDragClick = false;
const sideElForDrop = $('#side');
const vaultDrop = $('#vault');

document.addEventListener('pointerdown', () => {
  ignoreDragClick = false;
}, true);
document.addEventListener('click', ev => {
  if (!ignoreDragClick) return;
  ignoreDragClick = false;
  ev.preventDefault();
  ev.stopImmediatePropagation();
}, true);

treeEl.addEventListener('pointerdown', ev => {
  const row = ev.target.closest('.row');
  if (ev.button !== 0 || !row || movingEntry) return;
  treeDrag = { id: ev.pointerId, row, x: ev.clientX, y: ev.clientY };
});

function dragTarget(drag) {
  const element = document.elementFromPoint(drag.x, drag.y);
  if (!element || !sideElForDrop.contains(element) || element.closest('input, #grip')) return null;
  const row = element.closest('.row');
  const dir = row ? (row.dataset.dir ? row.dataset.path : dirname(row.dataset.path)) : root;
  const path = drag.row.dataset.path;
  if (dir === dirname(path) || dir === path || dir.startsWith(path + '/')) return null;
  return { dir, element: (dir === root ? vaultDrop : treeRows.get(dir)) ?? row };
}

function updateTreeDrag(drag) {
  const bounds = treeEl.getBoundingClientRect();
  if (drag.x >= bounds.left && drag.x < bounds.right && drag.y >= bounds.top && drag.y < bounds.bottom) {
    const edge = 28;
    if (drag.y < bounds.top + edge) treeEl.scrollTop -= 8;
    else if (drag.y > bounds.bottom - edge) treeEl.scrollTop += 8;
  }
  const target = dragTarget(drag)?.element;
  if (target !== drag.target) {
    drag.target?.classList.remove('drop-target');
    target?.classList.add('drop-target');
    drag.target = target;
  }
  drag.frame = requestAnimationFrame(() => updateTreeDrag(drag));
}

document.addEventListener('pointermove', ev => {
  const drag = treeDrag;
  if (!drag || ev.pointerId !== drag.id) return;
  if (!(ev.buttons & 1)) { finishTreeDrag(); return; }
  const distance = Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y);
  if (!drag.started && distance < 6) return;
  drag.x = ev.clientX;
  drag.y = ev.clientY;
  if (drag.started) return;
  drag.started = true;
  drag.row.classList.add('drag-source');
  sideElForDrop.classList.add('dragging');
  updateTreeDrag(drag);
});

function finishTreeDrag(ev) {
  const drag = treeDrag;
  if (!drag || (ev?.pointerId != null && ev.pointerId !== drag.id)) return;
  treeDrag = null;
  if (!drag.started) return;
  cancelAnimationFrame(drag.frame);
  drag.row.classList.remove('drag-source');
  drag.target?.classList.remove('drop-target');
  sideElForDrop.classList.remove('dragging');
  ignoreDragClick = true;
  if (ev?.type !== 'pointerup') return;
  drag.x = ev.clientX;
  drag.y = ev.clientY;
  const target = dragTarget(drag);
  if (target) moveEntry(drag.row.dataset.path, target.dir);
}
document.addEventListener('pointerup', finishTreeDrag);
document.addEventListener('pointercancel', finishTreeDrag);
window.addEventListener('blur', finishTreeDrag);

treeEl.addEventListener('click', ev => {
  const r = ev.target.closest('.row');
  if (!r) return;
  selected = r.dataset.path;
  if (r.dataset.dir) {
    openDirs.has(selected) ? openDirs.delete(selected) : openDirs.add(selected);
    store.set('openDirs', JSON.stringify([...openDirs]));
    renderTree();
  } else openFile(selected);
});

async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  say(msg);
}

let menuTarget;
$('#side').addEventListener('contextmenu', ev => {
  if (ev.target.closest('input, #grip') || !root) return;
  ev.preventDefault();
  const row = ev.target.closest('.row');
  const path = row?.dataset.path;
  const folder = Boolean(row?.dataset.dir);
  if (path) {
    selected = path;
    updateTreeSelection();
  }
  menuTarget = { path, dir: folder ? path : path ? dirname(path) : root };
  $('#folder-colors').hidden = !folder;
  for (const swatch of menuEl.querySelectorAll('[data-color]')) {
    swatch.setAttribute('aria-pressed', String(swatch.dataset.color === (folderColors.get(path) || '')));
  }
  for (const button of menuEl.querySelectorAll('[data-act="rename"], [data-act="trash"]')) {
    button.hidden = !path;
  }
  const undoBtn = menuEl.querySelector('[data-act="undotrash"]');
  undoBtn.hidden = !trashLog.length;
  if (trashLog.length) undoBtn.textContent = `Silineni geri al (${base(trashLog.at(-1).from)})`;
  menuEl.hidden = false;
  menuEl.style.left = Math.max(0, Math.min(ev.clientX, innerWidth - menuEl.offsetWidth - 4)) + 'px';
  menuEl.style.top = Math.max(0, Math.min(ev.clientY, innerHeight - menuEl.offsetHeight - 4)) + 'px';
});
document.addEventListener('pointerdown', ev => {
  if (!menuEl.contains(ev.target)) menuEl.hidden = true;
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') menuEl.hidden = true;
});
menuEl.addEventListener('click', async ev => {
  const button = ev.target.closest('button');
  if (!button) return;
  menuEl.hidden = true;
  const { path, dir } = menuTarget;
  const { act, color } = button.dataset;
  if (color !== undefined) {
    if (color) folderColors.set(path, color);
    else folderColors.delete(path);
    saveFolderColors();
    const row = treeRows.get(path);
    if (row) row.dataset.color = color;
    return;
  }
  try {
    if (act === 'note') await newNote(dir);
    if (act === 'folder') await newDir(dir);
    if (act === 'copypath') await copyText(path || dir, 'Yol kopyalandı');
    if (act === 'rename') await renameSelected();
    if (act === 'trash') await trashSelected();
    if (act === 'undotrash') await undoTrash();
  } catch (error) { say(String(error), 0); }
});

filterEl.addEventListener('input', () => {
  if (!treeFrame) treeFrame = requestAnimationFrame(renderTree);
});
filterEl.addEventListener('keydown', ev => {
  if (ev.key === 'Enter') {
    if (treeFrame) renderTree();
    const first = treeEl.querySelector('.row:not(.dir)');
    if (first) openFile(first.dataset.path);
  }
  if (ev.key === 'Escape') { filterEl.value = ''; renderTree(); filterEl.blur(); }
});

// küçük isim sorma kutusu (prompt yerine)
function askName(placeholder, initial = '') {
  return new Promise(res => {
    askEl.hidden = false;
    askEl.placeholder = placeholder;
    askEl.value = initial;
    askEl.focus();
    const dot = initial.lastIndexOf('.');
    askEl.setSelectionRange(0, dot > 0 ? dot : initial.length);
    const done = v => { askEl.hidden = true; askEl.onkeydown = askEl.onblur = null; res(v); };
    askEl.onkeydown = ev => {
      if (ev.key === 'Enter') done(askEl.value.trim() || null);
      if (ev.key === 'Escape') done(null);
    };
    askEl.onblur = () => done(null);
  });
}

function targetDir() {
  if (selected && flat().indexOf(selected) < 0 && selected !== current?.path) return selected; // klasör seçili
  if (focusedNote()) return dirname(focusedNote().path);
  return root;
}

async function newNote(dir = targetDir()) {
  const name = await askName('Not adı');
  if (!name) return;
  const p = await invoke('create_note', { dir, name });
  openDirs.add(dir);
  store.set('openDirs', JSON.stringify([...openDirs]));
  await loadTree();
  openFile(p);
}

async function newDir(dir = targetDir()) {
  const name = await askName('Klasör adı');
  if (!name) return;
  const p = await invoke('create_dir', { dir, name });
  openDirs.add(dir);
  openDirs.add(p);
  store.set('openDirs', JSON.stringify([...openDirs]));
  await loadTree();
}

async function renameSelected() {
  const old = selected;
  if (!old) return;
  const name = await askName('Yeni ad', base(old));
  if (!name || name === base(old)) return;
  await flush();
  try {
    await updateEntryPath(old, await invoke('rename', { path: old, name }));
  } catch (e) { say(String(e)); }
}

async function moveEntry(path, dir) {
  if (movingEntry) return;
  movingEntry = true;
  workspace.inert = true;
  try {
    for (const note of [current, second]) if (note?.saveFailed) scheduleSave(note);
    await flush();
    if ([current, second].some(note => note?.saveFailed)) return;
    const destination = await invoke('move_entry', { root, path, dir });
    if (destination === path) return;
    openDirs.add(dir);
    workspace.inert = false;
    await updateEntryPath(path, destination);
    say('Taşındı');
  } catch (e) {
    say(String(e), 0);
  } finally {
    workspace.inert = false;
    movingEntry = false;
  }
}

async function updateEntryPath(old, destination) {
  const moved = path => path === old ? destination : path.startsWith(old + '/') ? destination + path.slice(old.length) : path;
  const affected = current && moved(current.path) !== current.path;
  if (affected) snapshot();
  const secondAffected = second && moved(second.path) !== second.path;
  if (secondAffected) snapshotSecond();
  for (const tab of [...tabs, ...secondTabs]) {
    const path = moved(tab.path);
    if (path === tab.path) continue;
    tab.path = path;
    delete tab.editorState;
  }
  for (const [path, color] of [...folderColors]) {
    const next = moved(path);
    if (next === path) continue;
    folderColors.delete(path);
    folderColors.set(next, color);
  }
  for (const path of [...openDirs]) {
    const next = moved(path);
    if (next === path) continue;
    openDirs.delete(path);
    openDirs.add(next);
  }
  saveFolderColors();
  store.set('openDirs', JSON.stringify([...openDirs]));
  selected = destination;
  saveTabs();
  renderTabs();
  if (affected) await showFile(tabs[active]);
  if (secondAffected) await showSecondFile(secondTabs[secondActive]);
  renderSecondTabs();
  if (root) await loadTree();
}

function confirmBox(html, okText = 'Tamam') {
  return new Promise(res => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog"><p>${html}</p><div class="modal-btns">
      <button class="cancel">Vazgeç</button><button class="ok danger">${okText}</button></div></div>`;
    const done = v => { document.removeEventListener('keydown', key, true); bg.remove(); res(v); };
    const key = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
    };
    bg.addEventListener('mousedown', e => { if (e.target === bg) done(false); });
    bg.querySelector('.cancel').onclick = () => done(false);
    bg.querySelector('.ok').onclick = () => done(true);
    document.addEventListener('keydown', key, true);
    document.body.append(bg);
    bg.querySelector('.ok').focus();
  });
}

async function trashSelected() {
  if (!selected) return;
  const ok = await confirmBox(`<b>${esc(base(selected))}</b> çöp kutusuna taşınsın mı?`, 'Sil');
  if (!ok) return;
  const sel = selected;
  const gone = t => t.path === sel || t.path.startsWith(sel + '/');
  const act = tabs[active];
  await flush();
  const bin = await invoke('trash', { root, path: sel });
  trashLog.push({ from: sel, bin, root });
  if (trashLog.length > 30) trashLog.shift();
  store.set('trashLog', JSON.stringify(trashLog));
  for (const path of folderColors.keys()) if (gone({ path })) folderColors.delete(path);
  saveFolderColors();
  tabs = tabs.filter(t => !gone(t));
  const otherTab = secondTabs[secondActive];
  secondTabs = secondTabs.filter(t => !gone(t));
  if (otherTab && gone(otherTab)) {
    secondActive = secondTabs.length ? 0 : -1;
    await showSecondFile(secondTabs[secondActive]);
  } else secondActive = secondTabs.indexOf(otherTab);
  renderSecondTabs();
  selected = null;
  await loadTree();
  if (act && gone(act)) {
    disposeView(); current = null; active = -1;
    tabs.length ? activate(0) : (showEmpty(), saveTabs(), renderTabs());
  } else { active = tabs.indexOf(act); saveTabs(); renderTabs(); }
  say('Silindi — geri almak için Ctrl+Z', 6000);
}

// Son silineni geri getirir (Ctrl+Z, düzenleyici dışındayken; ya da sağ tık menüsü).
const trashLog = JSON.parse(store.get('trashLog') || '[]');
async function undoTrash() {
  const last = trashLog.pop();
  store.set('trashLog', JSON.stringify(trashLog));
  if (!last) return say('Geri alınacak silme yok');
  try {
    const path = await invoke('restore', { from: last.bin, to: last.from });
    if (last.root === root) await loadTree();
    selected = path;
    updateTreeSelection();
    say(`Geri getirildi: ${base(path)}`, 4000);
  } catch (error) { say('Geri getirilemedi: ' + error, 0); }
}

$('#vault').onclick = async () => {
  const dir = T.dialog?.open
    ? await T.dialog.open({ directory: true })
    : await invoke('plugin:dialog|open', { options: { directory: true } });
  if (dir) setRoot(dir);
};

async function setRoot(dir) {
  await flush();
  disposeView();
  closeSecondPane();
  root = dir;
  store.set('root', dir);
  $('#vault').textContent = base(dir);
  $('#vault').title = dir;
  current = null; selected = null;
  tabs = []; active = -1;
  renderTabs();
  showEmpty();
  treeSig = '';
  try {
    await vaultChanges;
    if (root === dir) await invoke('watch_vault', { root: dir });
  } catch (err) { console.warn('izleme:', err); }
  await loadTree();
}

function showEmpty() {
  view.style.zoom = '';
  fmtEl.hidden = true;
  modeBtn.hidden = true;
  view.className = 'view';
  view.innerHTML = '<p class="empty">Soldan bir dosya seç ya da pencereye bir dosya sürükle.</p>';
}

// ---------- kaydetme ----------
let pendingWrite = Promise.resolve();
const pendingNotes = new Map();
const queuedSaves = new Map();

function scheduleSave(note = current) {
  statusEl.textContent = '•';
  clearTimeout(pendingNotes.get(note));
  pendingNotes.set(note, setTimeout(() => flushNote(note), 500));
}

function flush() {
  for (const note of pendingNotes.keys()) flushNote(note);
  return pendingWrite;
}

function flushNote(note) {
  if (!pendingNotes.has(note)) return pendingWrite;
  clearTimeout(pendingNotes.get(note));
  pendingNotes.delete(note);
  const { path, text } = note;
  const save = { text };
  queuedSaves.set(path, save);
  pendingWrite = pendingWrite.then(async () => {
    try {
      await invoke('write_text', { path, content: text.toString() });
      note.saveFailed = false;
      if (note === focusedNote() && note.text === text) say('kaydedildi', 1200);
    } catch (e) {
      note.saveFailed = true;
      say('Kaydedilemedi: ' + e, 0);
    } finally {
      if (queuedSaves.get(path) === save) queuedSaves.delete(path);
    }
  });
  return pendingWrite;
}

let tabs = [];   // [{ path, scroll, editorState, text, preview }]
let active = -1;

function saveTabs() { store.set('tabs', JSON.stringify({ paths: tabs.map(t => t.path), active })); }

let renderedPaths = [];
function renderTabs() {
  const paths = tabs.map(t => t.path);
  if (paths.length !== renderedPaths.length || paths.some((path, i) => path !== renderedPaths[i])) {
    renderedPaths = paths;
    tabsEl.replaceChildren(...tabs.map((t, i) => {
      const d = document.createElement('div');
      d.className = 'tab';
      d.title = t.path;
      d.dataset.i = i;
      const n = document.createElement('span');
      n.textContent = base(t.path).replace(/\.(md|markdown)$/i, '');
      const x = document.createElement('b');
      x.className = 'x';
      x.textContent = '✕';
      d.append(n, x);
      return d;
    }));
  }
  tabsEl.querySelector('.tab.on')?.classList.remove('on');
  tabsEl.children[active]?.classList.add('on');
  tabsEl.children[active]?.scrollIntoView({ inline: 'nearest' });
}

// şerit kaydırma katmanı yazıyı bulanıklaştırmasın diye overflow:hidden; tekerlekle elle kaydır
tabsEl.addEventListener('wheel', ev => { tabsEl.scrollLeft += ev.deltaY + ev.deltaX; }, { passive: true });

tabsEl.addEventListener('mousedown', ev => {
  const t = ev.target.closest('.tab');
  if (!t) return;
  const i = +t.dataset.i;
  if (ev.button === 1 || ev.target.classList.contains('x')) { ev.preventDefault(); closeTab(i); }
  else if (ev.button === 0 && i !== active) activate(i);
});

// açık sekmenin kaydırma / imleç konumunu sakla
function snapshot() {
  const t = tabs[active];
  if (!t || current?.path !== t.path) return;
  const ta = current.ed;
  t.scroll = ta ? ta.scrollTop : view.scrollTop;
  if (ta) t.editorState = ta.state;
  t.text = current.text;
  t.preview = current.kind === 'md' && !current.editing;
}

async function activate(i) {
  snapshot();
  active = i;
  saveTabs();
  renderTabs();
  await showFile(tabs[i]);
}

// Dosya zaten açıksa o sekmeye geçer, değilse yeni sekmede açar.
async function openFile(path) {
  if (focusSecond) return openSecondFile(path);
  let i = tabs.findIndex(t => t.path === path);
  if (i >= 0 && i === active) { updateTreeSelection(); current?.ed?.focus(); return; }
  if (i < 0) { i = active + 1; tabs.splice(i, 0, { path }); }
  await activate(i);
}

function closeTab(i) {
  if (i < 0 || i >= tabs.length) return;
  if (i === active) flush();
  tabs.splice(i, 1);
  if (i < active) active--;
  else if (i === active) {
    disposeView();
    current = null;
    if (!tabs.length) { active = -1; saveTabs(); renderTabs(); showEmpty(); renderTree(); return; }
    active = -1;
    return activate(Math.min(i, tabs.length - 1));
  }
  saveTabs(); renderTabs();
}

function cycleTab(d) {
  if (tabs.length > 1) activate((active + d + tabs.length) % tabs.length);
}

function disposeView() {
  ++openToken;
  ++findSeq;
  current?.stopPdf?.();
  current?.pdf?.destroy();
  current?.ed?.destroy();
}

// ---------- dosya gösterme ----------
async function showFile(tab) {
  const path = tab.path;
  flush();
  disposeView();
  const kind = KIND[ext(path)] || 'txt';
  current = { path, kind, tab, editing: false };
  if (!focusSecond) selected = path;
  modeBtn.hidden = kind !== 'md';
  fmtEl.hidden = true;
  statusEl.textContent = '';
  view.className = 'view ' + kind;
  zoomStyle(kind);
  view.replaceChildren();
  view.scrollTop = 0;
  updateTreeSelection();
  if (!focusSecond) hits = [];
  const token = ++openToken;
  try {
    await RENDER[kind](path, token);
    if (stale(token)) return;
    // sekmeye geri dönünce eski konum
    if (tab.scroll) (current.ed || view).scrollTop = tab.scroll;
  } catch (e) {
    if (token === openToken) view.innerHTML = `<p class="empty">Açılamadı: ${esc(e)}</p>`;
  }
  if (token === openToken) refind();
}
const stale = t => t !== openToken;

async function openEditor(path, token) {
  const tab = current.tab;
  const text = second?.path === path && second.text != null ? second.text :
    tab.text ?? queuedSaves.get(path)?.text ?? await invoke('read_text', { path });
  if (stale(token)) return;
  current.text = second?.path === path && second.text != null ? second.text : text;
  if (tab.preview && current.kind === 'md') await showPreview();
  else showEditor(tab.editorState?.doc === current.text ? tab.editorState : undefined);
}

const RENDER = {
  md: openEditor,
  txt: openEditor,

  async html(path, token, c = current, surface = view, isStale = stale) {
    const text = await invoke('read_text', { path });
    if (isStale(token)) return;
    const f = document.createElement('iframe');
    // Betik içeren HTML (sunum/slayt desteleri) çalışsın diye allow-scripts.
    // allow-same-origin verilmez: belge opak kökende kalır; uygulamanın
    // DOM'una, Tauri API'lerine ve dosya sistemine erişemez.
    f.sandbox = /<script[\s>]/i.test(text) ? 'allow-scripts' : 'allow-same-origin';
    f.srcdoc = text;
    surface.append(f);
  },

  async img(path, _token, _note = current, surface = view) {
    const i = document.createElement('img');
    i.src = fileSrc(path);
    surface.append(i);
  },

  async docx(path, token, c = current, surface = view, isStale = stale) {
    const html = await invoke('read_docx', { path });
    if (isStale(token)) return;
    const d = document.createElement('div');
    d.className = 'doc';
    d.innerHTML = html || '<p class="empty">Boş belge</p>';
    surface.append(d);
  },

  async csv(path, token, c = current, surface = view, isStale = stale) {
    const queued = queuedSaves.get(path)?.text;
    const text = queued != null ? String(queued) : await invoke('read_text', { path });
    if (isStale(token)) return;
    const sep = csvSep(text);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const tail = /\r?\n$/.test(text) ? eol : '';
    const rows = parseCsv(text, sep);
    if (!rows.length) rows.push(['']);
    const max = 5000;
    c.text = text;
    // Hücreler düzenlenebilir; tüm satırlar (gösterilmeyenler dahil) geri yazılır.
    const onEdit = () => {
      c.text = rows.map(r => r.map(v => csvCell(v, sep)).join(sep)).join(eol) + tail;
      scheduleSave(c);
    };
    showSheets([{ name: base(path), rows, shown: max, more: Math.max(0, rows.length - max) }], surface, onEdit);
  },

  async sheet(path, token, c = current, surface = view, isStale = stale) {
    const sheets = await invoke('read_sheet', { path });
    if (isStale(token)) return;
    showSheets(sheets, surface);
  },

  async pdf(path, token, c = current, surface = view, isStale = stale) {
    const buf = await invoke('read_bytes', { path });
    if (isStale(token)) return;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    if (isStale(token)) return doc.destroy();
    c.pdf = doc;
    const first = (await doc.getPage(1)).getViewport({ scale: 1 });
    if (isStale(token)) return;
    c.sizes = Array.from({ length: doc.numPages }, () => [first.width, first.height]);
    layoutPdf(c, surface);
    say(`${doc.numPages} sayfa`, 0);
    measurePdf(c, token, surface, isStale);
  },
};

// İlk sayfa hemen yerleşir. Diğer sayfaların gerçek ölçüleri arka planda alınır.
async function measurePdf(c, token, surface, isStale) {
  const batchSize = 16;
  try {
    for (let start = 2; start <= c.pdf.numPages; start += batchSize) {
      const count = Math.min(batchSize, c.pdf.numPages - start + 1);
      const sizes = await Promise.all(Array.from({ length: count }, async (_, i) => {
        const vp = (await c.pdf.getPage(start + i)).getViewport({ scale: 1 });
        return [vp.width, vp.height];
      }));
      if (isStale(token)) return;
      sizes.forEach((size, i) => {
        const index = start + i - 1;
        c.sizes[index] = size;
        surface.children[index].style.height = c.pdfWidth * size[1] / size[0] + 'px';
      });
    }
  } catch (error) {
    if (!isStale(token)) console.warn(error);
  }
}

function layoutPdf(c = current, surface = view) {
  const doc = c.pdf;
  c.stopPdf?.();
  const width = c.pdfWidth = Math.max(1, Math.min(surface.clientWidth - 32, 1000) * zoom);
  const dpr = window.devicePixelRatio || 1;
  const pagesInRange = new Map();
  const stopPage = (wrap, job) => {
    pagesInRange.delete(wrap);
    job.task?.cancel();
    job.canvas?.remove();
  };
  let observing = true;
  const io = new IntersectionObserver(entries => {
    if (!observing) return;
    for (const { target: wrap, isIntersecting } of entries) {
      const previous = pagesInRange.get(wrap);
      if (!isIntersecting) {
        if (previous) stopPage(wrap, previous);
        continue;
      }
      if (previous) continue;
      const job = {};
      pagesInRange.set(wrap, job);
      drawPage(doc, wrap, job, width, dpr, () => pagesInRange.get(wrap) === job)
        .catch(error => {
          if (pagesInRange.get(wrap) !== job) return;
          stopPage(wrap, job);
          console.warn(error);
        });
    }
  }, { root: surface, rootMargin: '600px' });
  c.stopPdf = () => {
    observing = false;
    io.disconnect();
    for (const [wrap, job] of pagesInRange) stopPage(wrap, job);
  };
  const frag = document.createDocumentFragment();
  c.sizes.forEach(([pw, ph], i) => {
    const wrap = document.createElement('div');
    wrap.className = 'page';
    wrap.style.width = width + 'px';
    wrap.style.height = width * ph / pw + 'px';
    wrap.dataset.n = i + 1;
    frag.append(wrap);
    io.observe(wrap);
  });
  surface.replaceChildren(frag);
}

const pdfResize = new ResizeObserver(() => {
  for (const [note, surface] of [[current, view], [second, secondView]]) {
    if (!note?.sizes || !surface.clientWidth) continue;
    const width = Math.max(1, Math.min(surface.clientWidth - 32, 1000) * zoom);
    if (width === note.pdfWidth) continue;
    const fraction = surface.scrollTop / Math.max(1, surface.scrollHeight);
    layoutPdf(note, surface);
    surface.scrollTop = fraction * surface.scrollHeight;
    if (note === focusedNote()) refind(true);
  }
});
pdfResize.observe(view);
pdfResize.observe(secondView);

async function drawPage(doc, wrap, job, width, dpr, active) {
  const page = await doc.getPage(+wrap.dataset.n);
  if (!active()) return;
  const scale = width / page.getViewport({ scale: 1 }).width;
  const vp = page.getViewport({ scale: scale * dpr });
  const canvas = job.canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));
  wrap.style.height = vp.height / dpr + 'px';
  wrap.prepend(canvas);
  job.task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
  await job.task.promise;
}

// ---------- md / txt düzenleyici (CodeMirror, canlı önizleme) ----------
const edOf = () => focusedNote()?.ed || null;

function focusPane(isSecond) {
  if (focusSecond === isSecond) return;
  clearTimeout(refindTimer);
  ++findSeq;
  clearHits();
  focusSecond = isSecond;
  primaryPane.classList.toggle('focused', !isSecond);
  secondPane.classList.toggle('focused', isSecond);
  selected = focusedNote()?.path ?? null;
  updateTreeSelection();
  refind();
}

function snapshotSecond() {
  if (!second) return;
  second.tab.text = second.text;
  second.tab.editorState = second.ed?.state;
  second.tab.scroll = (second.ed || secondView).scrollTop;
}

function disposeSecond() {
  if (!second) return;
  flushNote(second);
  second.stopPdf?.();
  second.pdf?.destroy();
  second.ed?.destroy();
  second = null;
}

function closeSecondPane() {
  if (secondPane.hidden) return;
  focusPane(false);
  disposeSecond();
  secondTabs = [];
  secondActive = -1;
  renderSecondTabs();
  secondView.replaceChildren();
  workspace.classList.remove('split-side', 'split-stack');
  secondPane.hidden = true;
  current?.ed?.focus();
}

function setEditorSplit(layout) {
  if (layout === 'close') { closeSecondPane(); return; }
  workspace.classList.remove('split-side', 'split-stack');
  workspace.classList.add('split-' + layout);
  if (!secondPane.hidden) return;
  secondPane.hidden = false;
  showSecondFile();
  focusPane(true);
  secondView.focus();
}

function renderSecondTabs() {
  secondTabsEl.replaceChildren(...secondTabs.map((tab, i) => {
    const el = document.createElement('div');
    el.className = 'tab' + (i === secondActive ? ' on' : '');
    el.dataset.index = i;
    el.title = tab.path;
    const label = document.createElement('span');
    label.textContent = base(tab.path).replace(/\.(md|markdown)$/i, '');
    const close = document.createElement('button');
    close.className = 'x';
    close.type = 'button';
    close.setAttribute('aria-label', 'Sekmeyi kapat');
    close.textContent = '×';
    el.append(label, close);
    return el;
  }));
  secondTabsEl.children[secondActive]?.scrollIntoView({ inline: 'nearest' });
}

async function openSecondFile(path) {
  let index = secondTabs.findIndex(tab => tab.path === path);
  if (index < 0) {
    index = secondTabs.length;
    secondTabs.push({ path });
  }
  await activateSecond(index);
}

async function activateSecond(index) {
  if (index === secondActive) { second?.ed?.focus(); return; }
  snapshotSecond();
  secondActive = index;
  renderSecondTabs();
  await showSecondFile(secondTabs[index]);
}

function closeSecondTab(index) {
  if (index < 0 || index >= secondTabs.length) return;
  secondTabs.splice(index, 1);
  if (index === secondActive) {
    secondActive = Math.min(index, secondTabs.length - 1);
    showSecondFile(secondTabs[secondActive]);
  } else if (index < secondActive) secondActive--;
  renderSecondTabs();
}

async function showSecondFile(tab) {
  if (focusSecond) { ++findSeq; clearHits(); }
  disposeSecond();
  secondView.replaceChildren();
  secondView.className = 'view';
  secondMode.hidden = true;
  if (!tab) {
    if (focusSecond) { qnEl.textContent = ''; updateTreeSelection(); }
    secondView.innerHTML = '<p class="empty">Bu panel için sol listeden bir dosya aç.</p>';
    return;
  }
  const { path } = tab;
  const kind = KIND[ext(path)] || 'txt';
  const note = second = { tab, path, kind };
  const isStale = () => second !== note;
  secondView.classList.add(kind);
  zoomStyle(kind, secondView);
  try {
    if (kind === 'md' || kind === 'txt') {
      note.text = current?.path === path && current.text != null ? current.text :
        tab.text ?? queuedSaves.get(path)?.text ?? await invoke('read_text', { path });
      if (isStale()) return;
      if (current?.path === path && current.text != null) note.text = current.text;
      secondMode.hidden = kind !== 'md';
      if (tab.preview && kind === 'md') await showPreview(note, secondView);
      else showEditor(tab.editorState?.doc === note.text ? tab.editorState : undefined, note, secondView);
    } else await RENDER[kind](path, null, note, secondView, isStale);
    if (isStale()) return;
    if (tab.scroll) (note.ed || secondView).scrollTop = tab.scroll;
  } catch (error) {
    if (!isStale()) secondView.innerHTML = `<p class="empty">Açılamadı: ${esc(error)}</p>`;
  }
  if (focusSecond && !isStale()) {
    selected = path;
    updateTreeSelection();
    refind();
  }
}

primaryPane.addEventListener('pointerdown', () => focusPane(false), true);
secondPane.addEventListener('pointerdown', () => focusPane(true), true);
secondTabsEl.addEventListener('click', event => {
  const tab = event.target.closest('.tab');
  if (!tab) return;
  if (event.target.closest('.x')) closeSecondTab(+tab.dataset.index);
  else activateSecond(+tab.dataset.index);
});
$('#close-pane').onclick = closeSecondPane;
secondTabsEl.addEventListener('wheel', event => { secondTabsEl.scrollLeft += event.deltaY + event.deltaX; }, { passive: true });
for (const surface of [tabsEl, secondTabsEl, view, secondView]) {
  surface.addEventListener('contextmenu', event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    showFmt(event.clientX, event.clientY, true);
  });
}

function showEditor(state, note = current, surface = view) {
  note.editing = true;
  (note === second ? secondMode : modeBtn).textContent = 'Önizle';
  note.ed?.destroy();
  const host = document.createElement('div');
  host.className = 'ed';
  surface.replaceChildren(host);
  note.ed = mountEditor(note, host, state);
  note.text = note.ed.state.doc;
  if (state) note.ed.setHits([], -1);
  if (note === focusedNote()) note.ed.focus();
}

function mountEditor(note, host, state) {
  const dir = dirname(note.path);
  const f = name => () => { const editor = edOf(); if (editor) FMT[name](editor); };
  host.addEventListener('focusin', () => {
    if (note === current || note === second) focusPane(note === second);
  });
  return createEditor(host, {
    doc: note.text,
    state,
    md: note.kind === 'md',
    onChange: (text, editorView, changes) => {
      const source = [current, second].find(candidate => candidate?.ed?.view === editorView);
      if (!source || source.syncing) return;
      source.text = text;
      const other = source === current ? second : current;
      if (other?.path === source.path) {
        clearTimeout(pendingNotes.get(other));
        pendingNotes.delete(other);
        other.syncing = true;
        try {
          other.ed?.syncChanges(changes);
          other.text = other.ed?.state.doc ?? text;
        } finally { other.syncing = false; }
      }
      for (const tab of [...tabs, ...secondTabs]) {
        if (tab.path === source.path && tab !== source.tab && tab !== other?.tab) {
          tab.text = text;
          delete tab.editorState;
        }
      }
      scheduleSave(source);
      refind(true);
    },
    keys: {
      'Mod-f': openFind,
      'Mod-b': f('bold'), 'Mod-i': f('italic'), 'Mod-Shift-s': f('strike'), 'Mod-k': f('link'),
      'Mod-h': f('heading'), 'Mod-`': f('code'), 'Mod-Shift-k': f('codeblock'),
      'Mod-Shift-8': f('ul'), 'Mod-Shift-7': f('ol'), 'Mod-Shift-9': f('task'),
    },
    onPaste,
    onContextMenu: ev => {
      ev.preventDefault();
      const owner = [current, second].find(candidate => candidate?.ed?.view.dom.contains(ev.target));
      if (owner) {
        focusPane(owner === second);
        owner.ed.focus();
      }
      showFmt(ev.clientX, ev.clientY);
      return true;
    },
    resolveImage: url => imgSrc(dir, url),
    openLink: (href, wiki) => wiki
      ? followLink(dir, /\.\w+$/.test(wiki) ? wiki : wiki + '.md')
      : openHref(dir, href),
  });
}

function imgSrc(dir, url) {
  if (/^(https?|data|asset):/i.test(url)) return url;
  let p;
  try { p = decodeURI(url); } catch { p = url; }
  return fileSrc(p.startsWith('/') ? p : findFile(resolve(dir, p)) || resolve(dir, p));
}

function openHref(dir, href) {
  if (!href || href.startsWith('#')) return;
  if (/^(https?|mailto):/i.test(href)) return invoke('plugin:opener|open_url', { url: href });
  let p;
  try { p = decodeURI(href); } catch { p = href; }
  followLink(dir, p);
}

// Önizlemede "> [!note] Başlık" alıntılarını renkli kutuya çevirir.
function calloutify(rootEl) {
  for (const bq of rootEl.querySelectorAll('blockquote')) {
    const p = bq.firstElementChild;
    if (p?.tagName !== 'P') continue;
    const first = p.firstChild;
    const m = first?.nodeType === 3 && /^\[!([\w-]+)\][+-]?[ \t]*([^\n]*)\n?/.exec(first.data);
    if (!m) continue;
    const [color, label] = calloutOf(m[1]);
    first.data = first.data.slice(m[0].length);
    const box = document.createElement('div');
    box.className = 'callout co-' + color;
    const title = document.createElement('div');
    title.className = 'callout-title';
    // başlık satırı: ilk metindeki satır sonuna kadar (satır içi biçimler varsa onlar da)
    if (m[2].trim()) {
      title.textContent = m[2].trim();
    } else title.textContent = label;
    const body = document.createElement('div');
    body.className = 'callout-body';
    body.append(...bq.childNodes);
    if (!p.textContent.trim() && !p.querySelector('img')) p.remove();
    box.append(title, body);
    bq.replaceWith(box);
  }
}

async function showPreview(note = current, surface = view) {
  note.editing = false;
  if (note.ed) note.tab.editorState = note.ed.state;
  note.ed?.destroy();
  note.ed = null;
  fmtEl.hidden = true;
  (note === second ? secondMode : modeBtn).textContent = 'Düzenle';
  const html = await invoke('render_md', { src: wikify(note.text.toString()) });
  if ((note !== current && note !== second) || note.editing) return;
  const d = document.createElement('div');
  d.className = 'doc mdprev';
  d.innerHTML = html;
  calloutify(d);
  fixLinks(d, dirname(note.path));
  d.addEventListener('click', ev => {
    if (!ev.target.closest('a, input') && !String(getSelection())) toggleMode(note, surface);
  });
  surface.replaceChildren(d);
}

async function toggleMode(note = focusedNote(), surface = focusedView()) {
  if (note?.kind !== 'md') return;
  clearHits();
  note.tab.preview = note.editing;
  if (note.editing) {
    flushNote(note);
    await showPreview(note, surface);
  } else {
    const state = note.tab.editorState;
    showEditor(state?.doc === note.text ? state : undefined, note, surface);
  }
  refind();
}
modeBtn.onclick = () => toggleMode(current, view);
secondMode.onclick = () => toggleMode(second, secondView);

// [[Not]] → [Not](<Not.md>),  ![[resim.png]] → ![](<resim.png>)
function wikify(text) {
  return text.replace(/(!?)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (m, bang, target, label) => {
    target = target.trim();
    if (bang) return `![](<${target}>)`;
    const file = /\.\w+$/.test(target) ? target : target + '.md';
    return `[${label || target}](<${file}>)`;
  });
}

function fixLinks(el, dir) {
  for (const img of el.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (!/^[a-z]+:/i.test(src)) img.src = imgSrc(dir, src);
  }
  for (const a of el.querySelectorAll('a[href]')) {
    a.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      const href = a.getAttribute('href');
      if (href.startsWith('#')) return el.querySelector(decodeURI(href))?.scrollIntoView();
      openHref(dir, href);
    });
  }
}

// Önce göreli yol, yoksa kasada aynı adlı dosya.
function findFile(abs) {
  const all = flat();
  if (all.includes(abs)) return abs;
  const name = base(abs).toLocaleLowerCase('tr');
  return all.find(p => base(p).toLocaleLowerCase('tr') === name) || null;
}

async function followLink(dir, href) {
  const p = findFile(resolve(dir, href));
  if (p) return openFile(p);
  if (ext(href) === 'md') {
    const stem = resolve(dir, href.slice(0, -3));
    const textFile = findFile(stem + '.txt') || findFile(stem);
    if (textFile) return openFile(textFile);
    const np = await invoke('create_note', { dir, name: base(href) });
    await loadTree();
    return openFile(np);
  }
  say('Bulunamadı: ' + href);
}

// Seçimi değiştirir (CodeMirror geçmişine girer, Ctrl+Z ile geri alınır).
function replace(ta, start, end, text, selA = start + text.length, selB = selA) {
  ta.focus();
  ta.replaceRange(start, end, text, selA, selB);
}
function insert(ta, s) { replace(ta, ta.selectionStart, ta.selectionEnd, s); }

// ---------- biçimlendirme ----------
const fmtEl = $('#fmt');

// **seçim** — zaten sarılıysa kaldırır
function wrap(ta, mark, endMark = mark, ph = 'metin') {
  const { selectionStart: a, selectionEnd: b, value: v } = ta;
  if (v.slice(a - mark.length, a) === mark && v.slice(b, b + endMark.length) === endMark) {
    return replace(ta, a - mark.length, b + endMark.length, v.slice(a, b), a - mark.length, b - mark.length);
  }
  const inner = v.slice(a, b) || ph;
  replace(ta, a, b, mark + inner + endMark, a + mark.length, a + mark.length + inner.length);
}

// seçili satırların başına önek ekler / kaldırır
function lines(ta, fn) {
  const v = ta.value;
  const a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
  let b = v.indexOf('\n', ta.selectionEnd - (ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n' ? 1 : 0));
  if (b < 0) b = v.length;
  const out = v.slice(a, b).split('\n').map(fn).join('\n');
  replace(ta, a, b, out, a, a + out.length);
}
const LIST = /^(\s*)(- \[[ xX]\] |[-*+] |\d+\. |> )/;
function prefix(ta, p) {
  const v = ta.value;
  const a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
  const first = v.slice(a, v.indexOf('\n', a) < 0 ? v.length : v.indexOf('\n', a));
  const has = first.replace(/^\s*/, '').startsWith(p === '1. ' ? '1. ' : p);
  let n = 0;
  lines(ta, l => {
    const [, ind = ''] = l.match(/^(\s*)/);
    const body = l.slice(ind.length).replace(LIST, '');
    if (has) return ind + body;
    return ind + (p === '1. ' ? `${++n}. ` : p) + body;
  });
}

function heading(ta) {
  lines(ta, l => {
    const m = l.match(/^(#{1,6}) /);
    const lvl = m ? m[1].length : 0;
    const body = m ? l.slice(m[0].length) : l;
    return lvl >= 3 ? body : '#'.repeat(lvl + 1) + ' ' + body;
  });
}

function block(ta, text, selOff = 0, selLen = 0) {
  const { selectionStart: a, value: v } = ta;
  const pre = a === 0 || v[a - 1] === '\n' ? (a === 0 || v[a - 2] === '\n' ? '' : '\n') : '\n\n';
  const start = a + pre.length + selOff;
  replace(ta, a, ta.selectionEnd, pre + text + '\n', start, start + selLen);
}

const FMT = {
  bold: ta => wrap(ta, '**'),
  italic: ta => wrap(ta, '*'),
  strike: ta => wrap(ta, '~~'),
  code: ta => wrap(ta, '`', '`', 'kod'),
  heading,
  ul: ta => prefix(ta, '- '),
  ol: ta => prefix(ta, '1. '),
  task: ta => prefix(ta, '- [ ] '),
  quote: ta => prefix(ta, '> '),
  callout: ta => {
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const body = (sel || 'Metin').split('\n').map(l => '> ' + l).join('\n');
    block(ta, '> [!note] Not\n' + body, 10, 3);
  },
  codeblock: ta => {
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    block(ta, '```\n' + (sel || 'kod') + '\n```', 4, (sel || 'kod').length);
  },
  link: ta => {
    const { selectionStart: a, selectionEnd: b, value: v } = ta;
    const t = v.slice(a, b);
    if (/^https?:\/\/\S+$/.test(t)) return replace(ta, a, b, `[bağlantı](${t})`, a + 1, a + 9);
    const txt = t || 'bağlantı';
    replace(ta, a, b, `[${txt}](https://)`, a + txt.length + 3, a + txt.length + 11);
  },
  table: ta => block(ta, '| Başlık | Başlık |\n| --- | --- |\n|  |  |\n|  |  |', 2, 6),
  hr: ta => block(ta, '---'),
};

Object.assign(FMT, {
  cut: () => document.execCommand('cut'),
  copy: () => document.execCommand('copy'),
  paste: ta => navigator.clipboard.readText().then(text => {
    if (ta !== edOf()) return;
    const rows = tabSeparatedRows(text);
    if (rows) pasteTable(ta, rows);
    else insert(ta, text);
  }).catch(() => say('Yapıştırmak için Ctrl+V')),
  all: ta => ta.select(),
});

function showFmt(x, y, layoutsOnly = false) {
  fmtEl.classList.toggle('layouts-only', layoutsOnly);
  const split = workspace.classList.contains('split-side') ? 'side' : secondPane.hidden ? null : 'stack';
  for (const button of fmtEl.querySelectorAll('[data-split]')) {
    const layout = button.dataset.split;
    button.hidden = layout === 'close' && !split;
    if (layout !== 'close') button.setAttribute('aria-pressed', String(layout === split));
  }
  fmtEl.hidden = false;
  const r = fmtEl.getBoundingClientRect();
  fmtEl.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  fmtEl.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
}
const hideFmt = () => { fmtEl.hidden = true; };
fmtEl.addEventListener('mousedown', ev => ev.preventDefault()); // textarea odağı kaybolmasın
fmtEl.addEventListener('click', ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  hideFmt();
  const ta = edOf();
  if (b.dataset.split) setEditorSplit(b.dataset.split);
  else if (ta) FMT[b.dataset.f](ta);
});
document.addEventListener('mousedown', ev => { if (!fmtEl.contains(ev.target)) hideFmt(); });
window.addEventListener('blur', hideFmt);
workspace.addEventListener('scroll', hideFmt, true);


function mdLink(abs, path = focusedNote().path) {
  const dir = dirname(path);
  const rel = abs.startsWith(dir + '/') ? abs.slice(dir.length + 1) : abs;
  return IMG.test(abs) ? `![](<${rel}>)` : `[${base(abs)}](<${rel}>)`;
}

function clipboardTable(clipboard) {
  if (!clipboard) return null;
  const html = clipboard.getData('text/html');
  if (html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const tables = template.content.querySelectorAll('table');
    if (tables.length === 1 && !tables[0].querySelector('[rowspan], [colspan]')) {
      const rows = Array.from(tables[0].rows, row => Array.from(row.cells, cell => cell.textContent));
      if (isRectangularTable(rows)) return rows;
    }
  }
  return tabSeparatedRows(clipboard.getData('text/plain'));
}

function tabSeparatedRows(text) {
  text = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const rows = text.split('\n').map(line => line.split('\t'));
  return isRectangularTable(rows) ? rows : null;
}

function isRectangularTable(rows) {
  return rows.length >= 2 && rows[0].length >= 2 && rows.every(row => row.length === rows[0].length);
}

function pasteTable(ta, rows) {
  const row = cells => '| ' + cells.map(cell => cell.trim().replace(/\s*\n\s*/g, ' ')
    .replaceAll('\\', '\\\\').replaceAll('|', '\\|')).join(' | ') + ' |';
  const lines = [row(rows[0]), row(rows[0].map(() => '---')), ...rows.slice(1).map(row)];
  const { selectionStart, selectionEnd } = ta;
  const prefix = selectionStart === 0 ? '' : '\n\n';
  replace(ta, selectionStart, selectionEnd, prefix + lines.join('\n') + '\n\n');
}

function onPaste(ev) {
  const ta = edOf();
  const rows = ta && clipboardTable(ev.clipboardData);
  if (rows) {
    ev.preventDefault();
    pasteTable(ta, rows);
    return true;
  }
  const note = focusedNote();
  if (note?.kind !== 'md') return false;
  const items = [...(ev.clipboardData?.items || [])].filter(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (!items.length) return false;
  ev.preventDefault();
  const c = note;
  (async () => {
    for (const it of items) {
      const f = it.getAsFile();
      const data = await new Promise(res => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1]);
        r.readAsDataURL(f);
      });
      const x = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const abs = await invoke('save_attachment', { dir: dirname(c.path), name: `resim-${stamp()}.${x}`, data });
      if ((c === current || c === second) && ta === c.ed) insert(ta, mdLink(abs, c.path) + '\n');
    }
    await loadTree();
    if (c === current || c === second) c.ed?.refresh();
  })().catch(e => say(String(e), 0));
  return true;
}

// ---------- tablo (xlsx / csv) ----------
function showSheets(sheets, surface = view, onEdit = null) {
  if (!sheets.length) { surface.innerHTML = '<p class="empty">Boş</p>'; return; }
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  const body = document.createElement('div');
  const show = i => {
    [...tabs.children].forEach((b, j) => b.classList.toggle('on', i === j));
    const s = sheets[i];
    const width = Math.max(0, ...s.rows.map(r => r.length));
    let h = '<table class="grid">';
    const ce = onEdit ? ' contenteditable="plaintext-only" spellcheck="false"' : '';
    const row = (r, n) => {
      let t = `<tr><td class="n">${n + 1}</td>`;
      for (let k = 0; k < width; k++) t += `<td${ce}>${esc(r[k] ?? '')}</td>`;
      return t + '</tr>';
    };
    s.rows.slice(0, s.shown ?? s.rows.length).forEach((r, n) => { h += row(r, n); });
    h += '</table>';
    if (s.more) h += `<p class="more">… ${s.more} satır daha gösterilmedi</p>`;
    if (focusedView() === surface) hits = [];
    body.innerHTML = h;
    if (focusedView() === surface) refind();
  };
  if (onEdit) {
    body.classList.add('editable');
    const cellPos = td => [td.parentElement.rowIndex, td.cellIndex - 1];
    body.addEventListener('input', ev => {
      const td = ev.target.closest?.('td');
      if (!td || td.classList.contains('n')) return;
      const [r, k] = cellPos(td);
      const rows = sheets[0].rows;
      while (rows[r].length <= k) rows[r].push('');
      rows[r][k] = td.textContent.replace(/\r?\n/g, ' ');
      onEdit();
    });
    body.addEventListener('keydown', ev => {
      const td = ev.target.closest?.('td');
      if (!td || ev.key !== 'Enter' || ev.isComposing) return;
      ev.preventDefault();
      const tr = td.parentElement;
      const [r, k] = cellPos(td);
      const rows = sheets[0].rows;
      let next = ev.shiftKey ? tr.previousElementSibling : tr.nextElementSibling;
      if (!next && !ev.shiftKey && r === rows.length - 1) {
        // son satırda Enter: yeni satır ekle
        rows.push(Array(Math.max(1, tr.cells.length - 1)).fill(''));
        tr.insertAdjacentHTML('afterend', tr.outerHTML.replace(/<td contenteditable([^>]*)>[\s\S]*?<\/td>/g, '<td contenteditable$1></td>'));
        next = tr.nextElementSibling;
        next.cells[0].textContent = r + 2;
        onEdit();
      }
      next?.cells[k + 1]?.focus();
    });
  }
  sheets.forEach((s, i) => {
    const b = document.createElement('button');
    b.textContent = s.name;
    b.onclick = () => show(i);
    tabs.append(b);
  });
  if (sheets.length > 1) surface.append(tabs);
  surface.append(body);
  show(0);
}

function csvSep(text) {
  const first = text.slice(0, text.indexOf('\n') >>> 0);
  const cnt = ch => first.split(ch).length;
  return [';', '\t', ','].reduce((a, b) => (cnt(b) > cnt(a) ? b : a), ',');
}
const csvCell = (v, sep) => (v.includes(sep) || /["\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);

function parseCsv(text, sep = csvSep(text)) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ---------- sürükle-bırak ----------
T.webview.getCurrentWebview().onDragDropEvent(async ev => {
  const p = ev.payload;
  if (p.type === 'enter' || p.type === 'over') return document.body.classList.add('drop');
  document.body.classList.remove('drop');
  if (p.type !== 'drop' || !p.paths?.length) return;
  try {
    const note = focusedNote();
    const editor = note?.kind === 'md' && note.editing ? note.ed : null;
    const dir = targetDir();
    let last = null;
    for (const src of p.paths) {
      if (editor && ext(src) !== 'csv') {
        const abs = await invoke('import_file', { src, dir: dirname(note.path) + '/ekler' });
        if (note.ed === editor) insert(editor, mdLink(abs, note.path) + '\n');
      } else {
        last = await invoke('import_file', { src, dir });
      }
    }
    await loadTree();
    if (note?.ed === editor) editor?.refresh();
    if (last && (!ext(last) || KIND[ext(last)])) await openFile(last);
    else if (last) say('Kopyalandı (bu tür dosya listede gösterilmiyor)');
  } catch (e) { say(String(e), 0); }
});


// ---------- Ctrl+F: açık dosyada arama ----------
const findEl = $('#find'), qEl = $('#q'), qnEl = $('#qn');
let hits = [];      // [{ el }] — el: işaretlenen <mark> ya da pdf kutusu
let hitIdx = -1;
let curEl = null;
const low = s => s.toLocaleLowerCase('tr');

function openFind() {
  if (!focusedNote()) return;
  const ta = edOf();
  const sel = ta ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : String(getSelection());
  if (sel && !sel.includes('\n')) qEl.value = sel;
  findEl.hidden = false;
  qEl.focus();
  qEl.select();
  runFind();
}

function closeFind() {
  ++findSeq;
  const h = hits[hitIdx];
  const ta = edOf();
  const range = h?.range;
  clearHits();
  findEl.hidden = true;
  qnEl.textContent = '';
  if (ta) { ta.focus(); if (range) ta.setSelectionRange(range[0], range[1]); }
}

function clearHits() {
  edOf()?.setHits([], -1);
  for (const { el } of hits) {
    if (!el) continue;
    if (el.classList.contains('hit')) {
      const p = el.parentNode;
      if (p) { el.replaceWith(...el.childNodes); p.normalize(); }
    } else el.remove();
  }
  focusedView().querySelector('.hl')?.remove();
  hits = []; hitIdx = -1; curEl = null;
}

// Yazarken / görünüm değişince: açık arama varsa yeniden çalıştır.
let refindTimer = 0;
function refind(keep) {
  if (findEl.hidden) return;
  clearTimeout(refindTimer);
  refindTimer = setTimeout(() => runFind(keep), keep ? 150 : 0);
}

let findSeq = 0;
async function runFind(keep = false) {
  const prev = hitIdx;
  const seq = ++findSeq;
  const q = low(qEl.value);
  const note = focusedNote(), surface = focusedView();
  if (!q || !note) { clearHits(); qnEl.textContent = ''; return; }
  const ta = edOf();
  let found;
  if (ta) found = textFind(ta.value, q);
  else if (note.kind === 'pdf') { clearHits(); found = await pdfFind(q, seq, note, surface); }
  else {
    clearHits();
    const f = surface.querySelector('iframe');
    const doc = f?.contentDocument;
    if (doc && !doc.getElementById('nf-style')) {
      const st = doc.createElement('style');
      st.id = 'nf-style';
      st.textContent = 'mark.hit{background:#ffd54a;color:inherit}mark.hit.cur{background:#ff9800}';
      doc.head?.append(st);
    }
    found = markDom(f ? doc?.body : surface, q);
  }
  if (seq !== findSeq) return;
  hits = found;
  hitIdx = hits.length ? (keep ? Math.min(Math.max(prev, 0), hits.length - 1) : 0) : -1;
  showHit(!keep);
}

function step(d) {
  if (!hits.length) return;
  hitIdx = (hitIdx + d + hits.length) % hits.length;
  showHit(true);
}

function showHit(scroll) {
  qnEl.textContent = hits.length ? `${hitIdx + 1}/${hits.length}` : (qEl.value ? 'yok' : '');
  const ta = edOf();
  if (ta) return ta.setHits(hits.map(h => h.range), hitIdx, scroll);
  curEl?.classList.remove('cur');
  const h = hits[hitIdx];
  if (!h) return;
  curEl = h.el;
  curEl.classList.add('cur');
  if (scroll) curEl.scrollIntoView({ block: 'center' });
}

// düzenleyici: eşleşme aralıkları (vurguyu CodeMirror çizer)
function textFind(text, q) {
  const l = low(text), out = [];
  for (let i = l.indexOf(q); i >= 0; i = l.indexOf(q, i + q.length)) out.push({ range: [i, i + q.length] });
  return out;
}

// HTML içerik: metin düğümlerini <mark class="hit"> ile sarar
function markDom(rootEl, q) {
  if (!rootEl) return [];
  const doc = rootEl.ownerDocument;
  const w = doc.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
    acceptNode: n => n.parentElement?.closest('script,style,textarea,.tabs')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes = [];
  while (w.nextNode()) nodes.push(w.currentNode);
  const out = [];
  for (const n of nodes) {
    const l = low(n.data);
    let i = l.indexOf(q);
    if (i < 0) continue;
    let node = n, off = 0;
    while (i >= 0) {
      const m = node.splitText(i - off);
      node = m.splitText(q.length);
      const mark = doc.createElement('mark');
      mark.className = 'hit';
      m.replaceWith(mark);
      mark.append(m);
      out.push({ el: mark });
      off = i + q.length;
      i = l.indexOf(q, off);
    }
  }
  return out;
}

// PDF: sayfa metninden konum hesaplayıp sayfanın üstüne kutu koyar
async function pdfFind(q, seq, c, surface) {
  const doc = c.pdf;
  if (!doc) return [];
  c.pdfText ??= Promise.all(Array.from({ length: doc.numPages }, (_, i) =>
    doc.getPage(i + 1).then(page => page.getTextContent().then(t => ({ page, items: t.items })))));
  const pages = await c.pdfText;
  if (c !== focusedNote() || seq !== findSeq) return [];
  const out = [];
  pages.forEach(({ page, items }, pi) => {
    const wrap = surface.children[pi];
    if (!wrap) return;
    const vp = page.getViewport({ scale: c.pdfWidth / page.getViewport({ scale: 1 }).width });
    for (const it of items) {
      if (!it.str) continue;
      const l = low(it.str);
      for (let i = l.indexOf(q); i >= 0; i = l.indexOf(q, i + q.length)) {
        const x = it.transform[4], y = it.transform[5];
        const h = it.height || Math.hypot(it.transform[2], it.transform[3]);
        const xa = x + it.width * i / it.str.length;
        const xb = x + it.width * (i + q.length) / it.str.length;
        const [x1, y1, x2, y2] = vp.convertToViewportRectangle([xa, y - h * 0.2, xb, y + h]);
        const d = document.createElement('div');
        d.className = 'phit';
        d.style.left = Math.min(x1, x2) + 'px';
        d.style.top = Math.min(y1, y2) + 'px';
        d.style.width = Math.abs(x2 - x1) + 'px';
        d.style.height = Math.abs(y2 - y1) + 'px';
        wrap.append(d);
        out.push({ el: d });
      }
    }
  });
  return out;
}

qEl.addEventListener('input', () => refind());
qEl.addEventListener('keydown', ev => {
  if (ev.key === 'Enter') { ev.preventDefault(); step(ev.shiftKey ? -1 : 1); }
});
$('#qp').onclick = () => step(-1);
$('#qd').onclick = () => step(1);
$('#qx').onclick = closeFind;

// ---------- yakınlaştırma (Ctrl+tekerlek, Ctrl+ +/-/0) ----------
let zoom = +store.get('zoom') || 1;
let zoomTimer = 0;

let zoomFrame = 0;
let saveZoomTimer;
function applyZoom() {
  if (current?.kind === 'pdf') {
    if (!current.sizes) return;
    clearTimeout(zoomTimer);
    const c = current;
    zoomTimer = setTimeout(() => {          // tekerlek dönerken her adımda yeniden çizme
      if (current !== c) return;
      const ratio = view.scrollTop / Math.max(1, view.scrollHeight);
      hits = [];
      layoutPdf();
      view.scrollTop = ratio * view.scrollHeight;
      refind(true);
    }, 120);
  } else zoomStyle(current?.kind);
  current?.ed?.refresh();
  if (second) {
    zoomStyle(second.kind, secondView);
    if (second.pdf && second.sizes) layoutPdf(second, secondView);
    second.ed?.refresh();
  }
}

// md/txt: yazı boyutu (--z) ile büyür, imleç/tıklama doğru kalır; pdf kendi çizer; diğerleri CSS zoom
function zoomStyle(kind, surface = view) {
  // Metni tam pikselde tut: 16px * 1,1 = 17,6px gibi kesirli boyutları
  // WebKit bulanık çiziyor. 17,6 → 18px.
  const textPx = Math.max(10, Math.round(16 * zoom));
  surface.style.setProperty('--z', textPx / 16);
  surface.style.zoom = kind === 'pdf' || kind === 'md' || kind === 'txt' || zoom === 1 ? '' : zoom;
}

function setZoom(z) {
  const next = Math.round(Math.min(3, Math.max(0.5, z)) * 100) / 100;
  if (next === zoom) return;
  zoom = next;
  clearTimeout(saveZoomTimer);
  saveZoomTimer = setTimeout(() => store.set('zoom', zoom), 150);
  if (!zoomFrame) zoomFrame = requestAnimationFrame(() => {
    zoomFrame = 0;
    applyZoom();
    say(`%${Math.round(zoom * 100)}`, 1200);
  });
}

workspace.addEventListener('wheel', ev => {
  if (!ev.ctrlKey || !ev.target.closest('.view')) return;
  ev.preventDefault();
  setZoom(zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1));
}, { passive: false });

// ---------- tüm dosyalarda arama (Ctrl+Shift+F) ----------
const gsEl = $('#gsearch'), gqEl = $('#gq'), ginfoEl = $('#ginfo'), gresEl = $('#gres');
let gsSeq = 0, gsTimer = 0;

function openGlobalSearch() {
  document.body.classList.remove('noside');
  document.body.classList.add('gsearch');
  gsEl.hidden = false;
  const ta = edOf();
  const sel = ta ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : String(getSelection());
  if (sel && !sel.includes('\n') && sel.length < 200) gqEl.value = sel;
  gqEl.focus();
  gqEl.select();
  runGlobalSearch();
}

function closeGlobalSearch() {
  ++gsSeq;
  gsEl.hidden = true;
  document.body.classList.remove('gsearch');
  edOf()?.focus();
}

function hlSnippet(text, q) {
  const l = low(text);
  let out = '', i = 0;
  for (let j = l.indexOf(q); j >= 0 && q; j = l.indexOf(q, i)) {
    out += esc(text.slice(i, j)) + '<mark>' + esc(text.slice(j, j + q.length)) + '</mark>';
    i = j + q.length;
  }
  return out + esc(text.slice(i));
}

async function runGlobalSearch() {
  const seq = ++gsSeq;
  const raw = gqEl.value.trim();
  if (!raw) { gresEl.replaceChildren(); ginfoEl.textContent = ''; return; }
  ginfoEl.textContent = 'Aranıyor…';
  // kaydedilmemiş değişiklikler de bulunsun
  await flush();
  const res = await invoke('search_all', { paths: flat(), q: raw });
  if (seq !== gsSeq) return;
  const q = low(raw);
  const frag = document.createDocumentFragment();
  let last = null, files = 0;
  for (const h of res) {
    if (h.path !== last) {
      last = h.path; files++;
      const f = document.createElement('div');
      f.className = 'gfile';
      f.dataset.path = h.path;
      const rel = h.path.startsWith(root + '/') ? h.path.slice(root.length + 1) : h.path;
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      f.innerHTML = esc(base(h.path)) + (dir ? ` <small>${esc(dir)}</small>` : '');
      f.title = h.path;
      frag.append(f);
    }
    const r = document.createElement('div');
    r.className = 'ghit';
    r.dataset.path = h.path;
    r.dataset.line = h.line;
    r.innerHTML = `<span class="ln">${h.line}</span><span class="tx">${hlSnippet(h.text, q)}</span>`;
    frag.append(r);
  }
  gresEl.replaceChildren(frag);
  gresEl.scrollTop = 0;
  ginfoEl.textContent = res.length
    ? `${files} dosyada ${res.length}${res.length >= 1000 ? '+' : ''} sonuç`
    : 'Sonuç yok';
}

// Sonuca tıklayınca: dosyayı aç, Ctrl+F'yi aynı kelimeyle doldur, o satırdaki eşleşmeye git.
async function openGlobalHit(path, line) {
  const raw = gqEl.value.trim();
  await openFile(path);
  if (focusedNote()?.path !== path) return;
  qEl.value = raw;
  findEl.hidden = false;
  await runFind();
  const ta = edOf();
  if (ta && line && hits.length) {
    let off = 0, n = 1;
    const v = ta.value;
    while (n < line) { const k = v.indexOf('\n', off); if (k < 0) break; off = k + 1; n++; }
    const k = hits.findIndex(h => h.range[1] > off);
    if (k >= 0) { hitIdx = k; showHit(true); }
  }
}

gqEl.addEventListener('input', () => {
  clearTimeout(gsTimer);
  gsTimer = setTimeout(runGlobalSearch, 200);
});
gqEl.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeGlobalSearch(); }
  if (ev.key === 'Enter') {
    ev.preventDefault();
    clearTimeout(gsTimer);
    const first = gresEl.querySelector('.ghit');
    if (first) openGlobalHit(first.dataset.path, +first.dataset.line);
    else runGlobalSearch();
  }
});
gresEl.addEventListener('click', ev => {
  const r = ev.target.closest('.ghit, .gfile');
  if (!r) return;
  for (const x of gresEl.querySelectorAll('.sel')) x.classList.remove('sel');
  openGlobalHit(r.dataset.path, +r.dataset.line || 0);
});

// ---------- orta tuşla yapıştırmayı kapat ----------
// Linux'ta tekerleğe basınca seçili metin yapıştırılıyor; yanlışlıkla olmasın.
let middleAt = 0;
for (const type of ['mousedown', 'mouseup', 'auxclick']) {
  addEventListener(type, ev => {
    if (ev.button !== 1) return;
    middleAt = Date.now();
    ev.preventDefault();
  }, true);
}
addEventListener('paste', ev => {
  if (Date.now() - middleAt < 500) { ev.preventDefault(); ev.stopImmediatePropagation(); }
}, true);
addEventListener('beforeinput', ev => {
  if (ev.inputType === 'insertFromPaste' && Date.now() - middleAt < 500) ev.preventDefault();
}, true);

// ---------- kısayollar ----------
document.addEventListener('keydown', ev => {
  const mod = ev.ctrlKey || ev.metaKey;
  const k = ev.key.toLowerCase();
  const typing = ev.target.tagName === 'TEXTAREA' || ev.target.tagName === 'INPUT' || ev.target.isContentEditable;
  if (mod && ev.shiftKey && k === 'f') { ev.preventDefault(); openGlobalSearch(); }
  else if (mod && k === 'f' && !ev.defaultPrevented) { ev.preventDefault(); openFind(); }
  else if (ev.key === 'Escape' && !findEl.hidden) closeFind();
  else if (mod && k === 'n') { ev.preventDefault(); newNote(); }
  else if (mod && k === 'e') { ev.preventDefault(); toggleMode(); }
  else if (mod && (k === 'p' || k === 'o')) { ev.preventDefault(); document.body.classList.remove('noside'); filterEl.focus(); filterEl.select(); }
  else if (mod && ev.key === '\\') { ev.preventDefault(); document.body.classList.toggle('noside'); }
  else if (mod && k === 's') { ev.preventDefault(); flush(); }
  else if (mod && k === 'z' && !ev.shiftKey && !typing && !ev.target.isContentEditable && !ev.target.closest?.('.cm-editor')) { ev.preventDefault(); undoTrash(); }
  else if (mod && k === 'w') { ev.preventDefault(); if (focusSecond) closeSecondTab(secondActive); else closeTab(active); }
  else if (mod && (k === '+' || k === '=')) { ev.preventDefault(); setZoom(zoom * 1.1); }
  else if (mod && k === '-') { ev.preventDefault(); setZoom(zoom / 1.1); }
  else if (mod && k === '0') { ev.preventDefault(); setZoom(1); }
  else if (mod && (ev.key === 'Tab' || ev.key === 'PageDown' || ev.key === 'PageUp')) {
    ev.preventDefault();
    const direction = ev.key === 'PageUp' || (ev.key === 'Tab' && ev.shiftKey) ? -1 : 1;
    if (focusSecond && secondTabs.length > 1) activateSecond((secondActive + direction + secondTabs.length) % secondTabs.length);
    else if (!focusSecond) cycleTab(direction);
  }
  else if (ev.key === 'Escape' && !fmtEl.hidden) hideFmt();
  else if (!typing && ev.key === 'F2') renameSelected();
  else if (!typing && ev.key === 'Delete') trashSelected();
});

window.addEventListener('blur', flush);
T.window.getCurrentWindow().onCloseRequested(async () => { await flush(); });

// ---------- başlangıç ----------
(async () => {
  const saved = JSON.parse(store.get('tabs') || '{"paths":[],"active":0}');
  if (!root) root = await invoke('default_vault');
  try { await setRoot(root); }
  catch { await setRoot(await invoke('default_vault')); }
  const all = new Set(flat());
  const was = saved.paths[saved.active];
  tabs = saved.paths.filter(p => all.has(p)).map(path => ({ path }));
  if (tabs.length) activate(Math.max(0, tabs.findIndex(t => t.path === was)));
})();
