// The editing surface: selection, paragraphs, lists, tables, pictures, clipboard, undo, find.

import {
  styleOf, styleSheet, paint, buildPara, buildBlocks, buildTable, buildCell, buildRun, emptyPara,
  toBlocks, toHex, grid, columns, setColumns, imageData, imageUrl, forgetImages,
} from './convert.js';

const $ = id => document.getElementById(id);
export const ed = $('editor');
const sheet = $('sheet');

export const on = { change() {}, select() {}, message() {}, openFile() {}, link() {} };

// ------------------------------------------------------------------ selection

export function range() {
  const s = getSelection();
  if (!s.rangeCount) return null;
  const r = s.getRangeAt(0);
  return ed.contains(r.commonAncestorContainer) ? r : null;
}
function select(r) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
function caret(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  select(r);
}
const caretStart = p => { const r = document.createRange(); r.selectNodeContents(p); r.collapse(true); select(r); };
function caretEnd(p) {
  const last = p.lastChild;
  if (last?.nodeName === 'BR') caret(p, p.childNodes.length - 1);
  else { const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); select(r); }
}

const elementOf = n => n?.nodeType === 1 ? n : n?.parentElement;
export const paraOf = n => { const p = elementOf(n)?.closest('p'); return p && ed.contains(p) ? p : null; };
export const cellOf = n => { const c = elementOf(n)?.closest('td'); return c && ed.contains(c) ? c : null; };

let saved = null;
/** Remember the selection while a menu or dialog has the keyboard. */
export function keepSelection() { const r = range(); if (r) saved = r.cloneRange(); }
export function focus() {
  const back = saved;
  if (document.activeElement !== ed) ed.focus({ preventScroll: true });
  if (back && ed.contains(back.commonAncestorContainer)) select(back);
  saved = null;
  if (!range()) { const p = ed.querySelector('p'); if (p) caretStart(p); }
  // Every command passes through here: what was typed before it is its own undo step.
  if (history.timer) commit();
}
ed.addEventListener('blur', keepSelection);
ed.addEventListener('focus', () => { saved = null; });

export function selectedParas() {
  const r = range();
  if (!r) return [];
  const one = paraOf(r.commonAncestorContainer);
  if (one) return [one];
  const list = [...ed.querySelectorAll('p')].filter(p => r.intersectsNode(p));
  // A triple click reaches into the start of the next paragraph; don't count that one.
  if (list.length > 1 && r.endOffset === 0 && atEdge(list.at(-1), r.endContainer, r.endOffset, true)) list.pop();
  return list;
}

/** Is this point at the very start (or end) of the paragraph? */
function atEdge(p, node, offset, start) {
  const r = document.createRange();
  r.selectNodeContents(p);
  if (start) r.setEnd(node, offset); else r.setStart(node, offset);
  if (r.toString().replace(/​/g, '')) return false;
  const rest = r.cloneContents();
  if (rest.querySelector('img')) return false;
  const brs = rest.querySelectorAll('br').length;
  return start ? !brs : brs <= (p.lastChild && lastLeaf(p).nodeName === 'BR' ? 1 : 0);
}
const lastLeaf = n => { while (n.lastChild) n = n.lastChild; return n; };

// ------------------------------------------------------------------ undo

const history = { items: [], at: -1, timer: 0 };
let composing = false;

const pathOf = (n, o) => { const p = [o]; while (n !== ed) { p.unshift([...n.parentNode.childNodes].indexOf(n)); n = n.parentNode; } return p; };
function resolve(path) {
  let n = ed;
  for (const i of path.slice(0, -1)) n = n.childNodes[i] || n;
  return [n, Math.min(path.at(-1), n.nodeType === 3 ? n.length : n.childNodes.length)];
}
const snapshot = () => {
  const r = range();
  return { html: ed.innerHTML, sel: r && [pathOf(r.startContainer, r.startOffset), pathOf(r.endContainer, r.endOffset)] };
};

export function commit() {
  clearTimeout(history.timer);
  history.timer = 0;
  renumber(); // list numbers are part of the snapshot
  const s = snapshot(), cur = history.items[history.at];
  if (cur && cur.html === s.html) { cur.sel = s.sel || cur.sel; return; }
  history.items.length = history.at + 1;
  history.items.push(s);
  let size = 0, keep = 0;
  for (let i = history.items.length - 1; i >= 0 && keep < 300 && size < 6e7; i--, keep++) size += history.items[i].html.length;
  history.items.splice(0, history.items.length - Math.max(2, keep));
  history.at = history.items.length - 1;
}
export const canUndo = () => history.at > 0 || history.timer > 0;
export const canRedo = () => history.at < history.items.length - 1;

function step(by) {
  if (composing) return;
  commit();
  const s = history.items[history.at + by];
  if (!s) return;
  const sel = s.sel;
  history.at += by;
  hideImage();
  ed.innerHTML = s.html;
  ed.focus({ preventScroll: true });
  if (sel) { const r = document.createRange(); r.setStart(...resolve(sel[0])); r.setEnd(...resolve(sel[1])); select(r); }
  reveal();
  refresh();
  on.change();
}
export const undo = () => step(-1);
export const redo = () => step(1);

/** Call after every edit made by our own code. */
export function changed() {
  normalize();
  commit();
  refresh();
  on.change();
  on.select();
}

// ------------------------------------------------------------------ keeping the DOM tidy

function normalize() {
  for (const box of [ed, ...ed.querySelectorAll('td')]) {
    let stray = null;
    for (const n of [...box.childNodes]) {
      const tag = n.nodeName;
      if (tag === 'P' || tag === 'TABLE') { stray = null; continue; }
      if (tag === 'DIV') {
        const p = emptyPara();
        p.replaceChildren(...n.childNodes);
        n.replaceWith(p);
        stray = null;
        continue;
      }
      if (!stray) { stray = emptyPara(); stray.replaceChildren(); n.before(stray); }
      stray.append(n);
    }
    if (box.lastElementChild?.tagName !== 'P') box.append(emptyPara());
  }
  for (const p of ed.querySelectorAll('p')) {
    if (!p.dataset.s) { p.dataset.s = 'normal'; paint(p); }
    if (!p.firstChild || (!p.textContent && !p.querySelector('br,img'))) lastElement(p).append(document.createElement('br'));
  }
}
const lastElement = n => { while (n.lastElementChild && n.lastElementChild.nodeName !== 'BR') n = n.lastElementChild; return n; };

const BULLETS = ['•', '◦', '▪'];
const FORMATS = ['decimal', 'lowerLetter', 'lowerRoman'];
function ordinal(n, fmt) {
  if (/Letter$/.test(fmt)) {
    const s = String.fromCharCode(97 + (n - 1) % 26).repeat(Math.ceil(n / 26));
    return fmt[0] === 'u' ? s.toUpperCase() : s;
  }
  if (/Roman$/.test(fmt)) {
    let s = '';
    for (const [v, t] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']])
      while (n >= v) { s += t; n -= v; }
    return fmt[0] === 'u' ? s.toUpperCase() : s;
  }
  return String(n);
}
function renumber() {
  const lists = new Map();
  for (const p of ed.querySelectorAll('p[data-list]')) {
    const d = p.dataset, l = +d.lvl || 0;
    let mark;
    if (d.list === 'bullet') mark = BULLETS[l % 3];
    else {
      let c = lists.get(d.lid);
      if (!c) lists.set(d.lid, c = Array(9).fill(0));
      if (!c[l] && l === 0 && d.start !== undefined) c[l] = +d.start - 1;
      c[l]++;
      c.fill(0, l + 1);
      mark = ordinal(c[l], d.fmt || FORMATS[l % 3]) + '.';
    }
    if (d.mark !== mark) d.mark = mark;
  }
}

// ------------------------------------------------------------------ pages

export const doc = { page: {}, header: '', footer: '', pageNumbers: false };
export let pageCount = 1;
const PX = 96 / 72;
const GAP = 22; // points between pages on screen
let queued = false;

export const contentWidth = () => doc.page.w - doc.page.left - doc.page.right;
const contentHeight = () => doc.page.h - doc.page.top - doc.page.bottom;
/** Screen pixels per point. */
const scale = () => sheet.getBoundingClientRect().width / doc.page.w;

export function refresh() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; renumber(); paginate(); });
}

function paginate() {
  const h = ed.getBoundingClientRect().height / scale();
  const n = Math.max(1, Math.round((h + GAP + doc.page.top + doc.page.bottom) / (doc.page.h + GAP)));
  const box = $('pages');
  if (n !== pageCount || box.childElementCount !== n) {
    pageCount = n;
    while (box.childElementCount > n) box.lastElementChild.remove();
    while (box.childElementCount < n) {
      const p = document.createElement('div');
      p.className = 'page';
      p.innerHTML = '<div class="head"></div><div class="foot"><span></span><b></b></div>';
      box.append(p);
    }
    sheet.style.height = n * (doc.page.h + GAP) - GAP + 'pt';
    margins();
  }
  on.select();
}

function margins() {
  [...$('pages').children].forEach((p, i) => {
    p.style.top = i * (doc.page.h + GAP) + 'pt';
    p.querySelector('.head').textContent = doc.header;
    const foot = p.querySelector('.foot');
    foot.classList.toggle('solo', !doc.footer);
    foot.querySelector('span').textContent = doc.footer;
    foot.querySelector('b').textContent = doc.pageNumbers ? i + 1 : '';
  });
}

const cssText = s => '"' + s.replace(/["\\\n\r\f<]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ') + '"';

/** Apply page size, margins, header and footer. */
export function layout() {
  const p = doc.page, v = sheet.style;
  for (const [k, n] of Object.entries({ w: p.w, h: p.h, top: p.top, right: p.right, bottom: p.bottom, left: p.left, gap: GAP })) v.setProperty('--' + k, n + 'pt');
  const font = 'font: 9pt Calibri, sans-serif; color: #555;';
  const number = doc.pageNumbers ? 'content: counter(page);' : '';
  $('print-css').textContent = `@page { size: ${p.w}pt ${p.h}pt; margin: ${p.top}pt ${p.right}pt ${p.bottom}pt ${p.left}pt;
    ${doc.header ? `@top-left { content: ${cssText(doc.header)}; white-space: nowrap; ${font} }` : ''}
    ${doc.footer ? `@bottom-left { content: ${cssText(doc.footer)}; white-space: nowrap; ${font} } @bottom-right { ${number} ${font} }` : `@bottom-center { ${number} ${font} }`} }`;
  pageCount = 0;
  refresh();
}

export function currentPage() {
  const r = caretRect();
  if (!r) return 1;
  const y = (r.top + r.height / 2 - sheet.getBoundingClientRect().top) / scale();
  return Math.min(Math.max(1, pageCount), Math.max(1, Math.floor(y / (doc.page.h + GAP)) + 1));
}

function caretRect() {
  const r = range();
  if (!r) return null;
  const rects = r.getClientRects();
  if (rects.length) return rects[rects.length - 1];
  const el = r.startContainer.nodeType === 1 ? r.startContainer.childNodes[r.startOffset] || r.startContainer : r.startContainer.parentElement;
  return elementOf(el).getBoundingClientRect();
}
function reveal() {
  const r = caretRect(), box = $('scroll').getBoundingClientRect();
  if (!r) return;
  if (r.bottom > box.bottom - 40) $('scroll').scrollTop += r.bottom - box.bottom + 80;
  else if (r.top < box.top + 20) $('scroll').scrollTop -= box.top - r.top + 60;
}

// ------------------------------------------------------------------ typing, splitting and joining

const isPlaceholder = p => p.childNodes.length && !p.textContent && !p.querySelector('img') && p.querySelectorAll('br').length <= 1;
const dropPlaceholder = p => { const l = lastLeaf(p); if (l.nodeName === 'BR') l.remove(); };

/** Delete the selection, joining the paragraphs at both ends. */
function removeSelection() {
  const r = range();
  if (!r || r.collapsed) return;
  const a = paraOf(r.startContainer), b = paraOf(r.endContainer);
  if (a && b && a !== b && a.parentNode === b.parentNode) {
    r.deleteContents();
    if (b.isConnected && b !== a) join(a, b); else caretEnd(a);
  } else if (a && a === b) {
    r.deleteContents();
  } else {
    document.execCommand('delete');
  }
  normalize();
}

function join(a, b) {
  dropPlaceholder(a);
  const at = a.childNodes.length;
  if (isPlaceholder(b)) b.replaceChildren();
  a.append(...b.childNodes);
  b.remove();
  if (!a.textContent && !a.querySelector('img')) { normalize(); caretStart(a); } else caret(a, at);
}

/** Split at the caret and return the new second paragraph. */
function split() {
  removeSelection();
  const r = range(), p = paraOf(r.startContainer);
  if (!p) return null;
  const rest = document.createRange();
  rest.selectNodeContents(p);
  rest.setStart(r.startContainer, r.startOffset);
  const atEnd = atEdge(p, r.startContainer, r.startOffset, false);
  const q = p.cloneNode(false);
  delete q.dataset.pb;
  delete q.dataset.start;
  q.append(rest.extractContents());
  if (atEnd && /^(h\d|title|subtitle)$/.test(p.dataset.s)) {
    q.replaceChildren();
    q.dataset.s = 'normal';
    for (const k of ['before', 'after', 'line', 'linept', 'align', 'left', 'first']) delete q.dataset[k];
  }
  p.after(q);
  paint(q);
  normalize();
  // Keep typing inside the same formatting when the new line is empty.
  const leaf = lastElement(q);
  if (isPlaceholder(q)) caretStart(leaf); else caretStart(q);
  return q;
}

function enter() {
  const r = range(), p = paraOf(r.startContainer);
  if (r.collapsed && p?.dataset.list && isPlaceholder(p)) {
    if (+p.dataset.lvl > 0) { p.dataset.lvl = +p.dataset.lvl - 1; delete p.dataset.fmt; paint(p); } else unlist(p);
  } else split();
  changed();
  reveal();
}

function unlist(p) {
  for (const k of ['list', 'lvl', 'lid', 'fmt', 'start', 'mark']) delete p.dataset[k];
  paint(p);
}

function backspaceAtStart(p) {
  const d = p.dataset, prev = p.previousElementSibling;
  if (d.list) unlist(p);
  else if (d.pb) delete d.pb;
  else if (+d.left > 0 || +d.first) { delete d.left; delete d.first; paint(p); }
  else if (prev?.tagName === 'P') { if (isPlaceholder(prev)) { prev.remove(); caretStart(p); } else join(prev, p); }
  else if (prev?.tagName === 'TABLE') {
    const last = [...prev.querySelectorAll('td')].at(-1)?.lastElementChild;
    if (isPlaceholder(p) && p.nextElementSibling) p.remove();
    if (last) caretEnd(last);
  } else if (d.s !== 'normal') { d.s = 'normal'; paint(p); }
  else return;
  changed();
}

ed.addEventListener('beforeinput', e => {
  const t = e.inputType;
  if (t === 'historyUndo') { e.preventDefault(); return undo(); }
  if (t === 'historyRedo') { e.preventDefault(); return redo(); }
  if (composing || e.isComposing) return;
  const r = range();
  if (!r) return;
  const a = paraOf(r.startContainer), b = paraOf(r.endContainer);
  const own = () => { e.preventDefault(); if (history.timer) commit(); };
  if (t === 'insertParagraph') { own(); return enter(); }
  if (!r.collapsed && a !== b && (t.startsWith('delete') || t === 'insertText')) {
    own();
    removeSelection();
    if (t === 'insertText' && e.data) document.execCommand('insertText', false, e.data);
    return changed();
  }
  if (r.collapsed && a && t.startsWith('delete')) {
    if (/Backward$/.test(t) && atEdge(a, r.startContainer, r.startOffset, true)) { own(); backspaceAtStart(a); }
    else if (/Forward$/.test(t) && atEdge(a, r.startContainer, r.startOffset, false)) {
      own();
      const next = a.nextElementSibling;
      if (next?.tagName === 'P') {
        if (isPlaceholder(a)) { a.remove(); caretStart(next); } else join(a, next);
        changed();
      }
    }
  }
});

let pendingSize = 0;

ed.addEventListener('input', e => {
  fixSizes();
  if (composing) { on.change(); return; }
  if (e.inputType === 'insertText' && e.data === ' ') autoList();
  normalize();
  if (!history.timer) history.timer = setTimeout(commit, 400);
  refresh();
  on.change();
});
ed.addEventListener('compositionstart', () => { composing = true; });
ed.addEventListener('compositionend', () => { composing = false; normalize(); commit(); refresh(); on.change(); });

/** "* " or "1. " at the start of a paragraph begins a list. */
function autoList() {
  const r = range(), p = r && paraOf(r.startContainer);
  if (!p || p.dataset.list || p.dataset.s !== 'normal') return;
  const before = document.createRange();
  before.selectNodeContents(p);
  before.setEnd(r.startContainer, r.startOffset);
  const m = /^(?:([*\-•])|1[.)])\s$/.exec(before.toString());
  if (!m) return;
  commit(); // so that undo brings the typed characters back
  before.deleteContents();
  setList([p], m[1] ? 'bullet' : 'number');
  normalize();
  caretStart(p);
  changed();
}

document.addEventListener('selectionchange', () => {
  if (range()) { on.select(); if (picked && !keepPicked()) hideImage(); }
});

// ------------------------------------------------------------------ character formatting

function exec(name, value, css = true) {
  document.execCommand('styleWithCSS', false, css);
  document.execCommand(name, false, value);
}

export function format(name, value) {
  focus();
  exec(name, value, !/script$/.test(name));
  changed();
}

// The browser only knows sizes 1-7, so mark text with size 7 and swap in the real one.
export function setSize(pt) {
  focus();
  pendingSize = pt;
  exec('fontSize', 7);
  fixSizes();
  changed();
  if (range()?.collapsed) pendingSize = pt;
}
function fixSizes() {
  if (!pendingSize) return;
  let hit = false;
  for (const s of ed.querySelectorAll('span[style*="xxx-large"], font[size="7"]')) {
    s.removeAttribute('size');
    s.style.fontSize = pendingSize + 'pt';
    hit = true;
  }
  if (hit) pendingSize = 0;
}
for (const t of ['mousedown', 'blur']) ed.addEventListener(t, () => { pendingSize = 0; });

export function clearFormatting() {
  focus();
  exec('removeFormat');
  exec('unlink');
  for (const p of selectedParas()) {
    for (const k of ['align', 'left', 'first', 'before', 'after', 'line', 'linept']) delete p.dataset[k];
    p.dataset.s = 'normal';
    paint(p);
  }
  changed();
}

export function state() {
  const r = range();
  if (!r) return null;
  let el = elementOf(r.startContainer);
  if (!r.collapsed && r.startContainer.nodeType === 3 && r.startOffset === r.startContainer.length) {
    // The selection starts at the seam between two runs; report the one that is really selected.
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    w.currentNode = r.startContainer;
    const n = w.nextNode();
    if (n && r.intersectsNode(n)) el = n.parentElement;
  }
  const p = paraOf(r.startContainer);
  while (/^SU[BP]$/.test(el.nodeName)) el = el.parentElement;
  const cs = getComputedStyle(el);
  const q = n => document.queryCommandState(n);
  return {
    bold: q('bold'), italic: q('italic'), underline: q('underline'), strike: q('strikeThrough'), sub: q('subscript'), sup: q('superscript'),
    font: cs.fontFamily.split(',')[0].replace(/["']/g, ''),
    size: pendingSize || Math.round(parseFloat(cs.fontSize) / PX * 10) / 10,
    color: toHex(cs.color),
    style: p?.dataset.s || 'normal',
    align: p?.dataset.align || 'left',
    list: p?.dataset.list || '',
    line: +(p?.dataset.line || styleOf(p?.dataset.s).line),
    link: el.closest('a')?.getAttribute('href') || '',
    table: !!cellOf(r.startContainer),
  };
}

// ------------------------------------------------------------------ paragraph formatting

function paras(fn) {
  focus();
  const list = selectedParas();
  list.forEach(p => { fn(p); paint(p); });
  changed();
}
export const setStyle = id => paras(p => {
  p.dataset.s = id;
  for (const k of ['before', 'after', 'line', 'linept', 'left', 'first']) delete p.dataset[k];
  // The style decides size and weight now, so leftover run formatting must not fight it.
  for (const s of p.querySelectorAll('span')) { s.style.fontSize = s.style.fontFamily = ''; if (!s.getAttribute('style')) s.removeAttribute('style'); }
});
export const setAlign = a => paras(p => { if (a === 'left') delete p.dataset.align; else p.dataset.align = a; });
export const setLine = v => paras(p => { delete p.dataset.linept; p.dataset.line = v; });
export const setSpace = (k, v) => paras(p => { p.dataset[k] = v; });
export const indent = by => paras(p => {
  const d = p.dataset;
  if (d.list) {
    const l = +d.lvl + by;
    if (l < 0) unlist(p); else { d.lvl = Math.min(8, l); delete d.fmt; }
  } else {
    const left = Math.max(0, (+d.left || styleOf(d.s).left) + by * 36);
    if (left === styleOf(d.s).left) delete d.left; else d.left = left;
  }
});

const newListId = () => 1 + Math.max(0, ...[...ed.querySelectorAll('p[data-lid]')].map(p => +p.dataset.lid));
function setList(list, kind) {
  const near = [list[0]?.previousElementSibling, list.at(-1)?.nextElementSibling].find(n => n?.dataset?.list === kind);
  const id = near ? near.dataset.lid : newListId();
  for (const p of list) {
    const d = p.dataset;
    d.lvl = d.list ? d.lvl : 0;
    d.list = kind; d.lid = id;
    delete d.fmt; delete d.start; delete d.left; delete d.first;
    paint(p);
  }
}
export function toggleList(kind) {
  focus();
  const list = selectedParas();
  if (list.every(p => p.dataset.list === kind)) list.forEach(unlist); else setList(list, kind);
  changed();
}

// ------------------------------------------------------------------ inserting things

/** Insert model blocks at the caret. A single plain paragraph flows into the current one. */
export function insertBlocks(blocks, inline = false) {
  focus();
  if (!blocks.length) return;
  removeSelection();
  const r = range(), p = paraOf(r.startContainer);
  if (!p) return;
  if (inline || (blocks.length === 1 && blocks[0].type === 'para' && blocks[0].style === 'normal' && !blocks[0].list)) {
    const nodes = blocks[0].runs.map(buildRun);
    if (!nodes.length) return;
    if (isPlaceholder(p)) { p.replaceChildren(...nodes); caretEnd(p); }
    else {
      const f = document.createDocumentFragment();
      f.append(...nodes);
      r.insertNode(f);
      const after = document.createRange();
      after.setStartAfter(nodes.at(-1));
      after.collapse(true);
      select(after);
    }
  } else {
    const tail = split();
    const head = tail.previousElementSibling;
    // Pasted lists must not merge their numbering with lists already here.
    const base = newListId(), ids = new Map();
    const renew = b => {
      if (b.type === 'table') b.rows.forEach(w => w.cells.forEach(c => c.blocks.forEach(renew)));
      else if (b.list) { if (!ids.has(b.list.id)) ids.set(b.list.id, base + ids.size); b.list.id = ids.get(b.list.id); }
    };
    blocks.forEach(renew);
    const nodes = buildBlocks(blocks, contentWidth());
    tail.before(...nodes);
    if (isPlaceholder(head)) head.remove();
    const last = nodes.at(-1);
    if (last.tagName === 'P') { caretEnd(last); if (isPlaceholder(tail)) tail.remove(); else join(last, tail); }
    else caretStart(tail);
  }
  changed();
  reveal();
}

export function insertTable(rows, cols) {
  const inCell = cellOf(range()?.startContainer);
  const width = inCell ? inCell.clientWidth / PX - 12 : contentWidth();
  const cell = () => ({ colspan: 1, rowspan: 1, blocks: [{ type: 'para', style: 'normal', runs: [] }] });
  const m = { type: 'table', borders: true, cols: Array(cols).fill(width / cols), rows: Array.from({ length: rows }, () => ({ cells: Array.from({ length: cols }, cell) })) };
  focus();
  const tail = split();
  if (!tail) return;
  const t = buildTable(m);
  tail.before(t);
  const head = t.previousElementSibling;
  if (isPlaceholder(head)) head.remove();
  caretStart(t.querySelector('p'));
  changed();
}

export function pageBreak() {
  focus();
  // Pages can only break between top-level paragraphs.
  if (cellOf(range().startContainer)) return on.message('Move the cursor out of the table to add a page break.');
  const q = split();
  if (q) q.dataset.pb = '1';
  changed();
  reveal();
}

export function setLink(url, text) {
  focus();
  const r = range();
  const old = elementOf(r.startContainer).closest('a');
  if (old && r.collapsed) { const x = document.createRange(); x.selectNodeContents(old); select(x); }
  if (!url) exec('unlink');
  else if (range().collapsed) return insertBlocks([{ type: 'para', style: 'normal', runs: [{ type: 'text', text: text || url, link: url }] }], true);
  else exec('createLink', url);
  changed();
}

export async function insertImage(file) {
  const mime = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
  if (!/^image\/(png|jpeg|gif|webp|bmp)$/.test(mime)) return on.message('That picture type isn’t supported. Use PNG, JPEG, GIF, WebP or BMP.');
  let data = await toBase64(file), type = mime, size;
  const probe = new Image();
  probe.src = URL.createObjectURL(file);
  try { await probe.decode(); } catch { return on.message('That picture couldn’t be read. It may be damaged.'); }
  finally { URL.revokeObjectURL(probe.src); }
  size = { w: probe.naturalWidth / PX, h: probe.naturalHeight / PX };
  if (type === 'image/webp') {
    // Older versions of Word can't show WebP.
    const c = document.createElement('canvas');
    c.width = probe.naturalWidth; c.height = probe.naturalHeight;
    c.getContext('2d').drawImage(probe, 0, 0);
    data = c.toDataURL('image/png').split(',')[1];
    type = 'image/png';
  }
  const cell = cellOf((saved || range())?.startContainer);
  const room = cell ? cell.getBoundingClientRect().width / scale() - 12 : contentWidth();
  const k = Math.min(1, room / size.w, contentHeight() / size.h);
  insertBlocks([{ type: 'para', style: 'normal', runs: [{ type: 'image', mime: type, data, alt: '', w: size.w * k, h: size.h * k }] }], true);
}
export const toBase64 = file => new Promise((ok, no) => {
  const f = new FileReader();
  f.onload = () => ok(f.result.split(',')[1] || '');
  f.onerror = no;
  f.readAsDataURL(file);
});

// ------------------------------------------------------------------ pictures: select and resize

let picked = null;
const frame = $('frame');
function placeFrame() {
  if (!picked?.isConnected) return hideImage();
  const a = picked.getBoundingClientRect(), b = sheet.getBoundingClientRect(), k = scale();
  Object.assign(frame.style, { left: (a.left - b.left) / k + 'pt', top: (a.top - b.top) / k + 'pt', width: a.width / k + 'pt', height: a.height / k + 'pt' });
  frame.hidden = false;
}
function hideImage() { picked = null; frame.hidden = true; }
const keepPicked = () => { const r = range(); return r && !r.collapsed && picked.isConnected && r.intersectsNode(picked); };

ed.addEventListener('click', e => {
  if (e.target.nodeName === 'IMG') {
    const r = document.createRange();
    r.selectNode(e.target);
    select(r);
    picked = e.target;
    placeFrame();
  }
  const a = e.target.closest?.('a');
  if (a && e.ctrlKey) { e.preventDefault(); on.link(a.href); }
});
frame.querySelector('i').addEventListener('pointerdown', e => {
  e.preventDefault();
  const img = picked, k = scale(), box = img.getBoundingClientRect(), x0 = e.clientX, ratio = parseFloat(img.style.height) / parseFloat(img.style.width) || box.height / box.width;
  const move = m => {
    const w = Math.min(contentWidth(), Math.max(12, (box.width + m.clientX - x0) / k));
    img.style.width = w.toFixed(1) + 'pt';
    img.style.height = (w * ratio).toFixed(1) + 'pt';
    placeFrame();
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); changed(); requestAnimationFrame(placeFrame); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});
new ResizeObserver(() => { if (picked) placeFrame(); }).observe(ed);

// ------------------------------------------------------------------ tables

function place() {
  const td = cellOf(range()?.startContainer);
  if (!td) return null;
  const table = td.closest('table'), g = grid(table), r = td.parentElement.rowIndex;
  return { td, table, g, r, c: g[r].indexOf(td) };
}
const blank = span => buildCell({ colspan: span || 1, rowspan: 1, blocks: [{ type: 'para', style: 'normal', runs: [] }] });

export function addRow(below) {
  focus();
  const t = place();
  if (!t) return;
  const at = below ? t.r + t.td.rowSpan : t.r;
  const tr = document.createElement('tr');
  for (let c = 0; c < t.g[0].length; c++) {
    const up = t.g[at - 1]?.[c], here = t.g[at]?.[c];
    if (up && up === here) { up.rowSpan++; c += up.colSpan - 1; } else tr.append(blank());
  }
  if (at < t.table.rows.length) t.table.rows[at].before(tr); else t.table.tBodies[0].append(tr);
  const p = tr.querySelector('p');
  if (p) caretStart(p);
  changed();
}
export function addColumn(after) {
  focus();
  const t = place();
  if (!t) return;
  const at = after ? t.c + t.td.colSpan : t.c;
  const cols = columns(t.table), total = cols.reduce((a, b) => a + b, 0);
  let first;
  for (let r = 0; r < t.g.length; r++) {
    const left = t.g[r][at - 1], here = t.g[r][at];
    if (left && left === here) { left.colSpan++; r += left.rowSpan - 1; continue; }
    const td = blank();
    if (r === t.r) first = td;
    // The next cell that actually starts in this row.
    const next = t.g[r].slice(at).find(x => x?.parentElement === t.table.rows[r]);
    if (next) next.before(td); else t.table.rows[r].append(td);
  }
  cols.splice(at, 0, total / (cols.length + 1));
  const k = total / cols.reduce((a, b) => a + b, 0);
  setColumns(t.table, cols.map(w => w * k));
  if (first) caretStart(first.querySelector('p'));
  changed();
}
export function deleteRow() {
  focus();
  const t = place();
  if (!t) return;
  if (t.table.rows.length === 1) return deleteTable();
  const next = t.table.rows[t.r + 1];
  for (const td of new Set(t.g[t.r])) {
    if (!td || td.rowSpan === 1) continue;
    td.rowSpan--;
    if (td.parentElement.rowIndex === t.r && next) {
      const c = t.g[t.r].indexOf(td);
      const before = t.g[t.r + 1].slice(c + td.colSpan).find(x => x?.parentElement === next);
      if (before) before.before(td); else next.append(td);
    }
  }
  t.table.rows[t.r].remove();
  const to = grid(t.table)[Math.min(t.r, t.table.rows.length - 1)];
  caretStart((to[t.c] || to[0]).querySelector('p'));
  changed();
}
export function deleteColumn() {
  focus();
  const t = place();
  if (!t) return;
  if (t.g[0].length === 1) return deleteTable();
  for (const td of new Set(t.g.map(r => r[t.c]))) {
    if (!td) continue;
    if (td.colSpan > 1) td.colSpan--; else td.remove();
  }
  for (const tr of [...t.table.rows]) if (!tr.cells.length) tr.remove();
  const cols = columns(t.table);
  cols.splice(t.c, 1);
  setColumns(t.table, cols);
  const row = grid(t.table)[Math.min(t.r, t.table.rows.length - 1)];
  caretStart((row[Math.min(t.c, row.length - 1)] || row[0]).querySelector('p'));
  changed();
}
export function deleteTable() {
  focus();
  const t = place();
  if (!t) return;
  let to = t.table.nextElementSibling;
  t.table.remove();
  if (to?.tagName === 'TABLE') to = to.querySelector('p');
  if (to) caretStart(to);
  changed();
}
export function shadeCell(color) {
  focus();
  const r = range();
  for (const td of new Set([cellOf(r.startContainer), ...selectedParas().map(cellOf)])) {
    if (!td) continue;
    if (color) { td.dataset.bg = color; td.style.backgroundColor = color; }
    else { delete td.dataset.bg; td.style.backgroundColor = ''; }
  }
  changed();
}
export function toggleBorders() {
  focus();
  const t = place();
  if (!t) return;
  if (t.table.dataset.borders) delete t.table.dataset.borders; else t.table.dataset.borders = '1';
  changed();
}
function nextCell(back) {
  const { td, table } = place();
  const all = [...table.querySelectorAll('td')].filter(x => x.closest('table') === table);
  const to = all[all.indexOf(td) + (back ? -1 : 1)];
  if (to) { caretEnd(to.lastElementChild); reveal(); } else if (!back) addRow(true);
}

// Drag a cell's right edge to resize its column.
let edge = null;
ed.addEventListener('pointermove', e => {
  if (e.buttons) return;
  edge = null;
  const td = cellOf(e.target);
  if (td) {
    const b = td.getBoundingClientRect();
    const table = td.closest('table'), g = grid(table), c = g[td.parentElement.rowIndex].indexOf(td);
    if (b.right - e.clientX < 6) edge = { table, c: c + td.colSpan - 1 };
    else if (e.clientX - b.left < 5 && c > 0) edge = { table, c: c - 1 };
  }
  ed.style.cursor = edge ? 'col-resize' : '';
});
ed.addEventListener('pointerdown', e => {
  if (!edge || e.button) return;
  e.preventDefault();
  const { table, c } = edge, cols = columns(table), k = scale(), x0 = e.clientX;
  const move = m => {
    const n = [...cols], d = (m.clientX - x0) / k;
    const room = c + 1 < n.length ? n[c + 1] - 18 : contentWidth() - cols.reduce((a, b) => a + b, 0);
    const by = Math.max(18 - n[c], Math.min(d, Math.max(0, room)));
    n[c] += by;
    if (c + 1 < n.length) n[c + 1] -= by;
    setColumns(table, n);
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); changed(); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});
// pointerdown alone doesn't stop the browser from moving the caret
ed.addEventListener('mousedown', e => { if (edge) e.preventDefault(); });

// ------------------------------------------------------------------ clipboard and drag-drop

/** The selection as model blocks; `inline` when it lies inside one paragraph. */
function selectionBlocks() {
  const r = range();
  if (!r || r.collapsed) return null;
  let frag = r.cloneContents(), n = elementOf(r.commonAncestorContainer), inline = false;
  // Put back the wrappers the fragment was cut out of, so formatting survives.
  while (n && n !== ed && n.tagName !== 'TD') {
    const w = n.cloneNode(false);
    w.append(frag);
    frag = w;
    inline = n.tagName === 'P';
    if (inline || n.tagName === 'TABLE') break;
    n = n.parentElement;
  }
  const box = document.createElement('div');
  box.append(frag);
  return { blocks: toBlocks(box), inline };
}
const plain = blocks => blocks.map(b => b.type === 'table'
  ? b.rows.map(r => r.cells.map(c => plain(c.blocks).replace(/\n/g, ' ')).join('\t')).join('\n')
  : b.runs.map(r => r.type === 'text' ? r.text : r.type === 'break' ? '\n' : '').join('')).join('\n');

const TAG = { title: 'h1', subtitle: 'p', quote: 'blockquote', code: 'pre' };
function toHtml(blocks) {
  const box = document.createElement('div');
  for (const b of blocks) {
    const node = b.type === 'table' ? buildTable(b) : buildPara(b);
    for (const p of node.tagName === 'P' ? [node] : node.querySelectorAll('p')) {
      const s = p.dataset.s, e = document.createElement(TAG[s] || (/^h\d$/.test(s) ? s : 'p'));
      e.append(...p.childNodes);
      if (p.dataset.align) e.style.textAlign = p.dataset.align;
      if (p.dataset.list) e.prepend(p.dataset.list === 'bullet' ? '• ' : '');
      p === node ? box.append(e) : p.replaceWith(e);
    }
    if (node.tagName === 'TABLE') { node.style.borderCollapse = 'collapse'; node.querySelectorAll('td').forEach(td => { td.style.border = '1px solid #999'; }); box.append(node); }
  }
  for (const img of box.querySelectorAll('img')) { const d = imageData(img.getAttribute('src')); if (d) img.src = `data:${d.mime};base64,${d.data}`; }
  return box.innerHTML;
}

const OWN = 'application/x-folio';
function copy(e) {
  const s = selectionBlocks();
  if (!s) return false;
  e.preventDefault();
  e.clipboardData.setData(OWN, JSON.stringify(s));
  e.clipboardData.setData('text/html', toHtml(s.blocks));
  e.clipboardData.setData('text/plain', plain(s.blocks).replace(/\n/g, '\r\n'));
  return true;
}
ed.addEventListener('copy', copy);
ed.addEventListener('cut', e => { if (copy(e)) { if (history.timer) commit(); removeSelection(); changed(); } });

let plainNext = false;
export const pastePlainNext = () => { plainNext = true; setTimeout(() => { plainNext = false; }, 500); };

function take(data, asText) {
  const own = !asText && data.getData(OWN);
  if (own) { try { const s = JSON.parse(own); insertBlocks(s.blocks, s.inline); return true; } catch { /* fall through to the other formats */ } }
  const html = !asText && data.getData('text/html');
  const files = [...data.files];
  const pic = files.find(f => f.type.startsWith('image/'));
  if (pic && !(html && data.getData('text/plain'))) { insertImage(pic); return true; }
  if (files.length) { on.openFile(files[0]); return true; }
  if (html) {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    let id = 0;
    const blocks = toBlocks(body, true, () => ++id);
    if (blocks.length) { insertBlocks(blocks); return true; }
  }
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n');
  if (!text) return false;
  const lines = text.split('\n').map(t => ({ type: 'para', style: 'normal', runs: t ? [{ type: 'text', text: t }] : [] }));
  if (lines.length === 1) { focus(); removeSelection(); document.execCommand('insertText', false, text); changed(); }
  else insertBlocks(lines);
  return true;
}
ed.addEventListener('paste', e => { e.preventDefault(); take(e.clipboardData, plainNext); plainNext = false; });

let dragging = false;
ed.addEventListener('dragstart', e => {
  const s = selectionBlocks();
  if (!s) return;
  dragging = true;
  e.dataTransfer.setData(OWN, JSON.stringify(s));
});
addEventListener('dragend', () => { dragging = false; });
addEventListener('dragover', e => { if (!ed.contains(e.target)) e.preventDefault(); });
addEventListener('drop', e => {
  e.preventDefault();
  const at = document.caretRangeFromPoint(e.clientX, e.clientY);
  if (!at || !ed.contains(at.startContainer)) { if (e.dataTransfer.files.length) take(e.dataTransfer); return; }
  const from = range();
  if (dragging && from) {
    if (from.isPointInRange(at.startContainer, at.startOffset)) return;
    // Hold the drop point with a marker while the dragged text is taken out.
    const mark = document.createElement('span');
    const source = from.cloneRange();
    at.insertNode(mark);
    select(source);
    if (!e.ctrlKey) removeSelection();
    const r = document.createRange();
    if (mark.isConnected) { r.setStartBefore(mark); r.collapse(true); select(r); mark.remove(); }
  } else select(at);
  saved = null;
  take(e.dataTransfer);
});

// ------------------------------------------------------------------ find and replace

const found = { ranges: [], at: -1 };
export function find(text, matchCase) {
  found.ranges = [];
  found.at = -1;
  if (text) {
    const re = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'gu' : 'giu');
    for (const p of ed.querySelectorAll('p')) {
      const nodes = [];
      let all = '';
      const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) { nodes.push([all.length, w.currentNode]); all += w.currentNode.data; }
      for (const m of all.matchAll(re)) {
        const r = document.createRange();
        // Start in the run that holds the first character, end in the run that holds the last.
        const a = nodes.findLast(x => x[0] <= m.index);
        const z = nodes.findLast(x => x[0] < m.index + m[0].length);
        r.setStart(a[1], m.index - a[0]);
        r.setEnd(z[1], m.index + m[0].length - z[0]);
        found.ranges.push(r);
      }
    }
  }
  paintFound();
  return found.ranges.length;
}
function paintFound() {
  CSS.highlights.set('found', new Highlight(...found.ranges));
  CSS.highlights.set('found-now', new Highlight(...found.ranges.slice(found.at, found.at + 1).filter(() => found.at >= 0)));
}
/** Move to the next or previous match, starting from the caret the first time. */
export function findStep(by) {
  const n = found.ranges.length;
  if (!n) return 0;
  if (found.at < 0) {
    const r = saved && ed.contains(saved.startContainer) ? saved : range();
    const i = r ? found.ranges.findIndex(f => f.compareBoundaryPoints(Range.START_TO_START, r) >= 0) : 0;
    found.at = i < 0 ? 0 : i;
  } else found.at = (found.at + by + n) % n;
  const r = found.ranges[found.at];
  saved = r.cloneRange();
  const b = r.getBoundingClientRect(), box = $('scroll').getBoundingClientRect();
  if (b.top < box.top + 90 || b.bottom > box.bottom - 40) $('scroll').scrollTop += b.top - box.top - box.height / 3;
  paintFound();
  return found.at + 1;
}
export function endFind() { found.ranges = []; found.at = -1; CSS.highlights.clear(); }

function swap(r, text) {
  // Replacing inside the first text node keeps the formatting of the first character.
  const n = r.startContainer, o = r.startOffset;
  r.deleteContents();
  if (n.nodeType === 3 && n.isConnected) n.insertData(o, text); else r.insertNode(document.createTextNode(text));
}
export function replaceOne(text) {
  if (found.at < 0) return;
  const i = found.at;
  swap(found.ranges[i], text);
  saved = null;
  changed();
  return i;
}
export function replaceAll(text) {
  const n = found.ranges.length;
  for (const r of [...found.ranges].reverse()) swap(r, text);
  saved = null;
  if (n) changed();
  return n;
}
export const goToMatch = i => { found.at = Math.min(i, found.ranges.length) - 1; return findStep(1); };

// ------------------------------------------------------------------ keyboard inside the page

ed.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  const r = range();
  if (!r) return;
  const p = paraOf(r.startContainer);
  if (p?.dataset.list || selectedParas().length > 1) return indent(e.shiftKey ? -1 : 1);
  if (place()) return nextCell(e.shiftKey);
  if (e.shiftKey) { if (+p?.dataset.left > 0) indent(-1); return; }
  document.execCommand('insertText', false, '\t');
});

// Clicking the margins or the space below the text puts the caret at the nearest line.
$('scroll').addEventListener('mousedown', e => {
  if (ed.contains(e.target) || frame.contains(e.target) || e.button || e.offsetX >= $('scroll').clientWidth) return;
  e.preventDefault();
  const b = ed.getBoundingClientRect();
  const x = Math.min(b.right - 2, Math.max(b.left + 1, e.clientX)), y = Math.min(b.bottom - 2, Math.max(b.top + 1, e.clientY));
  const r = document.caretRangeFromPoint(x, y);
  ed.focus({ preventScroll: true });
  if (r && ed.contains(r.startContainer) && r.startContainer !== ed) select(r);
  else { const last = [...ed.querySelectorAll('p')].at(-1); if (last) caretEnd(last); }
});

// ------------------------------------------------------------------ loading and saving

export function load(m) {
  hideImage();
  endFind();
  saved = null;
  pendingSize = 0;
  forgetImages();
  Object.assign(doc, { page: { ...m.page }, header: m.header || '', footer: m.footer || '', pageNumbers: !!m.pageNumbers });
  ed.replaceChildren(...buildBlocks(m.blocks, contentWidth()));
  normalize();
  clearTimeout(history.timer);
  Object.assign(history, { items: [], at: -1, timer: 0 });
  caretStart(ed.querySelector('p'));
  ed.focus({ preventScroll: true });
  commit();
  $('scroll').scrollTop = 0;
  layout();
}
export const serialize = () => ({ page: doc.page, header: doc.header, footer: doc.footer, pageNumbers: doc.pageNumbers, blocks: toBlocks(ed) });
export function setup() { $('style-css').textContent = styleSheet(); exec('defaultParagraphSeparator', 'p'); }

export function count() {
  let words = 0, chars = 0;
  for (const p of ed.querySelectorAll('p')) {
    const t = p.textContent;
    chars += [...t].length;
    words += (t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}'’_-])+/gu) || []).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
  }
  return { words, chars };
}
