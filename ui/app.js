// Not Al — arayüz. Framework yok, sadece düz JS.
import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
import { HIGHLIGHT, KIND, addPlan, base, csvDoc, csvText, dayKey, dirname, esc, ext, headingsOf, keyDate, low, mdLink, mdPath, mdRow, monthDays, parsePlanInput, parsePlans, parseQuery, removePlan, resolve, slug, untilPlan, wikiHref, wikify } from './lib.js';
import { createEditor, calloutOf } from './vendor/editor.js';

const T = window.__TAURI__;
const invoke = T.core.invoke;
const fileSrc = p => T.core.convertFileSrc(p);

const $ = s => document.querySelector(s);
const treeEl = $('#tree'), statusEl = $('#status'), filterEl = $('#filter'), askEl = $('#ask'), menuEl = $('#menu');
const workspace = $('#workspace');
// dört panel: 0 = sol üst (ana), 1 = sağ üst, 2 = sol alt, 3 = sağ alt
const paneEls = [$('#primary-pane'), $('#pane-1'), $('#pane-2'), $('#pane-3')];
const panes = paneEls.map((el, i) => ({
  i, el,
  tabsEl: el.querySelector(i === 0 ? '#tabs' : '[data-tabs]'),
  viewEl: el.querySelector('.view'),
  modeBtn: el.querySelector(i === 0 ? '#mode' : '[data-mode]'),
  closeBtn: el.querySelector('[data-close]'),
  tabs: [], active: -1, note: null, token: 0,
}));
const view = panes[0].viewEl, tabsEl = panes[0].tabsEl;
let focusIdx = 0;
const focusedPane = () => panes[focusIdx] || panes[0];
const focusedNote = () => focusedPane().note;
const focusedView = () => focusedPane().viewEl;
const paneNotes = () => panes.map(p => p.note).filter(Boolean);
const paneOf = note => panes.find(p => p.note === note) || null;

// ağaç ikonları: çerçevesiz, türü anlatan renkli çizgi şekil (24'lük kutu)
const ICON = {
  dir: '<path d="M2.5 7a2 2 0 0 1 2-2h4.6l2.4 2.6h8a2 2 0 0 1 2 2v7.9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z"/>',
  md: '<path d="M2.5 17V7L7 12.2 11.5 7v10M18 7v10m-3.5-3.5L18 17l3.5-3.5"/>',
  txt: '<path d="M4 6h16M4 12h16M4 18h9"/>',
  pdf: '<path d="M5 18V6a3 3 0 0 1 3-3h11v18H8a3 3 0 0 1 0-6h11"/>',
  docx: '<path d="M3 6l4 12 5-11 5 11 4-12"/>',
  csv: '<path d="M4 6h3M10.5 6h3M17 6h3M4 12h3M10.5 12h3M17 12h3M4 18h3M10.5 18h3M17 18h3"/>',
  sheet: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M3.5 10h17M10 4v16"/>',
  html: '<path d="M7.5 7l-5 5 5 5M16.5 7l5 5-5 5M13.8 5l-3.6 14"/>',
  img: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.4"/><path d="M21 16l-5-5L7 20"/>',
  video: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path class="fill" d="M10 9.2v5.6l4.8-2.8z"/>',
};
const treeIcon = kind => `<svg viewBox="0 0 24 24">${ICON[kind]}</svg>`;


// ---------- yardımcılar ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const say = (msg, ms = 2500) => {
  statusEl.textContent = msg;
  if (ms) setTimeout(() => statusEl.textContent === msg && (statusEl.textContent = ''), ms);
};

// ---------- durum ----------
let root = store.get('root');
let tree = [];
let selected = null;  // ağaçta seçili yol (dosya ya da klasör)
let entryClip = null; // Ctrl+C ile kopyalanan dosya/klasör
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
  treeReload = setTimeout(() => { loadTree().catch(() => {}); refreshCalendar(); }, 250);
});
addEventListener('focus', () => {
  if (root) loadTree().catch(() => {});
  refreshCalendar();
  (async () => {
    for (const note of paneNotes()) await syncFromDisk(note);
  })().catch(() => {});
});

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
  d.dataset.color = folderColors.get(e.path) || '';
  const x = ext(e.name);
  const icon = document.createElement('span');
  icon.className = 'tree-icon';
  const kind = e.dir ? 'dir' : KIND[x] || 'txt';
  icon.dataset.kind = kind;
  icon.innerHTML = treeIcon(kind);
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
  $('#folder-colors').hidden = !path;
  for (const swatch of menuEl.querySelectorAll('[data-color]')) {
    swatch.setAttribute('aria-pressed', String(swatch.dataset.color === (folderColors.get(path) || '')));
  }
  for (const button of menuEl.querySelectorAll('[data-act="rename"], [data-act="trash"], [data-act="copyentry"]')) {
    button.hidden = !path;
  }
  menuEl.querySelector('[data-act="pasteentry"]').hidden = !entryClip;
  menuEl.hidden = false;
  menuEl.style.left = Math.max(0, Math.min(ev.clientX, innerWidth - menuEl.offsetWidth - 4)) + 'px';
  menuEl.style.top = Math.max(0, Math.min(ev.clientY, innerHeight - menuEl.offsetHeight - 4)) + 'px';
});
document.addEventListener('pointerdown', ev => {
  if (!menuEl.contains(ev.target)) menuEl.hidden = true;
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !menuEl.hidden) { menuEl.hidden = true; ev.preventDefault(); }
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
    if (act === 'copyentry') await copyEntry(path);
    if (act === 'pasteentry') await pasteEntry();
    if (act === 'rename') await renameSelected(path);
    if (act === 'trash') await trashSelected(path);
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
      if (ev.key === 'Enter') { ev.preventDefault(); done(askEl.value.trim() || null); }
      if (ev.key === 'Escape') { ev.preventDefault(); done(null); }
    };
    askEl.onblur = () => done(null);
  });
}

function targetDir() {
  if (selected && flat().indexOf(selected) < 0 && !paneNotes().some(n => n.path === selected)) return selected; // klasör seçili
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

async function renameSelected(old = selected) {
  if (!old) return;
  const name = await askName('Yeni ad', base(old));
  if (!name || name === base(old)) return;
  await flush();
  try {
    await updateEntryPath(old, await invoke('rename', { path: old, name }));
  } catch (e) { say(String(e)); }
}

// Ctrl+C / Ctrl+V: ağaçta seçili dosya ya da klasörü çoğaltır.
// Yapıştırma hedefi: seçili klasör (ya da seçili dosyanın klasörü).
function treeTargetDir() {
  if (selected) {
    if (flat().includes(selected)) return dirname(selected);
    if (allDirs().has(selected)) return selected;
  }
  if (focusedNote()) return dirname(focusedNote().path);
  return root;
}

async function copyEntry(path = selected) {
  if (!path) return say('Kopyalamak için listeden bir dosya seç');
  entryClip = { path };
  try { await navigator.clipboard.writeText(path); } catch {}
  say(`${base(path)} kopyalandı — Ctrl+V ile yapıştır`, 4000);
}

async function pasteEntry() {
  if (!entryClip) return say('Panoda kopyalanan dosya yok — önce Ctrl+C');
  let dir = treeTargetDir();
  // Klasörün kendisi seçiliyse yanına kopyala (kendi içine değil).
  if (dir === entryClip.path) dir = dirname(entryClip.path);
  try {
    const destination = await invoke('copy_entry', { root, path: entryClip.path, dir });
    openDirs.add(dir);
    store.set('openDirs', JSON.stringify([...openDirs]));
    await loadTree();
    selected = destination;
    updateTreeSelection();
    say(`Çoğaltıldı: ${base(destination)}`, 4000);
  } catch (error) { say(String(error), 0); }
}

async function moveEntry(path, dir) {
  if (movingEntry) return;
  movingEntry = true;
  workspace.inert = true;
  try {
    for (const note of paneNotes()) if (note?.saveFailed) scheduleSave(note);
    await flush();
    if (paneNotes().some(note => note?.saveFailed)) return;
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
  const affected = panes.filter(p => p.note && moved(p.note.path) !== p.note.path);
  for (const p of affected) snapshotPane(p);
  for (const p of panes) for (const tab of p.tabs) {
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
  for (const fillKey of [...sheetFills.keys()]) {
    const hash = fillKey.indexOf('#');
    const path = hash < 0 ? fillKey : fillKey.slice(0, hash);
    const suffix = hash < 0 ? '' : fillKey.slice(hash);
    const next = moved(path) + suffix;
    if (next === fillKey) continue;
    const fills = sheetFills.get(fillKey);
    sheetFills.delete(fillKey);
    sheetFills.set(next, fills);
  }
  saveSheetFills();
  for (const path of [...openDirs]) {
    const next = moved(path);
    if (next === path) continue;
    openDirs.delete(path);
    openDirs.add(next);
  }
  for (const [path, text] of [...failedSaves]) {
    const next = moved(path);
    if (next === path) continue;
    failedSaves.delete(path);
    failedSaves.set(next, text);
  }
  saveFolderColors();
  store.set('openDirs', JSON.stringify([...openDirs]));
  selected = destination;
  savePaneTabs();
  for (const p of panes) renderPaneTabs(p);
  for (const p of affected) await showPaneTab(p, p.tabs[p.active]);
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
      else if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        done(document.activeElement !== bg.querySelector('.cancel'));
      } else if (e.key !== 'Tab' && e.key !== ' ') e.stopPropagation();
    };
    bg.addEventListener('mousedown', e => { if (e.target === bg) done(false); });
    bg.querySelector('.cancel').onclick = () => done(false);
    bg.querySelector('.ok').onclick = () => done(true);
    document.addEventListener('keydown', key, true);
    document.body.append(bg);
    bg.querySelector('.ok').focus();
  });
}

async function trashSelected(sel = selected) {
  if (!sel || document.querySelector('.modal-bg')) return;
  const ok = await confirmBox(`<b>${esc(base(sel))}</b> çöp kutusuna taşınsın mı?`, 'Sil');
  if (!ok) return;
  const gone = t => t.path === sel || t.path.startsWith(sel + '/');
  await flush();
  let bin;
  try { bin = await invoke('trash', { root, path: sel }); }
  catch (e) { say('Silinemedi: ' + e, 0); return; }
  trashLog.push({ from: sel, bin, root, at: Date.now() });
  if (trashLog.length > 30) trashLog.shift();
  store.set('trashLog', JSON.stringify(trashLog));
  for (const path of folderColors.keys()) if (gone({ path })) folderColors.delete(path);
  saveFolderColors();
  for (const fillKey of [...sheetFills.keys()]) {
    const hash = fillKey.indexOf('#');
    const path = hash < 0 ? fillKey : fillKey.slice(0, hash);
    if (gone({ path })) sheetFills.delete(fillKey);
  }
  saveSheetFills();
  for (const path of [...failedSaves.keys()]) if (gone({ path })) failedSaves.delete(path);
  for (const p of panes) {
    const was = p.tabs[p.active];
    p.tabs = p.tabs.filter(t => !gone(t));
    p.active = was && !gone(was) ? p.tabs.indexOf(was) : (p.tabs.length ? 0 : -1);
    renderPaneTabs(p);
    if (p.note && gone(p.note)) await showPaneTab(p, p.tabs[p.active] || null);
  }
  savePaneTabs();
  if (selected && gone({ path: selected })) selected = null;
  await loadTree().catch(() => {});
  say('Silindi — geri almak için Ctrl+Z', 6000);
}

// Son silineni geri getirir (Ctrl+Z, düzenleyici dışındayken; ya da sağ tık menüsü).
// Yalnız açık kasada silinenler; Ctrl+Z ayrıca yalnız bu oturumda silinenleri getirir.
const trashLog = JSON.parse(store.get('trashLog') || '[]');
const sessionStart = Date.now();
const lastTrashOf = (sessionOnly = false) =>
  trashLog.findLast(t => t.root === root && (!sessionOnly || t.at >= sessionStart)) || null;
let undoing = false;
async function undoTrash(sessionOnly = false) {
  const last = lastTrashOf(sessionOnly);
  if (!last) return say('Geri alınacak silme yok');
  if (undoing) return;
  undoing = true;
  try {
    const path = await invoke('restore', { from: last.bin, to: last.from });
    trashLog.splice(trashLog.indexOf(last), 1);
    store.set('trashLog', JSON.stringify(trashLog));
    if (last.root === root) await loadTree();
    selected = path;
    updateTreeSelection();
    say(`Geri getirildi: ${base(path)}`, 4000);
  } catch (error) { say('Geri getirilemedi: ' + error, 0); }
  finally { undoing = false; }
}

$('#vault').onclick = async () => {
  const dir = T.dialog?.open
    ? await T.dialog.open({ directory: true })
    : await invoke('plugin:dialog|open', { options: { directory: true } });
  if (dir) setRoot(dir).catch(e => say(String(e), 0));
};

async function setRoot(dir) {
  await flush();
  for (const p of panes) {
    disposePane(p);
    p.tabs = [];
    p.active = -1;
    renderPaneTabs(p);
  }
  root = dir;
  store.set('root', dir);
  $('#vault').textContent = base(dir);
  $('#vault').title = dir;
  selected = null;
  focusIdx = 0;
  setLayout('single');
  savePaneTabs();
  for (const p of panes) await showPaneTab(p, null);
  treeSig = '';
  try {
    await vaultChanges;
    if (root === dir) await invoke('watch_vault', { root: dir });
  } catch (err) { console.warn('izleme:', err); }
  await loadTree();
  setupReminders(dir);
  refreshCalendar();
}

// ---------- kaydetme ----------
let pendingWrite = Promise.resolve();
const pendingNotes = new Map();
const queuedSaves = new Map();
const failedSaves = new Map();   // yol → kaydedilemeyen metin (yeniden açınca o gösterilir)

function scheduleSave(note = focusedNote()) {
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
      failedSaves.delete(path);
      if (note === focusedNote() && note.text === text) say('kaydedildi', 1200);
    } catch (e) {
      note.saveFailed = true;
      failedSaves.set(path, text);
      say('Kaydedilemedi: ' + e, 0);
    } finally {
      if (queuedSaves.get(path) === save) queuedSaves.delete(path);
      if (path === calPath()) refreshCalendar();
    }
  });
  return pendingWrite;
}

function savePaneTabs() {
  store.set('paneTabs', JSON.stringify(panes.map(p => ({
    paths: p.tabs.map(t => t.path),
    active: p.active,
  }))));
}

function renderPaneTabs(p) {
  p.tabsEl.replaceChildren(...p.tabs.map((t, i) => {
    const d = document.createElement('div');
    d.className = 'tab' + (i === p.active ? ' on' : '');
    d.title = t.path;
    d.dataset.index = i;
    const n = document.createElement('span');
    n.textContent = base(t.path).replace(/\.(md|markdown)$/i, '');
    const x = document.createElement('b');
    x.className = 'x';
    x.textContent = '✕';
    d.append(n, x);
    return d;
  }));
  p.tabsEl.children[p.active]?.scrollIntoView({ inline: 'nearest' });
}

// ---------- yerleşim: tek / yan yana / alt alta / 2×2 ----------
let layout = 'single';
const GUTTER = 7;
const ratios = {
  side: +store.get('splitSide') || 0.5,
  stack: +store.get('splitStack') || 0.5,
  quadX: +store.get('quadX') || 0.5,
  quadY: +store.get('quadY') || 0.5,
};
const clampRatio = v => Math.min(0.85, Math.max(0.15, v));
const visiblePanes = () => layout === 'quad' ? panes
  : layout === 'single' ? panes.slice(0, 1) : panes.slice(0, 2);
const paneShown = p => visiblePanes().includes(p);
const gripV = $('#split-v'), gripH = $('#split-h');

function applyLayout() {
  const w = workspace.clientWidth || 1, h = workspace.clientHeight || 1;
  const px = (ratio, total) => Math.round(Math.min(total - 160, Math.max(160, ratio * total)));
  const sx = px(ratios.side, w), sy = px(ratios.stack, h);
  const qx = px(ratios.quadX, w), qy = px(ratios.quadY, h);
  workspace.dataset.layout = layout;
  workspace.style.gridTemplateColumns = '';
  workspace.style.gridTemplateRows = '';
  let gx = null, gy = null;
  if (layout === 'side') { workspace.style.gridTemplateColumns = `${sx}px ${GUTTER}px minmax(0, 1fr)`; gx = sx; }
  else if (layout === 'stack') { workspace.style.gridTemplateRows = `${sy}px ${GUTTER}px minmax(0, 1fr)`; gy = sy; }
  else if (layout === 'quad') {
    workspace.style.gridTemplateColumns = `${qx}px ${GUTTER}px minmax(0, 1fr)`;
    workspace.style.gridTemplateRows = `${qy}px ${GUTTER}px minmax(0, 1fr)`;
    gx = qx; gy = qy;
  }
  for (const p of panes) {
    p.el.hidden = !paneShown(p);
    p.el.classList.toggle('focused', p.i === focusIdx);
    if (p.closeBtn) p.closeBtn.hidden = layout === 'quad';
  }
  gripV.hidden = gx == null;
  if (gx != null) gripV.style.left = gx + 'px';
  gripH.hidden = gy == null;
  if (gy != null) gripH.style.top = gy + 'px';
}

function persistSplit() {
  store.set('splitSide', ratios.side);
  store.set('splitStack', ratios.stack);
  store.set('quadX', ratios.quadX);
  store.set('quadY', ratios.quadY);
}

function dragGrip(axis, ev) {
  if (ev.button !== 0) return;
  ev.preventDefault();
  const rect = workspace.getBoundingClientRect();
  ev.currentTarget.setPointerCapture?.(ev.pointerId);
  document.body.classList.add('split-drag', axis === 'x' ? 'x' : 'y');
  const move = e => {
    if (axis === 'x') {
      const r = clampRatio((e.clientX - rect.left) / rect.width);
      if (layout === 'side') ratios.side = r; else ratios.quadX = r;
    } else {
      const r = clampRatio((e.clientY - rect.top) / rect.height);
      if (layout === 'stack') ratios.stack = r; else ratios.quadY = r;
    }
    applyLayout();
  };
  const up = () => {
    document.body.classList.remove('split-drag', 'x', 'y');
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    persistSplit();
    for (const p of visiblePanes()) p.note?.ed?.refresh();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
}

function setLayout(next) {
  if (!['single', 'side', 'stack', 'quad'].includes(next)) next = 'single';
  layout = next;
  store.set('layout', next);
  for (const p of panes) {
    if (paneShown(p)) {
      if (!p.note && p.tabs.length) showPaneTab(p, p.tabs[p.active]).catch(() => {});
      else if (!p.note) showPaneEmpty(p);
    } else if (p.note) {
      snapshotPane(p);
      disposePane(p);
      p.viewEl.replaceChildren();
    }
  }
  if (!paneShown(panes[focusIdx])) focusPane(0, true);
  applyLayout();
  updateTreeSelection();
  refind();
}

// ---------- sekmeler ----------
for (const p of panes) {
  p.tabsEl.addEventListener('wheel', ev => { p.tabsEl.scrollLeft += ev.deltaY + ev.deltaX; }, { passive: true });
  p.tabsEl.addEventListener('mousedown', ev => {
    const t = ev.target.closest('.tab');
    if (!t) return;
    const i = +t.dataset.index;
    if (ev.button === 1 || ev.target.classList.contains('x')) { ev.preventDefault(); closePaneTab(p, i); }
    else if (ev.button === 0 && i !== p.active) activatePaneTab(p, i);
  });
  p.el.addEventListener('pointerdown', () => focusPane(p.i), true);
  p.modeBtn.addEventListener('click', () => toggleMode(p.note, p.viewEl));
  p.closeBtn?.addEventListener('click', () => setLayout('single'));
  p.tabsEl.addEventListener('contextmenu', ev => {
    if (ev.defaultPrevented) return;
    ev.preventDefault();
    showFmt(ev.clientX, ev.clientY, true);
  });
  p.viewEl.addEventListener('contextmenu', ev => {
    if (ev.defaultPrevented) return;
    // okunur içerik (önizleme, docx, pdf, resim, video): tarayıcının kendi menüsü açılsın
    if (ev.target.closest?.('.doc, .pdf, .img, iframe, .vp') || String(getSelection())) return;
    ev.preventDefault();
    showFmt(ev.clientX, ev.clientY, true);
  });
}
gripV.addEventListener('pointerdown', ev => dragGrip('x', ev));
gripH.addEventListener('pointerdown', ev => dragGrip('y', ev));
gripV.addEventListener('dblclick', () => { if (layout === 'side') ratios.side = 0.5; else ratios.quadX = 0.5; applyLayout(); persistSplit(); });
gripH.addEventListener('dblclick', () => { if (layout === 'stack') ratios.stack = 0.5; else ratios.quadY = 0.5; applyLayout(); persistSplit(); });
new ResizeObserver(() => applyLayout()).observe(workspace);

// açık sekmenin kaydırma / imleç konumunu sakla
function snapshotPane(p) {
  const t = p.tabs[p.active];
  if (!t || !p.note || p.note.path !== t.path || !p.note.ready) return;
  const ta = p.note.ed;
  t.scroll = ta ? ta.scrollTop : p.viewEl.scrollTop;
  if (ta) t.editorState = ta.state;
  if (p.note.video) t.time = p.note.video.currentTime;
  t.preview = p.note.kind === 'md' && !p.note.editing;
}

function disposePane(p) {
  const note = p.note;
  if (!note) return;
  closeSheetMenu();
  flushNote(note);
  clearTimeout(note.previewTimer);
  note.stopPdf?.();
  note.stopVideo?.();
  note.pdf?.destroy();
  note.ed?.destroy();
  p.note = null;
}

function showPaneEmpty(p) {
  p.viewEl.className = 'view';
  p.viewEl.style.zoom = '';
  p.modeBtn.hidden = true;
  if (p.i === 0) fmtEl.hidden = true;
  p.viewEl.innerHTML = p.i === 0
    ? '<p class="empty">Soldan bir dosya seç ya da pencereye bir dosya sürükle.</p>'
    : '<p class="empty">Bu panelde dosya yok.<br>Soldan bir dosya seç.</p>';
}

function focusPane(i, force = false) {
  if (!panes[i] || !paneShown(panes[i])) i = 0;
  if (i === focusIdx && !force) return;
  clearTimeout(refindTimer);
  ++findSeq;
  clearHits();
  focusIdx = i;
  for (const p of panes) p.el.classList.toggle('focused', p.i === i);
  selected = focusedNote()?.path ?? null;
  updateTreeSelection();
  refind();
  refreshOutline();
}

async function activatePaneTab(p, i) {
  if (i === p.active && p.note) { p.note.ed?.focus(); return; }
  snapshotPane(p);
  p.active = i;
  savePaneTabs();
  renderPaneTabs(p);
  await showPaneTab(p, p.tabs[i]);
}

// Dosya zaten açıksa o sekmeye geçer, değilse yeni sekmede açar.
async function openInPane(p, path) {
  let i = p.tabs.findIndex(t => t.path === path);
  if (i >= 0 && i === p.active) { updateTreeSelection(); p.note?.ed?.focus(); return; }
  if (i < 0) { i = p.active + 1; p.tabs.splice(i, 0, { path }); }
  await activatePaneTab(p, i);
}

const openFile = path => openInPane(focusedPane(), path);

function closePaneTab(p, i) {
  if (i < 0 || i >= p.tabs.length) return;
  const wasActive = i === p.active;
  if (wasActive) flush();
  p.tabs.splice(i, 1);
  if (i < p.active) p.active--;
  else if (wasActive) {
    disposePane(p);
    p.active = p.tabs.length ? Math.min(i, p.tabs.length - 1) : -1;
    savePaneTabs();
    renderPaneTabs(p);
    showPaneTab(p, p.tabs[p.active] || null);
    return;
  }
  savePaneTabs();
  renderPaneTabs(p);
}

function cycleTab(d) {
  const p = focusedPane();
  if (p.tabs.length > 1) activatePaneTab(p, (p.active + d + p.tabs.length) % p.tabs.length);
}

// ---------- dosya gösterme ----------
async function showPaneTab(p, tab) {
  const token = ++p.token;
  const isStale = () => p.token !== token;
  const focused = p.i === focusIdx;
  if (focused) { ++findSeq; clearHits(); }
  snapshotPane(p);
  disposePane(p);
  p.viewEl.replaceChildren();
  p.viewEl.className = 'view';
  p.viewEl.style.zoom = '';
  p.modeBtn.hidden = true;
  if (p.i === 0) { fmtEl.hidden = true; statusEl.textContent = ''; }
  if (!tab) {
    showPaneEmpty(p);
    if (focused) { qnEl.textContent = ''; updateTreeSelection(); refreshOutline(); }
    return;
  }
  const { path } = tab;
  const kind = KIND[ext(path)] || 'txt';
  const note = p.note = { tab, path, kind, editing: false, pane: p };
  p.viewEl.classList.add(kind);
  zoomStyle(kind, p.viewEl, path);
  try {
    if (kind === 'md' || kind === 'txt') {
      const text = await readNoteText(path, paneNotes().find(n => n !== note && n.path === path) || null);
      if (isStale()) return;
      note.text = text;
      p.modeBtn.hidden = kind !== 'md';
      p.modeBtn.textContent = 'Önizle';
      if (tab.preview && kind === 'md') await showPreview(note, p.viewEl);
      else showEditor(stateFor(tab, text), note, p.viewEl);
    } else await RENDER[kind](path, token, note, p.viewEl, isStale);
    if (isStale()) return;
    note.ready = true;
    // sekmeye geri dönünce eski konum
    if (tab.scroll) (note.ed || p.viewEl).scrollTop = tab.scroll;
    if (failedSaves.has(path)) say('Bu dosyadaki son değişiklikler kaydedilemedi; düzenleyince yeniden denenir.', 0);
  } catch (e) {
    if (!isStale()) p.viewEl.innerHTML = `<p class="empty">Açılamadı: ${esc(e)}</p>`;
  }
  if (!isStale() && p.i === focusIdx) {
    selected = path;
    updateTreeSelection();
    refind();
    refreshOutline();
  }
}

// Notun güncel metni: öbür panelde açıksa oradaki, kaydedilmeyi bekleyen ya da
// kaydedilemeyen değişiklik varsa o, yoksa diskteki (dışarıdan değişmiş olabilir).
const liveText = (path, other) => other?.path === path && other.text != null && other.kind === KIND[ext(path)] ? other.text : null;
async function readNoteText(path, other) {
  const text = liveText(path, other) ?? queuedSaves.get(path)?.text ?? failedSaves.get(path) ?? await invoke('read_text', { path });
  return liveText(path, other) ?? text;
}
// Saklanan düzenleyici durumu yalnız metin aynıysa kullanılır (imleç, geri alma geçmişi).
const stateFor = (tab, text) => {
  const st = tab.editorState;
  return st && (st.doc === text || st.doc.toString() === String(text)) ? st : undefined;
};

// Pencereye dönünce: açık dosya dışarıda değiştiyse (senkron, git, başka editör)
// ve bizde kaydedilmemiş değişiklik yoksa diskten yeniden yükle.
async function syncFromDisk(note) {
  if (!note?.ready || !['md', 'txt', 'csv'].includes(note.kind)) return;
  const before = note.text;
  const busy = () => note.text !== before || queuedSaves.has(note.path) || failedSaves.has(note.path)
    || paneNotes().some(n => n.path === note.path && pendingNotes.has(n));
  if (busy()) return;
  let disk;
  try { disk = await invoke('read_text', { path: note.path }); } catch { return; }
  if (!paneNotes().includes(note) || busy() || note.text == null) return;
  const mine = String(note.text);
  if (disk === mine || (note.kind !== 'csv' && disk.replace(/\r\n?/g, '\n') === mine)) return;
  // aynı dosya birden çok panelde açıksa hepsi diskteki metinle yenilenir
  const twins = paneNotes().filter(n => n.path === note.path);
  for (const n of twins) { n.text = disk; n.csv = null; }
  for (const n of twins) {
    const p = paneOf(n);
    if (!p || p.note !== n) continue;
    snapshotPane(p);
    await showPaneTab(p, p.tabs[p.active]);
  }
  say('Dosya dışarıda değişmiş; yeniden yüklendi', 3000);
}

// ---------- video oynatıcı ----------
// GStreamer "asset://" açamadığı için video, arka ucun 127.0.0.1'deki
// anahtarlı akış sunucusundan gelir (media_base).
let mediaBaseP = null;
const mediaUrl = async path => {
  mediaBaseP ||= invoke('media_base').catch(e => { mediaBaseP = null; throw e; });
  return await mediaBaseP + path.split('/').map(encodeURIComponent).join('/');
};
const VP_ICON = {
  play: '<path d="M8 5.5v13l11-6.5z"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>',
  back: '<path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/><text x="12" y="16.6" font-size="7.5" text-anchor="middle" font-family="sans-serif" font-weight="700">10</text>',
  fwd: '<path d="M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z"/><text x="12" y="16.6" font-size="7.5" text-anchor="middle" font-family="sans-serif" font-weight="700">10</text>',
  vol: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15 8.5a5 5 0 0 1 0 7M17.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  loop: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z"/>',
  full: '<path d="M4 9V4h5v2H6v3zm11-5h5v5h-2V6h-3zM6 15v3h3v2H4v-5zm12 0h2v5h-5v-2h3z"/>',
  unfull: '<path d="M7 4h2v5H4V7h3zm8 0h2v3h3v2h-5zM4 15h5v5H7v-3H4zm11 0h5v2h-3v3h-2z"/>',
};
const vpIcon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${VP_ICON[name]}</svg>`;
const vpTime = t => {
  if (!isFinite(t)) return '0:00';
  t = Math.max(0, Math.floor(t));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const VP_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
let vpFull = null;   // tam ekrandaki oynatıcının çıkış işlevi

async function videoPlayer(path, note, surface, isStale) {
  const url = await mediaUrl(path);
  if (isStale()) return;
  const el = document.createElement('div');
  el.className = 'vp paused';
  el.tabIndex = 0;
  el.innerHTML = `
    <video preload="metadata" playsinline></video>
    <div class="vp-msg" hidden></div>
    <button class="vp-big" title="Oynat (Boşluk)">${vpIcon('play')}</button>
    <div class="vp-osd" hidden></div>
    <div class="vp-bar">
      <div class="vp-seek"><div class="vp-track"><div class="vp-buf"></div><div class="vp-done"></div></div><div class="vp-knob"></div><div class="vp-tip" hidden></div></div>
      <div class="vp-row">
        <button data-a="play" title="Oynat / duraklat (Boşluk, K)">${vpIcon('play')}</button>
        <button data-a="back" class="vp-skip" title="10 sn geri (J)">${vpIcon('back')}</button>
        <button data-a="fwd" class="vp-skip" title="10 sn ileri (L)">${vpIcon('fwd')}</button>
        <span class="vp-vol"><button data-a="mute" title="Sessiz (M)">${vpIcon('vol')}</button><input type="range" min="0" max="1" step="0.01" title="Ses (↑ ↓)"></span>
        <span class="vp-time"><span class="vp-cur">0:00</span><span class="vp-dur"> / 0:00</span></span>
        <span class="vp-gap"></span>
        <button data-a="speed" class="vp-speed" title="Hız (&lt; &gt;)">1×</button>
        <button data-a="loop" class="vp-loop" title="Döngü">${vpIcon('loop')}</button>
        <button data-a="full" title="Tam ekran (F)">${vpIcon('full')}</button>
      </div>
    </div>`;
  const q = s => el.querySelector(s);
  const v = q('video'), bar = q('.vp-bar'), seek = q('.vp-seek'), tip = q('.vp-tip');
  const playBtn = q('[data-a=play]'), muteBtn = q('[data-a=mute]'), volIn = q('.vp-vol input');
  const speedBtn = q('[data-a=speed]'), loopBtn = q('[data-a=loop]'), fullBtn = q('[data-a=full]');
  const msg = q('.vp-msg'), osd = q('.vp-osd');

  v.volume = Math.min(1, Math.max(0, +(store.get('videoVol') ?? 1)));
  v.muted = store.get('videoMuted') === '1';
  const resumeAt = note.tab.time || 0;

  const togglePlay = () => {
    if (v.paused || v.ended) v.play().catch(() => {});
    else v.pause();
  };
  const seekTo = t => {
    if (!isFinite(v.duration)) return;
    v.currentTime = Math.min(Math.max(0, t), v.duration);
    drawTime();
  };
  let osdTimer = 0;
  const flash = text => {
    osd.textContent = text;
    osd.hidden = false;
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => { osd.hidden = true; }, 700);
  };
  const setVol = x => {
    v.volume = Math.min(1, Math.max(0, Math.round(x * 100) / 100));
    if (v.volume > 0) v.muted = false;
    flash(`Ses %${Math.round(v.volume * 100)}`);
  };
  const setSpeed = x => {
    v.playbackRate = x;
    flash(`${x}×`);
  };

  let scrubbing = false;
  const drawTime = () => {
    const d = v.duration, t = scrubbing ? scrubT : v.currentTime;
    const f = isFinite(d) && d > 0 ? t / d : 0;
    el.style.setProperty('--vp-done', f);
    q('.vp-cur').textContent = vpTime(t);
    q('.vp-dur').textContent = ` / ${vpTime(d)}`;
    let buf = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 0.5) buf = Math.max(buf, v.buffered.end(i));
    }
    el.style.setProperty('--vp-buf', isFinite(d) && d > 0 ? buf / d : 0);
  };
  const drawState = () => {
    const paused = v.paused || v.ended;
    el.classList.toggle('paused', paused);
    playBtn.innerHTML = vpIcon(paused ? 'play' : 'pause');
    playBtn.title = paused ? 'Oynat (Boşluk, K)' : 'Duraklat (Boşluk, K)';
    if (paused) wake();
  };
  const drawVol = () => {
    const silent = v.muted || v.volume === 0;
    muteBtn.innerHTML = vpIcon(silent ? 'mute' : 'vol');
    volIn.value = v.muted ? 0 : v.volume;
    volIn.style.setProperty('--v', volIn.value);
    store.set('videoVol', v.volume);
    store.set('videoMuted', v.muted ? '1' : '0');
  };

  // fare durunca çubuk ve imleç gizlenir (oynarken)
  let idleTimer = 0;
  const wake = () => {
    el.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!v.paused && !scrubbing && !bar.matches(':hover') && !speedMenu) el.classList.add('idle');
    }, 2200);
  };

  v.addEventListener('loadedmetadata', () => {
    if (resumeAt > 0 && resumeAt < v.duration - 1) v.currentTime = resumeAt;
    drawTime();
  });
  for (const ev of ['timeupdate', 'durationchange', 'progress', 'seeked']) v.addEventListener(ev, drawTime);
  for (const ev of ['play', 'pause', 'ended']) v.addEventListener(ev, drawState);
  v.addEventListener('volumechange', drawVol);
  v.addEventListener('ratechange', () => { speedBtn.textContent = `${v.playbackRate}×`; });
  v.addEventListener('waiting', () => el.classList.add('loading'));
  for (const ev of ['playing', 'canplay', 'seeked']) v.addEventListener(ev, () => el.classList.remove('loading'));
  v.addEventListener('error', () => {
    const code = v.error?.code;
    msg.textContent = code === 4
      ? 'Bu video oynatılamıyor: biçim ya da kodek desteklenmiyor. (gstreamer1.0-libav ve gstreamer1.0-plugins-bad paketleri gerekebilir.)'
      : 'Video okunamadı.';
    msg.hidden = false;
    el.classList.add('failed');
  });

  // ilerleme çubuğu: tıkla / sürükle, üstünde zaman ipucu
  let scrubT = 0;
  const posT = ev => {
    const r = seek.getBoundingClientRect();
    return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * (v.duration || 0);
  };
  seek.addEventListener('pointermove', ev => {
    if (!isFinite(v.duration)) return;
    const r = seek.getBoundingClientRect();
    tip.hidden = false;
    tip.textContent = vpTime(posT(ev));
    tip.style.left = `${Math.min(Math.max(ev.clientX - r.left, 22), r.width - 22)}px`;
  });
  seek.addEventListener('pointerleave', () => { if (!scrubbing) tip.hidden = true; });
  let wasPlaying = false;
  seek.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || !isFinite(v.duration)) return;
    ev.preventDefault();
    seek.setPointerCapture(ev.pointerId);
    scrubbing = true;
    wasPlaying = !v.paused;
    v.pause();
    el.classList.add('scrubbing');
    scrubT = posT(ev);
    drawTime();
  });
  seek.addEventListener('pointermove', ev => {
    if (!scrubbing) return;
    scrubT = posT(ev);
    drawTime();
    if (v.fastSeek) v.fastSeek(scrubT); else v.currentTime = scrubT;
  });
  const endScrub = () => {
    if (!scrubbing) return;
    scrubbing = false;
    el.classList.remove('scrubbing');
    tip.hidden = !seek.matches(':hover');
    seekTo(scrubT);
    if (wasPlaying) v.play().catch(() => {});
  };
  seek.addEventListener('pointerup', endScrub);
  seek.addEventListener('pointercancel', endScrub);

  volIn.addEventListener('input', () => { v.volume = +volIn.value; v.muted = +volIn.value === 0; });

  // hız menüsü
  let speedMenu = null;
  const closeSpeed = () => { speedMenu?.remove(); speedMenu = null; };
  const openSpeed = () => {
    if (speedMenu) return closeSpeed();
    speedMenu = document.createElement('div');
    speedMenu.className = 'vp-menu';
    for (const x of VP_SPEEDS) {
      const b = document.createElement('button');
      b.textContent = x === 1 ? 'Normal' : `${x}×`;
      b.classList.toggle('on', x === v.playbackRate);
      b.addEventListener('click', () => { setSpeed(x); closeSpeed(); });
      speedMenu.append(b);
    }
    speedBtn.after(speedMenu);
    speedMenu.style.left = `${speedBtn.offsetLeft + speedBtn.offsetWidth / 2}px`;
  };

  // tam ekran: oynatıcı pencereyi kaplar, pencere de tam ekrana geçer
  const win = T.window.getCurrentWindow();
  const exitFull = () => setFull(false);
  const setFull = on => {
    if (on === el.classList.contains('full')) return;
    if (on) { if (vpFull && vpFull !== exitFull) vpFull(); vpFull = exitFull; }
    else if (vpFull === exitFull) vpFull = null;
    el.classList.toggle('full', on);
    fullBtn.innerHTML = vpIcon(on ? 'unfull' : 'full');
    fullBtn.title = on ? 'Tam ekrandan çık (F, Esc)' : 'Tam ekran (F)';
    win.setFullscreen(on).catch(() => {});
    el.focus({ preventScroll: true });
  };

  const act = {
    play: togglePlay,
    back: () => seekTo(v.currentTime - 10),
    fwd: () => seekTo(v.currentTime + 10),
    mute: () => { v.muted = !v.muted; },
    speed: openSpeed,
    loop: () => { v.loop = !v.loop; loopBtn.classList.toggle('on', v.loop); flash(v.loop ? 'Döngü açık' : 'Döngü kapalı'); },
    full: () => setFull(!el.classList.contains('full')),
  };
  bar.addEventListener('mousedown', ev => { if (ev.target.closest('button')) ev.preventDefault(); });
  bar.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-a]');
    if (b) { ev.stopPropagation(); act[b.dataset.a](); }
  });
  q('.vp-big').addEventListener('click', togglePlay);
  // videoya tek tık oynat/duraklat, çift tık tam ekran
  let clickTimer = 0;
  v.addEventListener('click', () => {
    closeSpeed();
    clearTimeout(clickTimer);
    clickTimer = setTimeout(togglePlay, 220);
  });
  v.addEventListener('dblclick', () => { clearTimeout(clickTimer); act.full(); });
  el.addEventListener('pointermove', wake);
  el.addEventListener('pointerdown', ev => {
    if (!ev.target.closest('.vp-menu, [data-a=speed]')) closeSpeed();
    if (ev.target !== volIn) el.focus({ preventScroll: true });
  });

  el.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.target === volIn && /^Arrow/.test(ev.key)) return;
    const k = ev.key, d = v.duration;
    if (k === ' ' || k === 'k' || k === 'K') togglePlay();
    else if (k === 'ArrowLeft') seekTo(v.currentTime - (ev.shiftKey ? 1 : 5));
    else if (k === 'ArrowRight') seekTo(v.currentTime + (ev.shiftKey ? 1 : 5));
    else if (k === 'j' || k === 'J') act.back();
    else if (k === 'l' || k === 'L') act.fwd();
    else if (k === 'ArrowUp') setVol(v.volume + 0.05);
    else if (k === 'ArrowDown') setVol(v.volume - 0.05);
    else if (k === 'm' || k === 'M') act.mute();
    else if (k === 'f' || k === 'F') act.full();
    else if (k === 'Escape' && el.classList.contains('full')) setFull(false);
    else if (k === 'Escape' && speedMenu) closeSpeed();
    else if (k === 'Home') seekTo(0);
    else if (k === 'End') seekTo(d);
    else if (/^[0-9]$/.test(k) && isFinite(d)) seekTo(d * k / 10);
    else if (k === '>' || k === '<') {
      const i = VP_SPEEDS.indexOf(v.playbackRate);
      const at = i < 0 ? 3 : i;
      setSpeed(VP_SPEEDS[Math.min(VP_SPEEDS.length - 1, Math.max(0, at + (k === '>' ? 1 : -1)))]);
    }
    else if ((k === '.' || k === ',') && v.paused) seekTo(v.currentTime + (k === '.' ? 1 : -1) / 30);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    wake();
  });

  // dar panelde daha az düğme
  const ro = new ResizeObserver(([entry]) => {
    const w = entry.contentRect.width;
    el.classList.toggle('narrow', w < 520);
    el.classList.toggle('tiny', w < 340);
  });
  ro.observe(el);

  note.video = v;
  note.stopVideo = () => {
    ro.disconnect();
    clearTimeout(idleTimer); clearTimeout(osdTimer); clearTimeout(clickTimer);
    if (el.classList.contains('full')) setFull(false);
    note.tab.time = v.currentTime || note.tab.time;
    v.pause();
    v.removeAttribute('src');
    v.load();
  };

  drawVol();
  v.src = url;
  surface.append(el);
  if (note.pane?.i === focusIdx) el.focus({ preventScroll: true });
}

const RENDER = {
  async html(path, token, c = focusedNote(), surface = focusedView(), isStale = () => false) {
    const text = await invoke('read_text', { path });
    if (isStale(token)) return;
    const f = document.createElement('iframe');
    // Betik içeren HTML (sunum/slayt desteleri) çalışsın diye allow-scripts.
    // allow-same-origin verilmez: belge opak kökende kalır; uygulamanın
    // DOM'una, Tauri API'lerine ve dosya sistemine erişemez.
    f.sandbox = /<script[\s>/]|\son[a-z]+\s*=/i.test(text) ? 'allow-scripts' : 'allow-same-origin';
    f.srcdoc = text;
    f.addEventListener('load', () => { if (c === focusedNote() && f.isConnected) refind(); });
    surface.append(f);
  },

  async img(path, _token, _note = focusedNote(), surface = focusedView()) {
    const i = document.createElement('img');
    i.src = fileSrc(path);
    surface.append(i);
  },

  video(path, token, note = focusedNote(), surface = focusedView(), isStale = () => false) {
    return videoPlayer(path, note, surface, isStale);
  },

  async docx(path, token, c = focusedNote(), surface = focusedView(), isStale = () => false) {
    const html = await invoke('read_docx', { path });
    if (isStale(token)) return;
    const d = document.createElement('div');
    d.className = 'doc';
    d.innerHTML = html || '<p class="empty">Boş belge</p>';
    surface.append(d);
  },

  async csv(path, token, c = focusedNote(), surface = focusedView(), isStale = () => false) {
    // Aynı dosya öbür panelde de açıksa aynı veriyi paylaş: iki görünüm, tek kopya.
    const twin = () => paneNotes().find(n => n !== c && n.path === path && n.csv);
    let csv = twin()?.csv;
    if (!csv) {
      const queued = queuedSaves.get(path)?.text ?? failedSaves.get(path);
      const text = queued != null ? String(queued) : await invoke('read_text', { path });
      if (isStale(token)) return;
      csv = twin()?.csv ?? csvDoc(text);
    }
    c.csv = csv;
    c.text = csv.text;
    // Hücreler düzenlenebilir; tüm satırlar (gösterilmeyenler dahil) geri yazılır.
    // Değişmeyen satırlar dosyadaki hâliyle kalır; hiçbir şey değişmediyse kaydedilmez.
    const onEdit = () => {
      const next = csvText(csv);
      if (next === csv.text) return;
      csv.text = c.text = next;
      for (const n of paneNotes()) {
        if (n === c || n.csv !== csv) continue;
        n.text = next;
        clearTimeout(pendingNotes.get(n));
        pendingNotes.delete(n);
        n.sheetView?.refreshSoon();
      }
      scheduleSave(c);
    };
    c.sheetView = showSheets([{ name: base(path), rows: csv.rows, shown: 5000 }], surface, onEdit, path);
  },

  async sheet(path, token, c = focusedNote(), surface = focusedView(), isStale = () => false) {
    const sheets = await invoke('read_sheet', { path });
    if (isStale(token)) return;
    c.sheetView = showSheets(sheets, surface, null, path);
  },

  async pdf(path, token, c = focusedNote(), surface = focusedView(), isStale = () => false) {
    const buf = await invoke('read_bytes', { path });
    if (isStale(token)) return;
    const task = pdfjs.getDocument({ data: new Uint8Array(buf) });
    let doc;
    try { doc = await task.promise; } catch (e) { task.destroy(); throw e; }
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

function layoutPdf(c = focusedNote(), surface = focusedView()) {
  const doc = c.pdf;
  c.stopPdf?.();
  const width = c.pdfWidth = Math.max(1, Math.min(surface.clientWidth - 32, 1000) * zoom);
  const dpr = window.devicePixelRatio || 1;
  const pagesInRange = new Map();
  const stopPage = (wrap, job) => {
    pagesInRange.delete(wrap);
    job.task?.cancel();
    job.text?.cancel();
    // tuvalin piksel belleği GC'yi beklemeden hemen bırakılsın
    if (job.canvas) { job.canvas.width = job.canvas.height = 0; job.canvas.remove(); }
    job.textDiv?.remove();
    job.page?.cleanup();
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
  for (const p of panes) {
    const note = p.note, surface = p.viewEl;
    if (!note?.sizes || !surface.clientWidth) continue;
    const width = Math.max(1, Math.min(surface.clientWidth - 32, 1000) * zoom);
    if (width === note.pdfWidth) continue;
    const fraction = surface.scrollTop / Math.max(1, surface.scrollHeight);
    layoutPdf(note, surface);
    surface.scrollTop = fraction * surface.scrollHeight;
    if (note === focusedNote()) refind(true);
  }
});
for (const p of panes) pdfResize.observe(p.viewEl);

async function drawPage(doc, wrap, job, width, dpr, active) {
  const page = job.page = await doc.getPage(+wrap.dataset.n);
  if (!active()) return page.cleanup();
  const scale = width / page.getViewport({ scale: 1 }).width;
  const vp = page.getViewport({ scale: scale * dpr });
  const canvas = job.canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));
  wrap.style.height = vp.height / dpr + 'px';
  wrap.prepend(canvas);
  job.task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
  await job.task.promise;
  if (!active()) return;
  // seçilebilir metin: pdf.js'in şeffaf metin katmanı, tuvalin üstünde
  const textDiv = job.textDiv = document.createElement('div');
  textDiv.className = 'textLayer';
  wrap.style.setProperty('--scale-factor', scale);
  textDiv.addEventListener('mousedown', () => {
    textDiv.classList.add('selecting');
    addEventListener('mouseup', () => textDiv.classList.remove('selecting'), { once: true });
  });
  wrap.append(textDiv);
  job.text = new pdfjs.TextLayer({
    textContentSource: page.streamTextContent(),
    container: textDiv,
    viewport: page.getViewport({ scale }),
  });
  await job.text.render();
}

// ---------- md / txt düzenleyici (CodeMirror, canlı önizleme) ----------
const edOf = () => focusedNote()?.ed || null;

function showEditor(state, note = focusedNote(), surface = focusedView()) {
  note.editing = true;
  note.pane.modeBtn.textContent = 'Önizle';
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
    const p = paneOf(note);
    if (p) focusPane(p.i);
  });
  return createEditor(host, {
    doc: note.text,
    state,
    md: note.kind === 'md',
    docKey: note.path,
    onChange: (text, editorView, changes) => {
      const source = paneNotes().find(candidate => candidate?.ed?.view === editorView);
      if (!source || source.syncing) return;
      source.text = text;
      for (const other of paneNotes()) {
        if (other === source || other.path !== source.path) continue;
        clearTimeout(pendingNotes.get(other));
        pendingNotes.delete(other);
        other.syncing = true;
        try {
          other.ed?.syncChanges(changes);
          other.text = other.ed?.state.doc ?? text;
          if (other.tab.preview && !other.editing && other.kind === 'md') {
            clearTimeout(other.previewTimer);
            other.previewTimer = setTimeout(() => {
              if (paneOf(other) && !other.editing) renderPreview(other, other.pane.viewEl).catch(e => say(String(e), 0));
            }, 200);
          }
        } finally { other.syncing = false; }
      }
      for (const p of panes) for (const tab of p.tabs) {
        if (tab.path === source.path && tab !== source.tab) delete tab.editorState;
      }
      scheduleSave(source);
      refind(true);
      if (source === focusedNote()) refreshOutline(300);
    },
    onSelect: view => { if (view === edOf()?.view) markOutline(); },
    keys: {
      'Mod-f': openFind,
      'Mod-b': f('bold'), 'Mod-i': f('italic'), 'Mod-Shift-s': f('strike'), 'Mod-k': f('link'),
      'Mod-h': openReplace, 'Mod-Shift-b': f('heading'), 'Mod-`': f('code'), 'Mod-Shift-k': f('codeblock'),
      'Mod-Shift-h': f('highlight'),
      'Mod-Shift-8': f('ul'), 'Mod-Shift-7': f('ol'), 'Mod-Shift-9': f('task'),
    },
    onPaste,
    onCopy: text => copyText(text, 'Kod kopyalandı'),
    onContextMenu: ev => {
      ev.preventDefault();
      const owner = paneNotes().find(candidate => candidate?.ed?.view.dom.contains(ev.target));
      if (owner) {
        focusPane(owner.pane.i);
        owner.ed.focus();
        // sağ tık kelimenin üstündeyse ve seçim yoksa kelimeyi seç:
        // menüdeki biçimlendirme doğrudan o kelimeye uygulanır
        const view = owner.ed.view;
        if (view.state.selection.main.empty) {
          const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
          const word = pos == null ? null : view.state.wordAt(pos);
          if (word) view.dispatch({ selection: { anchor: word.from, head: word.to } });
        }
      }
      if (ev.target.closest?.('.cm-table-block')) return true;   // tablo menüsü widget'ta
      showFmt(ev.clientX, ev.clientY);
      return true;
    },
    resolveImage: url => imgSrc(dir, url),
    openLink: (href, wiki) => wiki ? followLink(dir, wikiHref(wiki)) : openHref(dir, href),
  });
}

function imgSrc(dir, url) {
  if (/^(https?|data|asset):/i.test(url)) return url;
  const p = mdPath(url);
  return fileSrc(p.startsWith('/') ? p : findFile(resolve(dir, p)) || resolve(dir, p));
}

function openHref(dir, href, page = null) {
  if (!href) return;
  if (href.startsWith('#')) return page ? scrollToAnchor(page, href.slice(1)) : jumpToHeading(href.slice(1));
  if (/^(https?|mailto):/i.test(href)) return invoke('plugin:opener|open_url', { url: href });
  if (/^[a-z][\w+.-]*:/i.test(href)) return say('Bu bağlantı açılamaz: ' + href);
  followLink(dir, href, true);
}



function scrollToAnchor(page, anchor) {
  let a;
  try { a = decodeURIComponent(anchor); } catch { a = anchor; }
  const byId = id => page.querySelector(`[id="${CSS.escape('u-' + id)}"]`);
  (byId(a) || byId(slug(a)))?.scrollIntoView({ block: 'start' });
}

// Açılan notta "#Başlık"a git (düzenleyicide o satıra, önizlemede o başlığa).
function jumpToHeading(anchor) {
  if (!anchor) return;
  const note = focusedNote();
  const ta = edOf();
  if (!ta) {
    const page = focusedView().querySelector('.mdprev');
    if (page) scrollToAnchor(page, anchor);
    return;
  }
  let a;
  try { a = decodeURIComponent(anchor); } catch { a = anchor; }
  const want = slug(a);
  const v = ta.value;
  let off = 0;
  for (const line of v.split('\n')) {
    const m = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (m && slug(m[1]) === want) { ta.focus(); ta.setSelectionRange(off, off); return; }
    off += line.length + 1;
  }
  if (note) say('Başlık bulunamadı: ' + a);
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

async function showPreview(note = focusedNote(), surface = focusedView()) {
  note.editing = false;
  if (note.ed) note.tab.editorState = note.ed.state;
  note.ed?.destroy();
  note.ed = null;
  fmtEl.hidden = true;
  note.pane.modeBtn.textContent = 'Düzenle';
  await renderPreview(note, surface);
}

async function renderPreview(note, surface) {
  const text = note.text;
  const html = await invoke('render_md', { src: wikify(text.toString()) });
  if (!paneOf(note) || note.editing || note.text !== text) return;
  const d = document.createElement('div');
  d.className = 'doc mdprev';
  d.append(safeHtml(html));
  calloutify(d);
  codeCopyButtons(d);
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
  refreshOutline();
}


// Önizleme HTML'i: notun içindeki ham HTML'den yalnız zararsız etiket ve
// öznitelikler kalır. Betik, olay öznitelikleri (onerror=…), stil, form, iframe
// vb. atılır; uygulama sayfasında Tauri API'sine erişen kod çalışamaz.
const SAFE_TAGS = new Set(('a abbr b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em ' +
  'figcaption figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q rp rt ruby s samp section small span ' +
  'strong sub summary sup table tbody td tfoot th thead tr u ul var wbr').split(' '));
const DROP_TAGS = new Set(('script style iframe frame frameset object embed applet link meta base template noscript ' +
  'svg math form button textarea select option input audio video source track canvas dialog portal').split(' '));
const SAFE_ATTRS = new Set(['href', 'src', 'alt', 'title', 'id', 'class', 'colspan', 'rowspan', 'align', 'start',
  'reversed', 'type', 'checked', 'disabled', 'width', 'height', 'open', 'datetime', 'cite', 'lang', 'dir', 'span']);
function safeHtml(html) {
  const t = document.createElement('template');
  t.innerHTML = html;              // şablon içeriği etkisizdir: resim yüklenmez, betik çalışmaz
  const walk = parent => {
    for (const el of [...parent.children]) {
      const tag = el.localName;
      if (tag === 'input' && el.getAttribute('type') === 'checkbox') {
        // görev listesi kutusu
      } else if (DROP_TAGS.has(tag)) { el.remove(); continue; }
      else if (!SAFE_TAGS.has(tag)) { walk(el); el.replaceWith(...el.childNodes); continue; }
      for (const { name, value } of [...el.attributes]) {
        const v = value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
        const bad = !SAFE_ATTRS.has(name) ||
          ((name === 'href' || name === 'src' || name === 'cite') && /^(javascript|vbscript|data|blob|file):/.test(v) &&
            !(name === 'src' && /^data:image\/(png|jpe?g|gif|webp|bmp);/.test(v)));
        if (bad) el.removeAttribute(name);
      }
      if (el.id) el.id = 'u-' + el.id;        // uygulamanın kimlikleriyle çakışmasın
      if (el.hasAttribute('class')) {
        const keep = el.getAttribute('class').split(/\s+/).filter(c => /^(language-[\w+#.-]+|footnote-[\w-]+|hl-[gyr])$/.test(c));
        keep.length ? el.setAttribute('class', keep.join(' ')) : el.removeAttribute('class');
      }
      if (tag === 'input') el.setAttribute('disabled', '');
      walk(el);
    }
  };
  walk(t.content);
  // başlıklara kimlik: [x](#başlık) bağlantıları çalışsın
  for (const h of t.content.querySelectorAll('h1, h2, h3, h4, h5, h6')) if (!h.id) h.id = 'u-' + slug(h.textContent);
  return t.content;
}

// Önizlemedeki kod bloklarının sağ üstüne "Kopyala" düğmesi.
function codeCopyButtons(root) {
  for (const pre of root.querySelectorAll('pre')) {
    const code = pre.textContent;
    if (!code) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pre-copy';
    b.textContent = 'Kopyala';
    b.title = 'Kodu kopyala';
    b.addEventListener('click', ev => { ev.stopPropagation(); copyText(code, 'Kod kopyalandı'); });
    const wrap = document.createElement('div');
    wrap.className = 'pre-wrap';
    pre.replaceWith(wrap);
    wrap.append(pre, b);
  }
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
      openHref(dir, a.getAttribute('href'), el);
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

const allDirs = (list = tree, acc = new Set([root])) => {
  for (const e of list) if (e.dir) { acc.add(e.path); allDirs(e.children, acc); }
  return acc;
};

async function followLink(dir, link, encoded = false) {
  const hash = link.indexOf('#');
  const path = hash < 0 ? link : link.slice(0, hash);
  const href = encoded ? mdPath(path) : path;
  const anchor = hash < 0 ? '' : link.slice(hash + 1);
  if (!href) return jumpToHeading(anchor);
  const abs = resolve(dir, href);
  const go = async p => { await openFile(p); jumpToHeading(anchor); };
  const p = findFile(abs);
  if (p) return go(p);
  // kasanın dışı ya da gizli klasör: listede yok, olduğu yerden açmayı dene
  const inVault = abs.startsWith(root + '/') && !abs.slice(root.length).split('/').some(x => x.startsWith('.'));
  if (!inVault) return go(abs);
  if (ext(href) === 'md') {
    const stem = abs.slice(0, -3);
    const textFile = findFile(stem + '.txt') || findFile(stem);
    if (textFile) return go(textFile);
    // yeni not, bağlantının gösterdiği klasörde (klasör yoksa oluşturulmaz)
    if (!allDirs().has(dirname(abs))) return say('Klasör yok: ' + dirname(abs));
    try {
      const np = await invoke('create_note', { dir: dirname(abs), name: base(abs) });
      await loadTree();
      return go(np);
    } catch (e) { return say(String(e), 0); }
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
// Ardışık aynı karakter sayısı ("***x***": 3) — italik/kalın ayrımı için.
const runBefore = (v, i, ch) => { let n = 0; while (i - n > 0 && v[i - n - 1] === ch) n++; return n; };
const runAfter = (v, i, ch) => { let n = 0; while (v[i + n] === ch) n++; return n; };
function wrap(ta, mark, endMark = mark, ph = 'metin') {
  const v = ta.value;
  let a = ta.selectionStart, b = ta.selectionEnd;
  // Seçimin başındaki/sonundaki boşluklar işaretin dışında kalsın: seçim satır
  // sonuyla bitiyorsa kapanış işareti alt satıra kaymasın (kalın aralık yanlış
  // yerlere yayılmasın).
  while (a < b && /\s/.test(v[a])) a++;
  while (b > a && /\s/.test(v[b - 1])) b--;
  let wrapped = v.slice(a - mark.length, a) === mark && v.slice(b, b + endMark.length) === endMark;
  if (wrapped && (mark === '*' || mark === '**')) {
    // "**x**" içinde italik: kalın işaretleri italik sayılmasın; "***x***" ikisini de taşır
    const n1 = runBefore(v, a, '*'), n2 = runAfter(v, b, '*');
    wrapped = mark === '*' ? n1 % 2 === 1 && n2 % 2 === 1 : n1 >= 2 && n2 >= 2;
  }
  if (wrapped) {
    return replace(ta, a - mark.length, b + endMark.length, v.slice(a, b), a - mark.length, b - mark.length);
  }
  const inner = v.slice(a, b) || ph;
  replace(ta, a, b, mark + inner + endMark, a + mark.length, a + mark.length + inner.length);
}

// seçili satırların başına önek ekler / kaldırır
const lineStart = (v, i) => i <= 0 ? 0 : v.lastIndexOf('\n', i - 1) + 1;
function lines(ta, fn) {
  const v = ta.value;
  const a = lineStart(v, ta.selectionStart);
  let b = v.indexOf('\n', ta.selectionEnd - (ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n' ? 1 : 0));
  if (b < 0) b = v.length;
  const out = v.slice(a, b).split('\n').map(fn).join('\n');
  replace(ta, a, b, out, a, a + out.length);
}
const LIST = /^(\s*)(- \[[ xX]\] |[-*+] |\d+\. |> )/;
function prefix(ta, p) {
  const v = ta.value;
  const a = lineStart(v, ta.selectionStart);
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

// keep: seçili metni silme, bloğu seçimin arkasına ekle (tablo, çizgi)
function block(ta, text, selOff = 0, selLen = 0, keep = false) {
  const { value: v } = ta;
  const a = keep ? ta.selectionEnd : ta.selectionStart;
  const pre = a === 0 || v[a - 1] === '\n' ? (a === 0 || v[a - 2] === '\n' ? '' : '\n') : '\n\n';
  const start = a + pre.length + selOff;
  replace(ta, a, keep ? a : ta.selectionEnd, pre + text + '\n', start, start + selLen);
}

// ==vurgu== sarı; =={g}vurgu== yeşil; =={r}vurgu== kırmızı. Zaten vurgulu
// metinde renk değiştirir, aynı renge basınca vurguyu kaldırır.
// Seçimin başındaki/sonundaki boşluklar (satır sonu dahil) vurgunun dışında
// kalır: kapanış işareti alt satıra kaymaz.
function hlAt(v, a, b) {
  for (const m of v.matchAll(HIGHLIGHT)) {
    const s = m.index, e = s + m[0].length;
    if (a >= s && b <= e && b > s && a < e) {
      const bodyTo = e - 2;
      return { s, e, bodyFrom: bodyTo - m[2].length, bodyTo, color: m[1] };
    }
  }
  return null;
}
function highlight(ta, color = '') {
  const v = ta.value;
  const a0 = ta.selectionStart, b0 = ta.selectionEnd;
  const mark = color ? `=={${color}}` : '==';
  const hit = hlAt(v, a0, b0);
  if (hit) {
    const body = v.slice(hit.bodyFrom, hit.bodyTo);
    if (hit.color === (color || undefined)) {
      return replace(ta, hit.s, hit.e, body, hit.bodyFrom, hit.bodyTo);
    }
    return replace(ta, hit.s, hit.e, mark + body + '==', hit.s + mark.length, hit.s + mark.length + body.length);
  }
  let a = a0, b = b0;
  while (a < b && /\s/.test(v[a])) a++;
  while (b > a && /\s/.test(v[b - 1])) b--;
  const inner = v.slice(a, b);
  if (!inner) {
    replace(ta, a, b, mark + 'vurgu==', a + mark.length, a + mark.length + 5);
    return;
  }
  // satır satır: her satırın yalnız metni vurgulanır; ayırıcı çizgiler (--- / ===) atlanır
  const out = inner.split('\n').map(l => {
    const core = l.trim();
    return core && !/^[-=_*]{3,}$/.test(core) ? mark + core + '==' : l;
  }).join('\n');
  const selA = out.startsWith(mark) ? a + mark.length : a;
  const selB = out.endsWith('==') ? a + out.length - 2 : a + out.length;
  replace(ta, a, b, out, selA, selB);
}

const FMT = {
  bold: ta => wrap(ta, '**'),
  italic: ta => wrap(ta, '*'),
  strike: ta => wrap(ta, '~~'),
  highlight,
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
  table: ta => {
    const table = '| Başlık | Başlık |\n| --- | --- |\n|  |  |\n|  |  |';
    block(ta, table, table.length + 1, 0, true);
  },
  hr: ta => block(ta, '---', 0, 0, true),
};

Object.assign(FMT, {
  cut: () => document.execCommand('cut'),
  copy: () => document.execCommand('copy'),
  paste: ta => navigator.clipboard.readText().then(text => {
    if (ta !== edOf()) return;
    const rows = tableTarget(ta) && tabSeparatedRows(text);
    if (rows) pasteTable(ta, rows);
    else insert(ta, text);
  }).catch(() => say('Yapıştırmak için Ctrl+V')),
  all: ta => ta.select(),
});

function showFmt(x, y, layoutsOnly = false) {
  fmtEl.classList.toggle('layouts-only', layoutsOnly);
  for (const button of fmtEl.querySelectorAll('[data-split]')) {
    const mode = button.dataset.split;
    button.hidden = mode === 'close' && layout === 'single';
    if (mode !== 'close') button.setAttribute('aria-pressed', String(mode === layout));
  }
  fmtEl.querySelector('[data-f="foldall"]').hidden = focusedNote()?.kind !== 'md';
  fmtEl.hidden = false;
  // ölçü offsetWidth/offsetHeight: açılış animasyonundaki ölçek genişliği bozmasın
  const w = fmtEl.offsetWidth, h = fmtEl.offsetHeight;
  fmtEl.style.left = Math.max(6, Math.min(x, innerWidth - w - 6)) + 'px';
  fmtEl.style.top = Math.max(6, Math.min(y, innerHeight - h - 6)) + 'px';
}
const hideFmt = () => { fmtEl.hidden = true; };
fmtEl.addEventListener('mousedown', ev => ev.preventDefault()); // textarea odağı kaybolmasın
fmtEl.addEventListener('click', ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  hideFmt();
  const ta = edOf();
  if (b.dataset.split) setLayout(b.dataset.split);
  else if (b.dataset.f === 'foldall') toggleFoldAll();
  else if (ta) FMT[b.dataset.f](ta, b.dataset.hl);
});
document.addEventListener('mousedown', ev => { if (!fmtEl.contains(ev.target)) hideFmt(); });
window.addEventListener('blur', hideFmt);
workspace.addEventListener('scroll', hideFmt, true);


// Tablo yalnız Markdown notunda ve kod bloğunun dışında tabloya çevrilir.
function tableTarget(ta) {
  if (focusedNote()?.kind !== 'md') return false;
  const before = ta.value.slice(0, ta.selectionStart);
  const fences = before.match(/^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(```|~~~)/gm);
  return !fences || fences.length % 2 === 0;
}

function clipboardTable(clipboard) {
  if (!clipboard) return null;
  const html = clipboard.getData('text/html');
  if (html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const content = template.content;
    for (const junk of content.querySelectorAll('style, script, meta, title, link')) junk.remove();
    const tables = content.querySelectorAll('table');
    // Panoda tablodan başka metin de varsa (sayfadan seçilmiş bölüm) dokunma.
    if (tables.length === 1 && !tables[0].querySelector('[rowspan], [colspan]')) {
      const rest = content.textContent.replace(tables[0].textContent, '').trim();
      const rows = Array.from(tables[0].rows, row => Array.from(row.cells, cell => cell.textContent));
      if (!rest && isRectangularTable(rows)) return rows;
    }
    if (tables.length) return null;
  }
  return tabSeparatedRows(clipboard.getData('text/plain'));
}

// Sekmeyle ayrılmış düz metin: girintili kod (satır başında boşluk/sekme) tablo sayılmaz.
function tabSeparatedRows(text) {
  text = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const lines = text.split('\n');
  if (lines.some(line => /^\s/.test(line))) return null;
  const rows = lines.map(line => line.split('\t'));
  return isRectangularTable(rows) ? rows : null;
}

function isRectangularTable(rows) {
  return rows.length >= 2 && rows[0].length >= 2 && rows.every(row => row.length === rows[0].length);
}

function pasteTable(ta, rows) {
  const row = cells => mdRow(cells.map(cell => cell.trim().replace(/\s*\n\s*/g, ' ')));
  const lines = [row(rows[0]), row(rows[0].map(() => '---')), ...rows.slice(1).map(row)];
  const { selectionStart, selectionEnd } = ta;
  const prefix = selectionStart === 0 ? '' : '\n\n';
  replace(ta, selectionStart, selectionEnd, prefix + lines.join('\n') + '\n\n');
}

let pasteSeq = 0;
function onPaste(ev) {
  const ta = edOf();
  const rows = ta && tableTarget(ta) && clipboardTable(ev.clipboardData);
  if (rows) {
    ev.preventDefault();
    pasteTable(ta, rows);
    return true;
  }
  const note = focusedNote();
  if (note?.kind !== 'md' || !ta) return false;
  const items = [...(ev.clipboardData?.items || [])].filter(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (!items.length) return false;
  ev.preventDefault();
  const c = note;
  // Bağlantı hemen, yapıştırılan yere eklenir; dosya arkadan kaydedilir.
  const files = items.map(it => {
    const f = it.getAsFile();
    const x = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
    const name = `resim-${stamp()}-${++pasteSeq}.${x}`;
    const abs = dirname(c.path) + '/ekler/' + name;
    return { f, name, link: mdLink(abs, c.path) };
  });
  insert(ta, files.map(x => x.link + '\n').join(''));
  (async () => {
    for (const { f, name, link } of files) {
      const data = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1]);
        r.onerror = () => rej(r.error);
        r.readAsDataURL(f);
      });
      const abs = await invoke('save_attachment', { dir: dirname(c.path), name, data });
      const real = mdLink(abs, c.path);
      // aynı adda dosya varmış: kaydedilen adı bağlantıya yansıt
      if (real !== link && c.ed) {
        const i = c.ed.value.indexOf(link);
        const d = real.length - link.length;
        const shift = x => (x > i ? x + d : x);
        if (i >= 0) c.ed.replaceRange(i, i + link.length, real, shift(c.ed.selectionStart), shift(c.ed.selectionEnd));
      }
    }
    await loadTree();
    if (paneNotes().includes(c)) c.ed?.refresh();
  })().catch(e => say('Resim kaydedilemedi: ' + e, 0));
  return true;
}

// ---------- tablo (xlsx / csv) ----------
const sheetMenu = $('#sheetmenu');
let sheetMenuApply = null;
const wrappedSheets = new Set(); // oturum boyunca dosya başına görünüm tercihi

sheetMenu.addEventListener('click', ev => {
  const b = ev.target.closest('button[data-act], button[data-fill]');
  if (!b || b.disabled) return;
  const apply = sheetMenuApply;
  closeSheetMenu();
  const act = b.dataset.act ?? ('fill:' + (b.dataset.fill === 'none' ? '' : b.dataset.fill));
  apply?.(act);
});
function closeSheetMenu() {
  sheetMenu.hidden = true;
  sheetMenuApply = null;
}
document.addEventListener('pointerdown', ev => {
  if (!sheetMenu.hidden && !sheetMenu.contains(ev.target)) closeSheetMenu();
}, true);
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !sheetMenu.hidden) { closeSheetMenu(); ev.preventDefault(); }
});

// hücre dolgusu (Excel'deki boyama): dosya + sayfa başına saklanır
const FILL_COLORS = [
  ['Sarı', '#ffe066'], ['Yeşil', '#9ee493'], ['Mavi', '#8ecdf7'], ['Pembe', '#ffb3c1'],
  ['Turuncu', '#ffc078'], ['Mor', '#c8b6f9'], ['Gri', '#d5dae1'],
];
// eski soluk palet: kayıtlı dolgular yeni canlı tonlara taşınır
const LEGACY_FILLS = {
  '#fff2cc': '#ffe066', '#d9ead3': '#9ee493', '#cfe2f3': '#8ecdf7', '#f4cccc': '#ffb3c1',
  '#fce5cd': '#ffc078', '#d9d2e9': '#c8b6f9', '#e7e6e6': '#d5dae1',
};
const sheetFills = new Map(JSON.parse(store.get('sheetFills') || '[]').map(([k, list]) =>
  [k, new Map(list.map(([id, color]) => [id, LEGACY_FILLS[String(color).toLowerCase()] || color]))]));
const saveSheetFills = () => store.set('sheetFills', JSON.stringify([...sheetFills].map(([k, m]) => [k, [...m]])));

function fillSwatch(name, color, pressed) {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.fill = color;
  b.title = name;
  b.setAttribute('aria-label', name);
  b.setAttribute('aria-pressed', String(Boolean(pressed)));
  if (color === 'none') b.textContent = '×';
  else b.style.background = color;
  return b;
}

function openSheetMenu(x, y, items) {
  sheetMenu.replaceChildren();
  for (const it of items) {
    if (it.sep) {
      const line = document.createElement('div');
      line.className = 'sep';
      sheetMenu.append(line);
      continue;
    }
    if (it.palette) {
      const wrap = document.createElement('div');
      wrap.className = 'fill-palette';
      const title = document.createElement('div');
      title.className = 'fill-title';
      title.textContent = 'Dolgu rengi';
      const swatches = document.createElement('div');
      swatches.className = 'fill-swatches';
      for (const [name, color] of FILL_COLORS) swatches.append(fillSwatch(name, color, color === it.current));
      swatches.append(fillSwatch('Dolguyu kaldır', 'none', !it.current));
      wrap.append(title, swatches);
      sheetMenu.append(wrap);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.act = it.act;
    b.textContent = it.label;
    b.disabled = Boolean(it.disabled);
    sheetMenu.append(b);
  }
  sheetMenu.hidden = false;
  sheetMenu.style.left = Math.max(0, Math.min(x, innerWidth - sheetMenu.offsetWidth - 4)) + 'px';
  sheetMenu.style.top = Math.max(0, Math.min(y, innerHeight - sheetMenu.offsetHeight - 4)) + 'px';
}

// Hücre seçimi Excel gibi çalışır: tek tık seçer, çift tık / F2 / yazı düzenler,
// Delete seçili hücrelerin içeriğini siler. Satır-sütun işlemleri sağ tık menüsünde.
function showSheets(sheets, surface = focusedView(), onEdit = null, key = '') {
  if (!sheets.length) { surface.innerHTML = '<p class="empty">Boş</p>'; return; }
  const editable = Boolean(onEdit);
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  const body = document.createElement('div');
  body.className = 'sheet-body' + (editable ? ' editable' : '');
  body.classList.toggle('wrap', wrappedSheets.has(key));
  let si = 0, rows = sheets[0].rows, width = 1, shown = 1, table = null;
  const cur = { r: 0, k: 0 };
  let anchor = { r: 0, k: 0 };
  let painted = [];
  let edit = null;                        // { td, r, k, before }

  const cell = (r, k) => table?.rows[r]?.cells[k + 1] || null;
  const region = () => ({
    r1: Math.min(cur.r, anchor.r), r2: Math.max(cur.r, anchor.r),
    k1: Math.min(cur.k, anchor.k), k2: Math.max(cur.k, anchor.k),
  });

  // Hücre dolgusu (Excel'deki "boyama"): dosya + sayfa bazında saklanır.
  const fillKey = () => (key ? `${key}#${si}` : '');
  const fillOf = (r, k) => sheetFills.get(fillKey())?.get(`${r},${k}`) || '';
  const commonFill = () => {
    const { r1, r2, k1, k2 } = region();
    let color = null;
    for (let r = r1; r <= r2; r++) {
      for (let k = k1; k <= k2; k++) {
        const value = fillOf(r, k);
        if (color === null) color = value;
        else if (color !== value) return '';
      }
    }
    return color ?? '';
  };
  let filledTds = [];
  const paintFills = () => {
    for (const td of filledTds) td.style.backgroundColor = '';
    filledTds = [];
    const fills = sheetFills.get(fillKey());
    if (!fills) return;
    for (const [id, color] of fills) {
      const [r, k] = id.split(',').map(Number);
      if (!(r >= 0 && r < shown && k >= 0 && k < width)) continue;
      const td = cell(r, k);
      if (td) { td.style.backgroundColor = color; filledTds.push(td); }
    }
  };
  const applyFill = color => {
    if (!key) return;
    const { r1, r2, k1, k2 } = region();
    let fills = sheetFills.get(fillKey());
    if (!fills) { fills = new Map(); sheetFills.set(fillKey(), fills); }
    for (let r = r1; r <= r2; r++) {
      for (let k = k1; k <= k2; k++) {
        const id = `${r},${k}`;
        if (color) fills.set(id, color); else fills.delete(id);
      }
    }
    if (!fills.size) sheetFills.delete(fillKey());
    saveSheetFills();
    paintFills();
    document.dispatchEvent(new CustomEvent('sheet-fills', { detail: fillKey() }));
  };

  const paint = () => {
    for (const td of painted) td.classList.remove('sel', 'cur');
    painted = [];
    if (!table) return;
    const { r1, r2, k1, k2 } = region();
    const wholeRows = k1 === 0 && k2 === width - 1;
    for (let r = r1; r <= r2; r++) {
      if (wholeRows) {
        const n = table.rows[r]?.cells[0];
        if (n) { n.classList.add('sel'); painted.push(n); }
      }
      for (let k = k1; k <= k2; k++) {
        const td = cell(r, k);
        if (!td) continue;
        td.classList.add('sel');
        if (r === cur.r && k === cur.k) td.classList.add('cur');
        painted.push(td);
      }
    }
  };

  const focusCell = () => cell(cur.r, cur.k)?.focus({ preventScroll: true });
  const reveal = () => cell(cur.r, cur.k)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  const select = (r, k, extend = false, focus = true) => {
    const rr = Math.max(0, Math.min(r, shown - 1));
    const kk = Math.max(0, Math.min(k, width - 1));
    if (!extend) anchor = { r: rr, k: kk };
    cur.r = rr;
    cur.k = kk;
    paint();
    if (focus) { focusCell(); reveal(); }
  };

  // Satır numarası: satırın tamamını seçer (aktif hücre ilk sütun).
  const selectRows = (r, extend = false) => {
    const rr = Math.max(0, Math.min(r, shown - 1));
    if (!extend) anchor.r = rr;
    anchor.k = width - 1;
    cur.r = rr;
    cur.k = 0;
    paint();
    focusCell();
    reveal();
  };

  const clampSelection = () => {
    cur.r = Math.max(0, Math.min(cur.r, shown - 1));
    cur.k = Math.max(0, Math.min(cur.k, width - 1));
    anchor.r = Math.max(0, Math.min(anchor.r, shown - 1));
    anchor.k = Math.max(0, Math.min(anchor.k, width - 1));
  };

  const put = (r, k, v) => {
    while (rows.length <= r) rows.push([]);
    while (rows[r].length <= k) rows[r].push('');
    rows[r][k] = v;
  };
  const writeCell = (r, k, v) => { put(r, k, v); onEdit?.(); };

  // Hücre metni; başlık satırındaki sütun tutamacı (.col-grip) korunur.
  const setText = (td, v, grip = td.querySelector('.col-grip')) => {
    td.textContent = v;
    if (grip) td.append(grip);
  };
  const textOf = td => {
    const grip = td.querySelector('.col-grip');
    return grip ? [...td.childNodes].filter(n => n !== grip).map(n => n.textContent).join('') : td.textContent;
  };

  // imleç metnin sonuna; başlık hücresinde tutamacın önüne (yazılan harf tutamaca girmesin)
  const caretEnd = td => {
    const rng = document.createRange();
    const grip = td.querySelector('.col-grip');
    if (grip) { rng.setStartBefore(grip); rng.collapse(true); }
    else { rng.selectNodeContents(td); rng.collapse(false); }
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(rng);
  };

  // Düzenlemeyi bitirir. Değer değişmediyse dosyaya dokunulmaz; Esc satırı eski hâline döndürür.
  const commit = cancel => {
    if (!edit) return;
    const { td, r, k, before, row, count, grip } = edit;
    edit = null;
    let value;
    if (cancel) {
      value = before;
      // aynı dizi yerinde geri yüklenir: satır dosyadaki özgün hâliyle yazılsın
      if (row && rows[r]) rows[r].splice(0, rows[r].length, ...row);
      else if (!row) rows.length = count;
      onEdit?.();
    } else {
      value = textOf(td);
      if (value !== (rows[r]?.[k] ?? '')) writeCell(r, k, value);
    }
    td.removeAttribute('contenteditable');
    td.removeAttribute('spellcheck');
    td.classList.remove('editing');
    setText(td, value, grip);
    paint();
  };

  const editCell = replace => {
    if (!editable || edit) return;
    const td = cell(cur.r, cur.k);
    if (!td) return;
    edit = { td, r: cur.r, k: cur.k, before: rows[cur.r]?.[cur.k] ?? '', row: rows[cur.r] && [...rows[cur.r]], count: rows.length,
      grip: td.querySelector('.col-grip') };
    td.setAttribute('contenteditable', 'plaintext-only');
    td.setAttribute('spellcheck', 'false');
    td.classList.add('editing');
    anchor = { ...cur };
    paint();
    td.focus({ preventScroll: true });
    if (replace !== undefined) {
      setText(td, replace);
      writeCell(cur.r, cur.k, replace);
    }
    caretEnd(td);
  };

  const clearSelection = () => {
    if (!editable) return;
    commit();
    const { r1, r2, k1, k2 } = region();
    for (let r = r1; r <= r2; r++) {
      for (let k = k1; k <= k2; k++) {
        if ((rows[r]?.[k] ?? '') !== '') put(r, k, '');
        const td = cell(r, k);
        if (td) setText(td, '');
      }
    }
    onEdit?.();
  };

  const selectionTsv = () => {
    const { r1, r2, k1, k2 } = region();
    const lines = [];
    for (let r = r1; r <= r2; r++) {
      const cells = [];
      for (let k = k1; k <= k2; k++) cells.push(rows[r]?.[k] ?? '');
      lines.push(cells.join('\t'));
    }
    return lines.join('\n');
  };

  const addRow = () => {
    const limit = sheets[si].shown ?? rows.length;
    if (rows.length >= limit) return false;
    rows.push(Array(width).fill(''));
    onEdit?.();
    render(si);
    return true;
  };

  const move = (dr, dk, extend = false, grow = false) => {
    let r = cur.r + dr;
    if (dr > 0 && r >= shown) r = grow && addRow() ? rows.length - 1 : shown - 1;
    select(r, cur.k + dk, extend);
  };

  const tab = (dir, grow = false) => {
    let r = cur.r, k = cur.k + dir;
    if (k >= width) { k = 0; r++; }
    else if (k < 0) { k = width - 1; r--; }
    if (r >= shown) {
      if (dir > 0 && grow && addRow()) r = rows.length - 1;
      else { r = shown - 1; k = width - 1; }
    }
    if (r < 0) { r = 0; k = 0; }
    select(r, k);
  };

  const render = i => {
    si = i;
    const s = sheets[i];
    rows = s.rows;
    width = Math.max(1, ...rows.map(r => r.length));
    shown = Math.max(1, Math.min(s.shown ?? rows.length, rows.length));
    [...tabs.children].forEach((b, j) => b.classList.toggle('on', j === si));
    let h = '<table class="grid">';
    const row0 = s.row0 || 0;
    const row = (r, n) => {
      let t = `<tr><td class="n">${row0 + n + 1}</td>`;
      for (let k = 0; k < width; k++) t += `<td tabindex="-1">${esc(r[k] ?? '')}</td>`;
      return t + '</tr>';
    };
    rows.slice(0, shown).forEach((r, n) => { h += row(r, n); });
    h += '</table>';
    const more = s.shown != null ? Math.max(0, rows.length - s.shown) : s.more;
    if (more) h += `<p class="more">… ${more} satır daha gösterilmedi</p>`;
    if (focusedView() === surface) hits = [];
    const hadFocus = body.contains(document.activeElement);
    body.innerHTML = h;
    table = body.querySelector('table.grid');
    enableColumnResize(table, key ? `${key}#${si}` : '');
    painted = [];
    clampSelection();
    paintFills();
    paint();
    if (hadFocus) focusCell();
    if (focusedView() === surface) refind();
  };

  // Satır numarasına tıkla: satırın tamamını seç (sürükleyerek birden çok satır).
  body.addEventListener('mousedown', ev => {
    if (ev.button !== 0) return;
    const td = ev.target.closest?.('td.n');
    if (!td || !table?.contains(td)) return;
    if (edit) commit();
    selectRows(td.parentElement.rowIndex, ev.shiftKey);
    const drag = e => {
      if (!(e.buttons & 1)) return stop();
      const over = e.target.closest?.('td.n');
      if (!over || !table?.contains(over)) return;
      const r = over.parentElement.rowIndex;
      if (r !== cur.r) { cur.r = Math.max(0, Math.min(r, shown - 1)); paint(); }
    };
    const stop = () => { body.removeEventListener('mouseover', drag); removeEventListener('mouseup', stop, true); };
    body.addEventListener('mouseover', drag);
    addEventListener('mouseup', stop, true);
  });

  body.addEventListener('mousedown', ev => {
    if (ev.button !== 0) return;
    const td = ev.target.closest?.('td');
    if (!td || td.classList.contains('n') || ev.target.closest('.col-grip')) return;
    if (edit && edit.td === td) return;
    if (edit) commit();
    select(td.parentElement.rowIndex, td.cellIndex - 1, ev.shiftKey);
    if (!editable) return;                 // salt okunurda tarayıcının metin seçimi çalışsın
    const drag = e => {
      if (!(e.buttons & 1)) return stop();
      const over = e.target.closest?.('td');
      if (!over || over.classList.contains('n') || !table?.contains(over)) return;
      const r = over.parentElement.rowIndex, k = over.cellIndex - 1;
      if (r !== cur.r || k !== cur.k) select(r, k, true, false);
    };
    const stop = () => { body.removeEventListener('mouseover', drag); removeEventListener('mouseup', stop, true); };
    body.addEventListener('mouseover', drag);
    addEventListener('mouseup', stop, true);
  });

  body.addEventListener('dblclick', ev => {
    const td = ev.target.closest?.('td');
    if (!td || td.classList.contains('n') || ev.target.closest('.col-grip')) return;
    select(td.parentElement.rowIndex, td.cellIndex - 1);
    editCell();
  });

  body.addEventListener('input', ev => {
    const td = ev.target.closest?.('td');
    if (!td || !edit || edit.td !== td) return;
    writeCell(edit.r, edit.k, textOf(td));
  });

  body.addEventListener('focusout', ev => {
    if (edit && ev.target === edit.td) commit();
  });

  const pasteGrid = text => {
    if (!text) return;
    const grid = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(line => line.split('\t'));
    const r0 = cur.r, k0 = cur.k;
    grid.forEach((line, dr) => line.forEach((v, dk) => put(r0 + dr, k0 + dk, v)));
    onEdit?.();
    anchor = { r: r0, k: k0 };
    render(si);
    select(r0 + grid.length - 1, k0 + Math.max(...grid.map(l => l.length)) - 1, true);
  };
  let pasteWait = 0;
  const onDocPaste = ev => {
    if (!body.isConnected) { document.removeEventListener('paste', onDocPaste, true); return; }
    if (!editable || edit || !body.contains(document.activeElement)) return;
    clearTimeout(pasteWait);
    pasteWait = 0;
    ev.preventDefault();
    ev.stopPropagation();
    pasteGrid(ev.clipboardData?.getData('text/plain'));
  };
  if (editable) document.addEventListener('paste', onDocPaste, true);

  body.addEventListener('contextmenu', ev => {
    const td = ev.target.closest?.('td');
    ev.preventDefault();
    ev.stopPropagation();
    if (!td || !table?.contains(td)) return;
    const r = td.parentElement.rowIndex;
    if (td.classList.contains('n')) {
      if (edit) commit();
      selectRows(r);
    } else {
      const k = td.cellIndex - 1;
      const g = region();
      if (r < g.r1 || r > g.r2 || k < g.k1 || k > g.k2) select(r, k);
      commit();
    }
    sheetMenuApply = act => {
      if (!body.isConnected) return;
      if (act.startsWith('fill:')) { applyFill(act.slice(5)); return; }
      if (!editable) return;
      const { r1, r2, k1, k2 } = region();
      rows = sheets[si].rows;
      const pad = () => rows.forEach(x => { while (x.length < width) x.push(''); });
      if (act === 'rowadd') {
        pad();
        rows.splice(r1, 0, Array(width).fill(''));
      } else if (act === 'rowdel') {
        const keep = rows.length - (r2 - r1 + 1);
        rows.splice(r1, r2 - r1 + 1);
        if (!rows.length || keep < 1) rows.push(Array(width).fill(''));
      } else if (act === 'coladd') {
        pad();
        rows.forEach(x => x.splice(k1, 0, ''));
        if (key) colWidths.delete(`${key}#${si}`);
      } else if (act === 'coldel') {
        if (width - (k2 - k1 + 1) < 1) return;
        rows.forEach(x => x.splice(k1, k2 - k1 + 1));
        if (key) colWidths.delete(`${key}#${si}`);
      } else return;
      onEdit?.();
      render(si);
      select(r1, k1);
    };
    const range = region();
    const rangeRows = range.r2 - range.r1 + 1;
    const rangeCols = range.k2 - range.k1 + 1;
    const fillItem = { palette: true, current: commonFill() };
    if (!editable) {
      openSheetMenu(ev.clientX, ev.clientY, [fillItem]);
      return;
    }
    openSheetMenu(ev.clientX, ev.clientY, [
      fillItem,
      { sep: true },
      { act: 'rowadd', label: 'Üstüne satır ekle' },
      { act: 'rowdel', label: rangeRows > 1 ? `${rangeRows} satırı sil` : 'Satırı sil', disabled: rows.length <= 1 },
      { sep: true },
      { act: 'coladd', label: 'Soluna sütun ekle' },
      { act: 'coldel', label: rangeCols > 1 ? `${rangeCols} sütunu sil` : 'Sütunu sil', disabled: width <= 1 },
    ]);
  });

  body.addEventListener('keydown', ev => {
    if (ev.isComposing) return;
    const td = ev.target.closest?.('td');
    if (!td || td.classList.contains('n')) return;
    const ctrl = ev.ctrlKey || ev.metaKey;
    if (edit) {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(); move(ev.shiftKey ? -1 : 1, 0, false, true); }
      else if (ev.key === 'Tab') { ev.preventDefault(); commit(); tab(ev.shiftKey ? -1 : 1, true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); commit(true); }
      return;
    }
    if (ctrl) {
      const k = ev.key.toLowerCase();
      const g0 = region();
      const native = !getSelection().isCollapsed && String(getSelection()) && g0.r1 === g0.r2 && g0.k1 === g0.k2;
      if (k === 'c' && native) return;      // fareyle seçilen metin: tarayıcı kopyalasın
      if (k === 'v' && editable) {
        // WebKit paste olayı göndermezse panodan oku
        clearTimeout(pasteWait);
        pasteWait = setTimeout(() => {
          pasteWait = 0;
          navigator.clipboard.readText().then(pasteGrid).catch(() => say('Pano okunamadı'));
        }, 120);
        return;
      }
      if (k === 'c' || k === 'x') {
        ev.preventDefault();
        const g = region();
        copyText(selectionTsv(), `${g.r2 - g.r1 + 1}×${g.k2 - g.k1 + 1} kopyalandı`);
        if (k === 'x') clearSelection();
      } else if (k === 'a') {
        ev.preventDefault();
        anchor = { r: 0, k: 0 };
        select(shown - 1, width - 1, true);
      }
      return;
    }
    const key = ev.key;
    if (key === 'ArrowUp') { ev.preventDefault(); move(-1, 0, ev.shiftKey); }
    else if (key === 'ArrowDown') { ev.preventDefault(); move(1, 0, ev.shiftKey); }
    else if (key === 'ArrowLeft') { ev.preventDefault(); move(0, -1, ev.shiftKey); }
    else if (key === 'ArrowRight') { ev.preventDefault(); move(0, 1, ev.shiftKey); }
    else if (key === 'Home') { ev.preventDefault(); select(cur.r, 0, ev.shiftKey); }
    else if (key === 'End') { ev.preventDefault(); select(cur.r, width - 1, ev.shiftKey); }
    else if (key === 'Enter') { ev.preventDefault(); move(ev.shiftKey ? -1 : 1, 0); }
    else if (key === 'Tab') { ev.preventDefault(); tab(ev.shiftKey ? -1 : 1); }
    else if (key === 'F2') { ev.preventDefault(); editCell(); }
    else if (key === 'Delete' || key === 'Backspace') { ev.preventDefault(); clearSelection(); }
    else if (key === 'Escape') { ev.preventDefault(); select(cur.r, cur.k); }
    else if (editable && key.length === 1 && !ev.altKey) { ev.preventDefault(); editCell(key); }
  });

  sheets.forEach((s, i) => {
    const b = document.createElement('button');
    b.textContent = s.name;
    b.onclick = () => {
      commit();
      anchor = { r: 0, k: 0 };
      cur.r = 0;
      cur.k = 0;
      render(i);
    };
    tabs.append(b);
  });
  if (sheets.length > 1) surface.append(tabs);
  surface.append(body);
  render(0);
  // Aynı dosya başka panelde boyanınca bu görünüm de güncellensin.
  const onFills = ev => {
    if (!body.isConnected) { document.removeEventListener('sheet-fills', onFills); return; }
    if (ev.detail === fillKey()) paintFills();
  };
  document.addEventListener('sheet-fills', onFills);
  // öbür panelde aynı dosya düzenlenince bu görünümü tazele (düzenleme sürerken bekle)
  let refreshTimer = 0;
  return {
    toggleWrap() {
      const wrapped = body.classList.toggle('wrap');
      if (wrapped) wrappedSheets.add(key); else wrappedSheets.delete(key);
      surface.scrollLeft = 0;
      say(`Satır kaydırma ${wrapped ? 'açık' : 'kapalı'} · Alt+Z`);
    },
    refreshSoon() {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(function again() {
        if (!body.isConnected) return;
        if (edit) { refreshTimer = setTimeout(again, 400); return; }
        render(si);
      }, 250);
    },
  };
}

// ---------- csv / xlsx: sütun genişliği ----------
// Başlık satırındaki hücre kenarından sürükleyerek sütun daraltılır/genişletilir.
// İlk sürüklemede ölçülen genişlikler sabitlenir; çift tıklama otomatiğe döndürür.
// Genişlikler oturum boyunca dosya+sayfa bazında hatırlanır.
const colWidths = new Map();

function enableColumnResize(table, key = '') {
  if (!table || table.querySelector('colgroup')) return;
  const head = table.rows[0];
  if (!head || head.cells.length < 2) return;
  const group = document.createElement('colgroup');
  while (group.children.length < head.cells.length) group.append(document.createElement('col'));
  table.prepend(group);

  const remember = () => {
    if (key) colWidths.set(key, [...group.children].map(col => parseFloat(col.style.width) || 0));
  };
  const apply = widths => {
    let total = 0;
    widths.forEach((w, k) => {
      group.children[k].style.width = w + 'px';
      total += w;
    });
    table.style.tableLayout = 'fixed';
    table.style.width = total + 'px';
    table.classList.add('fixed-cols');
  };
  const freeze = () => {
    if (!table.classList.contains('fixed-cols')) apply([...head.cells].map(td => td.getBoundingClientRect().width));
  };
  const saved = key ? colWidths.get(key) : null;
  if (saved && saved.length === head.cells.length) apply(saved);

  [...head.cells].forEach((td, k) => {
    if (k === 0) return;                     // satır numarası sütunu
    const grip = document.createElement('span');
    grip.className = 'col-grip';
    grip.contentEditable = 'false';
    grip.title = 'Sürükle: sütun genişliği · Çift tıkla: otomatik';
    grip.addEventListener('pointerdown', ev => {
      if (table.closest('.sheet-body.wrap')) return;
      if (ev.button !== 0) return;
      ev.preventDefault();
      freeze();
      const col = group.children[k];
      const startX = ev.clientX;
      const startW = parseFloat(col.style.width);
      const startTotal = parseFloat(table.style.width) || table.offsetWidth;
      const scale = table.getBoundingClientRect().width / (table.offsetWidth || 1) || 1;   // CSS zoom
      grip.setPointerCapture(ev.pointerId);
      document.body.classList.add('col-dragging');
      const move = e => {
        const w = Math.round(Math.max(40, startW + (e.clientX - startX) / scale));
        col.style.width = w + 'px';
        table.style.width = Math.round(startTotal + w - startW) + 'px';
        remember();
      };
      const end = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', end);
        grip.removeEventListener('pointercancel', end);
        document.body.classList.remove('col-dragging');
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    });
    grip.addEventListener('dblclick', ev => {
      ev.preventDefault();
      for (const col of group.children) col.style.width = '';
      table.style.tableLayout = '';
      table.style.width = '';
      table.classList.remove('fixed-cols');
      if (key) colWidths.delete(key);
    });
    td.append(grip);
  });
}


// ---------- sürükle-bırak ----------
// Wry, GTK'nın pencere içindeki mantıksal koordinatlarını doğrudan iletir.
function externalTarget({ x, y }) {
  const el = document.elementFromPoint(x, y);
  if (sideEl.contains(el)) {
    const row = el.closest('#tree .row');
    const dir = row ? (row.dataset.dir ? row.dataset.path : dirname(row.dataset.path)) : root;
    return { dir, highlight: treeRows?.get(dir) || vaultDrop };
  }
  const pane = panes.find(p => p.el.contains(el)) ?? focusedPane();
  const note = pane.note;
  const editor = note?.kind === 'md' && note.editing && pane.viewEl.contains(el) ? note.ed : null;
  return { pane, note, editor, dir: note ? dirname(note.path) : targetDir(), highlight: pane.viewEl };
}

let dropHighlight;
T.webview.getCurrentWebview().onDragDropEvent(async ({ payload: p }) => {
  const target = p.position && root ? externalTarget(p.position) : null;
  if (dropHighlight !== target?.highlight) dropHighlight?.classList.remove('drop-target');
  dropHighlight = target?.highlight;
  if (p.type === 'enter' || p.type === 'over') {
    dropHighlight?.classList.add('drop-target');
    return;
  }
  dropHighlight?.classList.remove('drop-target');
  dropHighlight = null;
  if (p.type !== 'drop' || !p.paths?.length || !target) return;
  const { pane, note, editor, dir } = target;
  const vault = root;
  const doc = editor?.state.doc;
  const at = editor?.selectionStart;
  const links = [], failed = [];
  let last, copied = 0;
  try {
    for (const src of p.paths) {
      if (vault !== root) return;
      try {
        const item = await invoke('import_file', { src, dir, attachment: !!editor });
        if (item.dir) openDirs.add(item.path);
        else if (editor) links.push(mdLink(item.path, note.path));
        else last = item.path;
        copied++;
      } catch (e) { failed.push(base(src) + ': ' + e); }
    }
    if (vault !== root) return;
    if (copied && dir !== root) openDirs.add(dir);
    store.set('openDirs', JSON.stringify([...openDirs]));
    await loadTree();
    if (vault !== root) return;
    if (copied) renderTree();
    if (links.length) {
      if (pane.note === note && note.ed === editor && editor.state.doc === doc) {
        focusPane(pane.i);
        replace(editor, at, at, links.join('\n') + '\n');
        editor.refresh();
      } else failed.push('Not değişti. Dosyalar ekler klasörüne kopyalandı, bağlantı eklenmedi.');
    } else if (last && pane && pane.note === note && (!ext(last) || KIND[ext(last)])) {
      focusPane(pane.i);
      await openInPane(pane, last);
    } else if (last && ext(last) && !KIND[ext(last)]) say('Kopyalandı (bu tür dosya listede gösterilmiyor)');
    else if (copied) say(copied + ' öğe kopyalandı');
    if (failed.length) say(failed.join(' · '), 0);
  } catch (e) { say(String(e), 0); }
}).catch(e => say('Sürükle-bırak başlatılamadı: ' + e, 0));


// ---------- Ctrl+F: açık dosyada arama ----------
const findEl = $('#find'), qEl = $('#q'), qnEl = $('#qn');
let hits = [];      // [{ el }] — el: işaretlenen <mark> ya da pdf kutusu
let hitIdx = -1;
let curEl = null;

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
  setReplaceShown(false);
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
  else if (note.kind === 'video') { clearHits(); found = []; }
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
  r1El.disabled = raEl.disabled = !ta;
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
    acceptNode: n => n.parentElement?.closest('script,style,textarea,.tabs,td.n,.more,.col-grip')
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

// ---------- Ctrl+H: değiştir (düzenlenen md / txt notunda) ----------
const repEl = $('#rep'), rqEl = $('#rq'), r1El = $('#r1'), raEl = $('#ra'), qrEl = $('#qr');

function setReplaceShown(on) {
  repEl.hidden = !on;
  qrEl.setAttribute('aria-pressed', String(on));
}

async function openReplace() {
  const note = focusedNote();
  if (!note) return;
  if (note.kind === 'md' && !note.editing) await toggleMode(note, focusedView());
  if (!edOf()) { openFind(); return say('Değiştirme yalnız notlarda (md / txt) çalışır'); }
  openFind();
  setReplaceShown(true);
  // aranacak metin zaten varsa (seçimden de gelmiş olabilir) doğrudan değiştirme kutusuna
  if (qEl.value) { rqEl.focus(); rqEl.select(); }
}

function replaceOne() {
  const ta = edOf();
  if (!ta || !hits.length) return;
  const [a, b] = (hits[hitIdx] || hits[0]).range;
  const text = rqEl.value;
  ta.replaceRange(a, b, text, a + text.length, a + text.length);
  // hemen yeniden ara ve değiştirilenin ardından gelen eşleşmeye geç
  clearTimeout(refindTimer);
  const found = textFind(ta.value, low(qEl.value));
  hits = found;
  const next = found.findIndex(h => h.range[0] >= a + text.length);
  hitIdx = found.length ? (next < 0 ? 0 : next) : -1;
  showHit(true);
}

function replaceAll() {
  const ta = edOf();
  if (!ta || !hits.length) return;
  const text = rqEl.value, n = hits.length;
  // tek işlem: Ctrl+Z hepsini birden geri alır
  ta.view.dispatch({
    changes: hits.map(h => ({ from: h.range[0], to: h.range[1], insert: text })),
    userEvent: 'input.replace.all',
  });
  clearTimeout(refindTimer);
  runFind();
  say(`${n} yer değiştirildi`);
}

qrEl.onclick = () => {
  if (repEl.hidden) openReplace();
  else { setReplaceShown(false); qEl.focus(); }
};
r1El.onclick = replaceOne;
raEl.onclick = replaceAll;
for (const b of [qrEl, r1El, raEl]) b.addEventListener('mousedown', ev => ev.preventDefault());
rqEl.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  if (ev.ctrlKey || ev.metaKey) replaceAll();
  else if (ev.shiftKey) step(-1);
  else replaceOne();
});

// ---------- yakınlaştırma (Ctrl+tekerlek, Ctrl+ +/-/0) ----------
let zoom = +store.get('zoom') || 1;

let zoomFrame = 0;
let saveZoomTimer;
function applyZoom() {
  for (const p of panes) {
    const note = p.note;
    if (!note) continue;
    zoomStyle(note.kind, p.viewEl, note.path);
    if (note.kind === 'pdf') relayoutPdfSoon(note, p.viewEl);
    note.ed?.refresh();
  }
}

// tekerlek dönerken her adımda yeniden çizme; kaydırma oranı ve arama korunur
function relayoutPdfSoon(note, surface) {
  if (!note.sizes) return;                 // yükleniyor: yerleşince güncel yakınlığı kullanır
  clearTimeout(note.zoomTimer);
  note.zoomTimer = setTimeout(() => {
    if (!paneNotes().includes(note)) return;
    const ratio = surface.scrollTop / Math.max(1, surface.scrollHeight);
    const mine = note === focusedNote();
    if (mine) clearHits();
    layoutPdf(note, surface);
    surface.scrollTop = ratio * surface.scrollHeight;
    if (mine) refind(true);
  }, 120);
}

// md/txt: yazı boyutu (--z) ile büyür, imleç/tıklama doğru kalır; pdf kendi çizer; diğerleri CSS zoom
function zoomStyle(kind, surface = focusedView(), path) {
  surface.classList.toggle('table-wrap', path ? wrappedSheets.has(path) : false);
  // Metni tam pikselde tut: 16px * 1,1 = 17,6px gibi kesirli boyutları
  // WebKit bulanık çiziyor. 17,6 → 18px.
  const textPx = Math.max(10, Math.round(16 * zoom));
  surface.style.setProperty('--z', textPx / 16);
  surface.style.zoom = kind === 'pdf' || kind === 'md' || kind === 'txt' || kind === 'video' || zoom === 1 ? '' : zoom;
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
  setSideCollapsed(false);
  setOutlineShown(false);
  setCalendarShown(false);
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

// Sonuçtaki eşleşmeler Rust'tan UTF-16 konumlarıyla gelir.
function markSnippet(text, marks) {
  let out = '', i = 0;
  for (const [a, b] of marks) {
    out += esc(text.slice(i, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>';
    i = b;
  }
  return out + esc(text.slice(i));
}


const relPath = p => p.startsWith(root + '/') ? p.slice(root.length + 1) : p;
const SEARCH_TIP = '<span class="tip"><code>"tam ifade"</code> <code>-hariç</code> <code>yol:klasör</code> <code>/düzenli ifade/</code><br>Birden çok kelime: hepsi aynı dosyada geçmeli.</span>';
let lastGlobal = { q: null, hits: [] };

async function runGlobalSearch() {
  const seq = ++gsSeq;
  const raw = gqEl.value.trim();
  if (!raw) { gresEl.replaceChildren(); ginfoEl.innerHTML = SEARCH_TIP; lastGlobal = { q: null, hits: [] }; return; }
  ginfoEl.textContent = 'Aranıyor…';
  // kaydedilmemiş değişiklikler de bulunsun
  await flush();
  const pq = parseQuery(raw);
  const paths = flat().filter(p => {
    const r = low(relPath(p));
    return pq.paths.every(x => r.includes(x)) && !pq.notPaths.some(x => r.includes(x));
  });
  let res;
  try {
    res = (pq.regex || pq.terms.length)
      ? await invoke('search_all', { paths, terms: pq.terms, not: pq.not, regex: pq.regex })
      : [];
  } catch (e) {
    if (seq === gsSeq) { gresEl.replaceChildren(); ginfoEl.textContent = String(e); }
    return;
  }
  if (seq !== gsSeq) return;
  lastGlobal = { q: pq, hits: res };
  const frag = document.createDocumentFragment();
  let last = null, files = 0;
  for (const h of res) {
    if (h.path !== last) {
      last = h.path; files++;
      const f = document.createElement('div');
      f.className = 'gfile';
      f.dataset.path = h.path;
      const rel = relPath(h.path);
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      f.innerHTML = esc(base(h.path)) + (dir ? ` <small>${esc(dir)}</small>` : '');
      f.title = h.path;
      frag.append(f);
    }
    const r = document.createElement('div');
    r.className = 'ghit';
    r.dataset.path = h.path;
    r.dataset.line = h.line;
    r.dataset.m = h.m;
    r.innerHTML = `<span class="ln">${h.line}</span><span class="tx">${markSnippet(h.text, h.marks)}</span>`;
    frag.append(r);
  }
  gresEl.replaceChildren(frag);
  gresEl.scrollTop = 0;
  if (res.length) ginfoEl.textContent = `${files} dosyada ${res.length}${res.length >= 1000 ? '+' : ''} sonuç`;
  else if (!pq.regex && !pq.terms.length) ginfoEl.innerHTML = 'Aranacak kelime yok.' + SEARCH_TIP;
  else ginfoEl.textContent = 'Sonuç yok';
}

// ---------- tüm dosyalarda değiştir ----------
const grRow = $('#gr-row'), grqEl = $('#grq'), grToggle = $('#gr-toggle');
const REPLACEABLE = new Set(['md', 'markdown', 'txt', '']);

grToggle.onclick = () => {
  grRow.hidden = !grRow.hidden;
  grToggle.setAttribute('aria-pressed', String(!grRow.hidden));
  (grRow.hidden ? gqEl : grqEl).focus();
};

// Bir metindeki eşleşmeleri değiştirir: [yeni metin, sayı]
function replaceText(text, pq, rep) {
  if (pq.regex) {
    let n = 0;
    const out = text.replace(new RegExp(pq.regex, 'giu'), (...m) => {
      n++;
      // $1, $& gibi grupları yerine koy
      return rep.replace(/\$(\$|&|\d{1,2})/g, (all, g) => g === '$' ? '$' : g === '&' ? m[0] : (m[+g] ?? all));
    });
    return [out, n];
  }
  const ranges = textFind(text, low(pq.terms[0]));
  let out = '', i = 0;
  for (const { range: [a, b] } of ranges) { out += text.slice(i, a) + rep; i = b; }
  return [out + text.slice(i), ranges.length];
}

async function replaceInFiles() {
  const pq = lastGlobal.q;
  if (!pq || !lastGlobal.hits.length) return say('Önce değiştirilecek metni ara');
  if (pq.regex ? pq.terms.length : pq.terms.length !== 1) return say('Tüm dosyalarda değiştirme tek kelime, "tam ifade" ya da /düzenli ifade/ ile çalışır', 6000);
  if (lastGlobal.hits.length >= 1000) return say('Sonuç çok fazla (1000+); aramayı daralt', 6000);
  if (pq.regex) { try { new RegExp(pq.regex, 'giu'); } catch (e) { return say('Düzenli ifade: ' + e.message, 6000); } }
  await flush();
  const rep = grqEl.value;
  const files = [...new Set(lastGlobal.hits.map(h => h.path))];
  const skipped = files.filter(p => !REPLACEABLE.has(ext(p)));
  const plan = [];
  let total = 0;
  for (const path of files) {
    if (!REPLACEABLE.has(ext(path))) continue;
    const open = paneNotes().find(n => n.path === path && n.ed);
    let text;
    try { text = open ? open.ed.value : await invoke('read_text', { path }); } catch { continue; }
    const [next, n] = replaceText(text, pq, rep);
    if (n && next !== text) { plan.push({ path, next, n }); total += n; }
  }
  if (!plan.length) return say('Değiştirilecek bir şey bulunamadı');
  const what = pq.regex ? `/${esc(pq.regex)}/` : `“${esc(pq.terms[0])}”`;
  const ok = await confirmBox(`${plan.length} dosyada ${total} ${what} eşleşmesi “${esc(rep)}” ile değiştirilsin mi?`
    + (skipped.length ? `<br><small>${skipped.length} dosya (CSV / HTML) atlanacak.</small>` : '')
    + '<br><small>Açık notlarda Ctrl+Z ile geri alınabilir.</small>', 'Değiştir');
  if (!ok) return;
  const failed = [];
  for (const { path, next } of plan) {
    const open = paneNotes().find(n => n.path === path && n.ed);
    try {
      if (open) {
        // açık notta düzenleyiciden: geri alınabilir, otomatik kayıt yazar
        open.ed.view.dispatch({ changes: { from: 0, to: open.ed.value.length, insert: next }, userEvent: 'input.replace.all' });
      } else {
        await invoke('write_text', { path, content: next });
        for (const p of panes) for (const tab of p.tabs) if (tab.path === path) delete tab.editorState;
      }
    } catch (e) { failed.push(`${base(path)}: ${e}`); }
  }
  await flush();
  say(failed.length ? 'Kaydedilemedi: ' + failed.join(' · ') : `${plan.length} dosyada ${total} yer değiştirildi`, failed.length ? 0 : 4000);
  runGlobalSearch();
}
$('#gr-all').onclick = replaceInFiles;
grqEl.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeGlobalSearch(); }
  else if (ev.key === 'Enter') { ev.preventDefault(); replaceInFiles(); }
});

// Sonuca tıklayınca: dosyayı aç, Ctrl+F'yi aynı kelimeyle doldur, o satırdaki eşleşmeye git.
async function openGlobalHit(path, line, m = '') {
  const raw = m || gqEl.value.trim();
  await openFile(path);
  const note = focusedNote();
  if (note?.path !== path) return;
  clearTimeout(refindTimer);              // dosya açılınca kurulan aramayı biz yapıyoruz
  // önizlemedeki notta satıra gidebilmek için düzenleyiciye geç
  if (line && note.kind === 'md' && !note.editing && note.text != null) await toggleMode(note, focusedView());
  clearTimeout(refindTimer);
  qEl.value = raw;
  findEl.hidden = false;
  await runFind();
  if (!line || !hits.length) return;
  const ta = edOf();
  let k = -1;
  if (ta) {
    let off = 0, n = 1;
    const v = ta.value;
    while (n < line) { const j = v.indexOf('\n', off); if (j < 0) break; off = j + 1; n++; }
    k = hits.findIndex(h => h.range[1] > off);
  } else if (note.kind === 'csv') {
    k = hits.findIndex(h => (h.el.closest('tr')?.rowIndex ?? -1) >= line - 1);
  }
  if (k >= 0) { hitIdx = k; showHit(true); }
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
    if (first) openGlobalHit(first.dataset.path, +first.dataset.line, first.dataset.m);
    else runGlobalSearch();
  }
});
gresEl.addEventListener('click', ev => {
  const r = ev.target.closest('.ghit, .gfile');
  if (!r) return;
  for (const x of gresEl.querySelectorAll('.sel')) x.classList.remove('sel');
  openGlobalHit(r.dataset.path, +r.dataset.line || 0, r.dataset.m || lastGlobal.hits.find(h => h.path === r.dataset.path)?.m);
});

// ---------- ana hat (Ctrl+Shift+O) ----------
const outlineEl = $('#outline'), olistEl = $('#olist'), olTitleEl = $('#ol-title'), outlineBtns = document.querySelectorAll('[data-outline]');
let outlineHeads = [];      // [{ level, text, pos }]
let outlineTimer = 0;


function setOutlineShown(on) {
  outlineEl.hidden = !on;
  for (const b of outlineBtns) b.setAttribute('aria-pressed', String(on));
  store.set('outline', on ? '1' : '0');
  if (on) {
    setCalendarShown(false);
    if (!gsEl.hidden) { ++gsSeq; gsEl.hidden = true; document.body.classList.remove('gsearch'); }
    renderOutline();
  }
}

function toggleOutline() {
  setOutlineShown(outlineEl.hidden);
}

function refreshOutline(delay = 0) {
  if (outlineEl.hidden) return;
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(renderOutline, delay);
}

function renderOutline() {
  if (outlineEl.hidden) return;
  const note = focusedNote();
  olistEl.replaceChildren();
  outlineHeads = [];
  olTitleEl.textContent = note ? base(note.path) : '';
  if (!note || note.kind !== 'md' || note.text == null) {
    olistEl.innerHTML = `<div class="ol-empty">${note ? 'Ana hat yalnız Markdown notlarında var.' : 'Açık not yok.'}</div>`;
    return;
  }
  outlineHeads = headingsOf(note.ed ? note.ed.value : note.text.toString());
  if (!outlineHeads.length) {
    olistEl.innerHTML = '<div class="ol-empty">Bu notta başlık yok.<br>Satırı <b>#</b> ile başlat.</div>';
    return;
  }
  const top = Math.min(...outlineHeads.map(h => h.level));
  const frag = document.createDocumentFragment();
  outlineHeads.forEach((h, i) => {
    const d = document.createElement('div');
    d.className = `ol-item l${h.level - top + 1}`;
    d.style.paddingLeft = `${10 + (h.level - top) * 14}px`;
    d.dataset.i = i;
    d.textContent = h.text;
    d.title = h.text;
    frag.append(d);
  });
  olistEl.append(frag);
  markOutline();
}

// imlecin içinde bulunduğu başlığı vurgula
let markFrame = 0;
function markOutline() {
  if (outlineEl.hidden || markFrame) return;
  markFrame = requestAnimationFrame(() => {
    markFrame = 0;
    const ta = edOf();
    let cur = -1;
    if (ta) { const at = ta.selectionStart; for (let i = 0; i < outlineHeads.length && outlineHeads[i].pos <= at; i++) cur = i; }
    for (const el of olistEl.querySelectorAll('.ol-item.cur')) el.classList.remove('cur');
    const el = olistEl.querySelector(`.ol-item[data-i="${cur}"]`);
    if (el) { el.classList.add('cur'); el.scrollIntoView({ block: 'nearest' }); }
  });
}

olistEl.addEventListener('click', ev => {
  const item = ev.target.closest('.ol-item');
  const h = item && outlineHeads[+item.dataset.i];
  const note = focusedNote();
  if (!h || !note) return;
  if (note.ed) {
    note.ed.revealPos(h.pos);
    note.ed.focus();
  } else {
    // önizleme: sıradaki aynı numaralı başlık
    const el = focusedView().querySelectorAll('.mdprev :is(h1, h2, h3, h4, h5, h6)')[+item.dataset.i];
    el?.scrollIntoView({ block: 'start' });
  }
});
outlineBtns.forEach((b, i) => { b.onclick = () => { focusPane(i); toggleOutline(); }; });
$('#ol-close').onclick = () => setOutlineShown(false);

function toggleFoldAll() {
  const ta = edOf();
  if (!ta || focusedNote()?.kind !== 'md') return say('Katlama yalnız Markdown notu düzenlenirken çalışır');
  // en az bir katlı başlık varsa hepsini aç, yoksa hepsini katla
  if (ta.view.dom.querySelector('.cm-fold-closed')) ta.unfoldAll(); else ta.foldAll();
}

// ---------- takvim (Ctrl+Shift+T) ----------
// Planlar kasadaki Takvim.md'de durur. Masaüstü uyarılarını systemd zamanlayıcısı verir (takvim.rs).
const calEl = $('#calendar'), calGridEl = $('#cal-grid'), calListEl = $('#cal-list'), calInEl = $('#cal-in'), calMsgEl = $('#cal-msg'), calBtn = $('#cal-btn');
const calPath = () => root + '/Takvim.md';
let plans = [];
let calDay = dayKey(new Date());     // seçili gün
let calMonth = calDay.slice(0, 7);   // görünen ay
let calEdit = null;                  // düzenlenen plan
let calGone = null;                  // son silinen plan (geri al)
let calTimer = 0, calSeq = 0;

const setupReminders = dir => invoke('calendar_setup', { root: dir })
  .catch(e => say('Takvim uyarıları kurulamadı: ' + e, 0));

function setCalendarShown(on) {
  calEl.hidden = !on;
  document.body.classList.toggle('calendar', on);
  calBtn.setAttribute('aria-pressed', String(on));
  clearInterval(calTimer);
  if (!on) return;
  setOutlineShown(false);
  if (!gsEl.hidden) { ++gsSeq; gsEl.hidden = true; document.body.classList.remove('gsearch'); }
  calTimer = setInterval(renderCalendar, 30000);   // "12 dk" yazıları; yalnız panel açıkken
  calTo(dayKey(new Date()));
  refreshCalendar();
}

function toggleCalendar() {
  const on = calEl.hidden || document.body.classList.contains('noside');
  setSideCollapsed(false);
  setCalendarShown(on);
  if (on) calInEl.focus();
}

// Açık ve kaydedilmemiş olabilir: önce düzenleyicideki metin.
async function calText() {
  const path = calPath();
  const open = paneNotes().find(n => n.path === path && n.ed);
  if (open) return open.ed.value;
  if (!flat().includes(path)) {
    await loadTree();
    if (!flat().includes(path)) return '';
  }
  return invoke('read_text', { path });
}

async function refreshCalendar() {
  if (calEl.hidden || !root) return;
  const seq = ++calSeq;
  let text;
  try { text = await calText(); } catch (e) { if (seq === calSeq) calSay('Takvim okunamadı: ' + e); return; }
  if (seq !== calSeq) return;
  plans = parsePlans(text);
  renderCalendar();
}

function calSay(msg) { calMsgEl.textContent = msg; calMsgEl.hidden = !msg; }

// Değişiklikler sırayla, her seferinde dosyanın güncel hâline uygulanır.
let calQueue = Promise.resolve();
function changeCalendar(fn) {
  const job = calQueue.then(async () => {
    const path = calPath(), dir = root;
    await flush();
    if (failedSaves.has(path)) throw new Error('Takvim.md kaydedilemiyor');
    const text = await calText();
    const next = fn(text);
    const open = paneNotes().find(n => n.path === path && n.ed);
    if (open) {
      open.ed.view.dispatch({ changes: { from: 0, to: open.ed.value.length, insert: next }, userEvent: 'input.calendar' });
      await flush();
      if (failedSaves.has(path)) throw new Error('Takvim.md kaydedilemedi');
    } else {
      await invoke('write_text', { path, content: next });
      for (const note of paneNotes()) if (note.path === path) await syncFromDisk(note);
    }
    if (!text) await loadTree();
    await setupReminders(dir);
    await refreshCalendar();
  });
  calQueue = job.catch(() => {});
  return job;
}

function calTo(day) {
  calDay = day;
  calMonth = day.slice(0, 7);
  calEdit = null;
  calInEl.value = '';
  calSay('');
  renderCalendar();
}

function calShift(d) {
  const [y, m] = calMonth.split('-').map(Number);
  calMonth = dayKey(new Date(y, m - 1 + d, 1)).slice(0, 7);
  renderCalendar();
}

function renderCalendar() {
  if (calEl.hidden) return;
  calToday();
  const [y, m] = calMonth.split('-').map(Number);
  $('#cal-title').textContent = new Date(y, m - 1, 1).toLocaleDateString('tr', { month: 'long', year: 'numeric' });
  const today = dayKey(new Date()), busy = new Set(plans.map(p => p.day));
  calGridEl.innerHTML = ['Pt', 'Sa', 'Ça', 'Pe', 'Cu', 'Ct', 'Pz'].map(d => `<span>${d}</span>`).join('')
    + monthDays(y, m - 1).map(k => {
      const cls = [k.slice(0, 7) !== calMonth && 'out', k === today && 'today', k === calDay && 'sel', busy.has(k) && 'busy'].filter(Boolean).join(' ');
      return `<button data-day="${k}" class="${cls}" aria-pressed="${k === calDay}">${+k.slice(8)}</button>`;
    }).join('');
  renderPlans();
}

const planRow = (p, now, withDay) => {
  const left = untilPlan(p, now);
  const day = withDay ? keyDate(p.day).toLocaleDateString('tr', { day: 'numeric', month: 'short' }) + ' ' : '';
  return `<div class="cal-plan${left ? '' : ' past'}${p.raw === calEdit?.raw ? ' edit' : ''}" data-i="${plans.indexOf(p)}" title="${esc(p.text)}">
    <button class="cal-open"><span class="t">${day}${p.time || (withDay ? '' : 'gün boyu')}</span><span class="x">${esc(p.text)}</span>${left && (withDay || p.time) ? `<small>${left}</small>` : ''}</button>
    ${withDay ? '' : '<button class="cal-del" title="Planı sil" aria-label="Planı sil">×</button>'}</div>`;
};

function renderPlans() {
  if (calEl.hidden) return;
  const now = new Date();
  $('#cal-day').textContent = keyDate(calDay).toLocaleDateString('tr', { day: 'numeric', month: 'long', weekday: 'long' });
  const mine = plans.filter(p => p.day === calDay);
  const next = plans.filter(p => p.day !== calDay && untilPlan(p, now)).slice(0, 5);
  calListEl.innerHTML = (mine.map(p => planRow(p, now, false)).join('') || '<div class="cal-empty">Bu gün için plan yok.</div>')
    + (calGone ? `<button id="cal-undo">Geri al: ${esc(calGone.text)}</button>` : '')
    + (next.length ? '<div class="cal-sub">Yaklaşan</div>' + next.map(p => planRow(p, now, true)).join('') : '');
}

// simgede bugünün günü yazar
const calToday = () => { calBtn.firstElementChild.textContent = new Date().getDate(); };
calToday();
addEventListener('focus', calToday);
calBtn.onclick = toggleCalendar;
$('#cal-prev').onclick = () => calShift(-1);
$('#cal-next').onclick = () => calShift(1);
$('#cal-title').onclick = () => calTo(dayKey(new Date()));
calGridEl.addEventListener('click', ev => {
  const day = ev.target.closest('[data-day]')?.dataset.day;
  if (!day) return;
  // plan düzenlenirken başka güne tıklamak onu o güne taşır (Enter ile kaydedilir)
  if (calEdit) { calDay = day; calMonth = day.slice(0, 7); renderCalendar(); } else calTo(day);
  calInEl.focus();
});
calListEl.addEventListener('click', ev => {
  if (ev.target.closest('#cal-undo')) {
    const p = calGone;
    calGone = null;
    changeCalendar(t => addPlan(t, p)).catch(e => calSay(String(e.message || e)));
    return;
  }
  const p = plans[ev.target.closest('.cal-plan')?.dataset.i];
  if (!p) return;
  if (ev.target.closest('.cal-del')) {
    if (calEdit?.raw === p.raw) { calEdit = null; calInEl.value = ''; }
    changeCalendar(t => {
      const next = removePlan(t, p.raw);
      if (next === null) throw new Error('Plan dosyada bulunamadı');
      calGone = p;
      return next;
    }).catch(e => { calSay(String(e.message || e)); refreshCalendar(); });
    return;
  }
  // tıkla: günü aç, planı kutuda düzenle
  calTo(p.day);
  calEdit = p;
  calInEl.value = (p.time ? p.time + ' ' : '') + p.text;
  renderPlans();
  calInEl.focus();
});
calInEl.addEventListener('input', () => calSay(''));
calInEl.addEventListener('keydown', async ev => {
  if (ev.isComposing) return;
  if (ev.key === 'Escape') {
    ev.preventDefault(); ev.stopPropagation();
    if (calInEl.value || calEdit) calTo(calDay);
    else { setCalendarShown(false); edOf()?.focus(); }
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const value = calInEl.value, old = calEdit;
    try {
      const p = parsePlanInput(value);
      if (!p) return;
      p.day = calDay;
      // kutu hemen boşalsın: hızlı ikinci Enter aynı planı bir daha eklemesin
      calInEl.value = '';
      calEdit = null;
      await changeCalendar(t => {
        const rest = old ? removePlan(t, old.raw) : t;
        if (rest === null) throw new Error('Plan dosyada bulunamadı');
        return addPlan(rest, p);
      });
      calGone = null;
      renderPlans();
    } catch (e) {
      if (!calInEl.value) { calInEl.value = value; calEdit = old; }
      calSay(String(e.message || e));
    }
  }
});

// ---------- komut paleti (Ctrl+Shift+P) ----------
const paletteEl = $('#palette'), pqEl = $('#pq'), plistEl = $('#plist');
const inEditor = () => Boolean(edOf());
const inMd = () => Boolean(edOf()) && focusedNote()?.kind === 'md';
const hasFile = () => Boolean(focusedNote());
const fmtCmd = (name, f, key = '', arg) => ({ group: 'Biçim', name, key, when: inEditor, run: () => FMT[f](edOf(), arg) });
const COMMANDS = [
  { name: 'Yeni not', key: 'Ctrl+N', run: () => newNote() },
  { name: 'Yeni klasör', run: () => newDir() },
  { name: 'Dosya ara', key: 'Ctrl+P', run: () => { setSideCollapsed(false); setCalendarShown(false); filterEl.focus(); filterEl.select(); } },
  { name: 'Bu dosyada ara', key: 'Ctrl+F', when: hasFile, run: openFind },
  { name: 'Bul ve değiştir', key: 'Ctrl+H', when: hasFile, run: openReplace },
  { name: 'Tüm dosyalarda ara', key: 'Ctrl+Shift+F', run: openGlobalSearch },
  { name: 'Tüm dosyalarda değiştir', run: () => { openGlobalSearch(); if (grRow.hidden) grToggle.click(); } },
  { name: 'Ana hat', key: 'Ctrl+Shift+O', run: toggleOutline },
  { name: 'Takvim', key: 'Ctrl+Shift+T', run: toggleCalendar },
  { name: 'Düzenle / önizle', key: 'Ctrl+E', when: () => focusedNote()?.kind === 'md', run: () => toggleMode() },
  { name: 'Kenar çubuğunu aç / kapat', key: 'Ctrl+\\', run: () => setSideCollapsed(!document.body.classList.contains('noside')) },
  { group: 'Katlama', name: 'Bu başlığı katla / aç', when: inMd, run: () => edOf().toggleFold() },
  { group: 'Katlama', name: 'Tüm başlıkları katla', when: inMd, run: () => edOf().foldAll() },
  { group: 'Katlama', name: 'Tüm başlıkları aç', when: inMd, run: () => edOf().unfoldAll() },
  fmtCmd('Kalın', 'bold', 'Ctrl+B'),
  fmtCmd('İtalik', 'italic', 'Ctrl+I'),
  fmtCmd('Üstü çizili', 'strike', 'Ctrl+Shift+S'),
  fmtCmd('Sarı vurgu', 'highlight', 'Ctrl+Shift+H'),
  fmtCmd('Yeşil vurgu', 'highlight', '', 'g'),
  fmtCmd('Kırmızı vurgu', 'highlight', '', 'r'),
  fmtCmd('Satır içi kod', 'code', 'Ctrl+`'),
  fmtCmd('Başlık', 'heading', 'Ctrl+Shift+B'),
  fmtCmd('Madde listesi', 'ul', 'Ctrl+Shift+8'),
  fmtCmd('Numaralı liste', 'ol', 'Ctrl+Shift+7'),
  fmtCmd('Görev listesi', 'task', 'Ctrl+Shift+9'),
  fmtCmd('Alıntı', 'quote'),
  fmtCmd('Not kutusu', 'callout'),
  fmtCmd('Kod bloğu', 'codeblock', 'Ctrl+Shift+K'),
  fmtCmd('Bağlantı', 'link', 'Ctrl+K'),
  fmtCmd('Tablo', 'table'),
  fmtCmd('Ayırıcı çizgi', 'hr'),
  { group: 'Görünüm', name: 'Tek panel', run: () => setLayout('single') },
  { group: 'Görünüm', name: 'Yan yana böl', run: () => setLayout('side') },
  { group: 'Görünüm', name: 'Alt alta böl', run: () => setLayout('stack') },
  { group: 'Görünüm', name: '2×2 görünüm', run: () => setLayout('quad') },
  { group: 'Görünüm', name: 'Yakınlaştır', key: 'Ctrl++', run: () => setZoom(zoom * 1.1) },
  { group: 'Görünüm', name: 'Uzaklaştır', key: 'Ctrl+-', run: () => setZoom(zoom / 1.1) },
  { group: 'Görünüm', name: 'Yakınlığı sıfırla', key: 'Ctrl+0', run: () => setZoom(1) },
  { group: 'Sekme', name: 'Sekmeyi kapat', key: 'Ctrl+W', when: hasFile, run: () => closePaneTab(focusedPane(), focusedPane().active) },
  { group: 'Sekme', name: 'Sonraki sekme', key: 'Ctrl+Tab', run: () => cycleTab(1) },
  { group: 'Sekme', name: 'Önceki sekme', key: 'Ctrl+Shift+Tab', run: () => cycleTab(-1) },
  { group: 'Dosya', name: 'Yeniden adlandır', key: 'F2', when: hasFile, run: () => renameSelected(focusedNote().path) },
  { group: 'Dosya', name: 'Sil (çöp kutusuna)', when: hasFile, run: () => trashSelected(focusedNote().path) },
  { group: 'Dosya', name: 'Yolu kopyala', when: hasFile, run: () => copyText(focusedNote().path, 'Yol kopyalandı') },
  { group: 'Dosya', name: 'Silineni geri al', run: () => undoTrash(false) },
  { group: 'Dosya', name: 'Not klasörünü değiştir', run: () => $('#vault').click() },
];
const recentCmds = JSON.parse(store.get('recentCmds') || '[]');
let paletteItems = [], paletteSel = 0, paletteBack = null;

function openPalette() {
  hideFmt();
  paletteBack = document.activeElement;
  paletteEl.hidden = false;
  pqEl.value = '';
  renderPalette();
  pqEl.focus();
}

function closePalette(restore = true) {
  paletteEl.hidden = true;
  if (restore && paletteBack?.isConnected) paletteBack.focus();
}

function renderPalette() {
  const words = low(pqEl.value).split(/\s+/).filter(Boolean);
  const label = c => (c.group ? c.group + ': ' : '') + c.name;
  paletteItems = COMMANDS.filter(c => (!c.when || c.when()) && words.every(w => low(label(c)).includes(w)));
  // son kullanılanlar üstte
  const rank = c => { const i = recentCmds.indexOf(label(c)); return i < 0 ? 99 : i; };
  if (!words.length) paletteItems.sort((a, b) => rank(a) - rank(b));
  paletteSel = 0;
  plistEl.replaceChildren(...paletteItems.map((c, i) => {
    const d = document.createElement('div');
    d.className = 'pitem' + (i === 0 ? ' sel' : '');
    d.dataset.i = i;
    d.setAttribute('role', 'option');
    let name = esc(c.name);
    for (const w of words) {
      const at = low(c.name).indexOf(w);
      if (at >= 0) { name = esc(c.name.slice(0, at)) + '<mark>' + esc(c.name.slice(at, at + w.length)) + '</mark>' + esc(c.name.slice(at + w.length)); break; }
    }
    d.innerHTML = `<span class="pn">${c.group ? `<small>${esc(c.group)}</small>` : ''}${name}</span>${c.key ? `<kbd>${esc(c.key)}</kbd>` : ''}`;
    return d;
  }));
  if (!paletteItems.length) plistEl.innerHTML = '<div class="pempty">Komut yok</div>';
}

function movePalette(d) {
  if (!paletteItems.length) return;
  plistEl.children[paletteSel]?.classList.remove('sel');
  paletteSel = (paletteSel + d + paletteItems.length) % paletteItems.length;
  const el = plistEl.children[paletteSel];
  el.classList.add('sel');
  el.scrollIntoView({ block: 'nearest' });
}

function runPalette(i = paletteSel) {
  const c = paletteItems[i];
  if (!c) return;
  const name = (c.group ? c.group + ': ' : '') + c.name;
  recentCmds.splice(0, recentCmds.length, name, ...recentCmds.filter(x => x !== name).slice(0, 9));
  store.set('recentCmds', JSON.stringify(recentCmds));
  closePalette();
  Promise.resolve().then(c.run).catch(e => say(String(e), 0));
}

pqEl.addEventListener('input', renderPalette);
pqEl.addEventListener('keydown', ev => {
  if (ev.key === 'ArrowDown') { ev.preventDefault(); movePalette(1); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); movePalette(-1); }
  else if (ev.key === 'Enter') { ev.preventDefault(); runPalette(); }
  else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closePalette(); }
});
pqEl.addEventListener('blur', () => setTimeout(() => { if (!paletteEl.contains(document.activeElement)) closePalette(false); }, 0));
plistEl.addEventListener('mousedown', ev => ev.preventDefault());
plistEl.addEventListener('click', ev => { const it = ev.target.closest('.pitem'); if (it) runPalette(+it.dataset.i); });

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

// ---------- kenar çubuğunu daralt / aç ----------
const collapseSideEl = $('#collapse-side'), openSideEl = $('#open-side');
function setSideCollapsed(collapsed) {
  document.body.classList.toggle('noside', Boolean(collapsed));
  store.set('sideCollapsed', collapsed ? '1' : '0');
  edOf()?.refresh();
}
collapseSideEl.onclick = () => setSideCollapsed(true);
openSideEl.onclick = () => setSideCollapsed(false);
setSideCollapsed(store.get('sideCollapsed') === '1');

// Alt+Z: CSV, çalışma sayfaları ve not içindeki tablolar.
document.addEventListener('keydown', ev => {
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.isComposing
      || !(ev.code === 'KeyZ' || ev.key.toLowerCase() === 'z')) return;
  const surface = focusedView();
  const note = focusedNote();
  if (!note || !surface.querySelector('table')) return;
  if (ev.target.closest?.('input, textarea, [contenteditable]') && !surface.contains(ev.target)) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (ev.repeat) return;
  if (note.sheetView) note.sheetView.toggleWrap();
  else {
    const wrapped = surface.classList.toggle('table-wrap');
    if (wrapped) wrappedSheets.add(note.path); else wrappedSheets.delete(note.path);
    surface.scrollLeft = 0;
    note.ed?.refresh();
    say(`Satır kaydırma ${wrapped ? 'açık' : 'kapalı'} · Alt+Z`);
  }
}, true);

// ---------- kısayollar ----------
document.addEventListener('keydown', ev => {
  const mod = ev.ctrlKey || ev.metaKey;
  const k = ev.key.toLowerCase();
  const typing = ev.target.tagName === 'TEXTAREA' || ev.target.tagName === 'INPUT' || ev.target.isContentEditable;
  if (mod && ev.shiftKey && k === 'f') { ev.preventDefault(); openGlobalSearch(); }
  else if (mod && ev.shiftKey && k === 'p') { ev.preventDefault(); if (paletteEl.hidden) openPalette(); else closePalette(); }
  else if (mod && ev.shiftKey && k === 'o') { ev.preventDefault(); toggleOutline(); }
  else if (mod && ev.shiftKey && k === 't') { ev.preventDefault(); toggleCalendar(); }
  else if (mod && !ev.shiftKey && k === 'h' && !ev.defaultPrevented) { ev.preventDefault(); openReplace(); }
  else if (mod && k === 'f' && !ev.defaultPrevented) { ev.preventDefault(); openFind(); }
  else if (ev.key === 'Escape' && !fmtEl.hidden) hideFmt();
  else if (ev.key === 'Escape' && !findEl.hidden && !ev.defaultPrevented) closeFind();
  else if (mod && k === 'n') { ev.preventDefault(); newNote().catch(e => say(String(e), 0)); }
  else if (mod && k === 'e') { ev.preventDefault(); toggleMode(); }
  else if (mod && (k === 'p' || k === 'o')) { ev.preventDefault(); setSideCollapsed(false); setCalendarShown(false); filterEl.focus(); filterEl.select(); }
  else if (mod && ev.key === '\\') { ev.preventDefault(); setSideCollapsed(!document.body.classList.contains('noside')); }
  else if (mod && k === 's') { ev.preventDefault(); flush(); }
  else if (mod && k === 'c' && !typing && !ev.target.closest?.('#workspace') && !String(getSelection())) { ev.preventDefault(); copyEntry(); }
  else if (mod && k === 'v' && !typing && !ev.target.closest?.('#workspace')) { ev.preventDefault(); pasteEntry(); }
  else if (mod && k === 'z' && !ev.shiftKey && !typing && !ev.target.isContentEditable && !ev.target.closest?.('.cm-editor') && !ev.target.closest?.('.sheet-body')) { ev.preventDefault(); undoTrash(true); }
  else if (mod && k === 'w') { ev.preventDefault(); closePaneTab(focusedPane(), focusedPane().active); }
  else if (mod && (k === '+' || k === '=')) { ev.preventDefault(); setZoom(zoom * 1.1); }
  else if (mod && k === '-') { ev.preventDefault(); setZoom(zoom / 1.1); }
  else if (mod && k === '0') { ev.preventDefault(); setZoom(1); }
  else if (mod && (ev.key === 'Tab' || ev.key === 'PageDown' || ev.key === 'PageUp')) {
    ev.preventDefault();
    const direction = ev.key === 'PageUp' || (ev.key === 'Tab' && ev.shiftKey) ? -1 : 1;
    cycleTab(direction);
  }
  // F2, düzenleyici odaktayken de seçili dosyayı yeniden adlandırır; yalnız
  // gerçek form alanlarında (arama, ad sorma) devre dışı kalır.
  else if (!ev.defaultPrevented && ev.key === 'F2' && !ev.target.closest?.('input, textarea, select')) renameSelected(selected || focusedNote()?.path);
  else if (!typing && !ev.defaultPrevented && ev.key === 'Delete') trashSelected();
});

window.addEventListener('blur', flush);
T.window.getCurrentWindow().onCloseRequested(async ev => {
  await flush();
  for (const [path, text] of [...failedSaves]) {
    try { await invoke('write_text', { path, content: text.toString() }); failedSaves.delete(path); } catch {}
  }
  if (!failedSaves.size) return;
  const names = [...failedSaves.keys()].map(p => `<b>${esc(base(p))}</b>`).join(', ');
  const quit = await confirmBox(`${names} kaydedilemedi. Değişiklikler kaybolacak; yine de kapatılsın mı?`, 'Kapat');
  if (!quit) ev.preventDefault();
});

// ---------- başlangıç ----------
(async () => {
  const savedPanes = JSON.parse(store.get('paneTabs') || 'null');
  const legacy = JSON.parse(store.get('tabs') || 'null');
  const saved = savedPanes || (legacy?.paths?.length ? [legacy] : []);
  const savedLayout = store.get('layout') || 'single';   // setRoot 'single' yazar: önce oku
  if (!root) root = await invoke('default_vault');
  try { await setRoot(root); }
  catch (e) {
    const missing = root;
    await setRoot(await invoke('default_vault'));
    say(`Not klasörü açılamadı (${missing}); varsayılan klasöre dönüldü. ${e}`, 8000);
  }
  const all = new Set(flat());
  for (const p of panes) {
    const s = saved[p.i];
    if (!s) continue;
    const paths = (s.paths || []).filter(path => all.has(path));
    const at = (s.paths || [])[s.active];
    p.tabs = paths.map(path => ({ path }));
    p.active = paths.length ? Math.max(0, paths.indexOf(at)) : -1;
    renderPaneTabs(p);
  }
  setLayout(savedLayout);
  savePaneTabs();
  if (store.get('outline') === '1') setOutlineShown(true);
})();
