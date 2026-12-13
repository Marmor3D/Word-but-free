// Everything around the page: toolbar, menus, dialogs, files, shortcuts.

import * as E from './editor.js';
import { STYLES, styleOf } from './convert.js';

const $ = id => document.getElementById(id);
const tell = (cmd, more = {}) => window.ipc.postMessage(JSON.stringify({ cmd, ...more }));

const file = { path: null, name: 'Untitled', dirty: false, rev: 0, lossy: false };
let recent = [], fonts = ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Georgia', 'Times New Roman', 'Verdana'];
let theme = 'system';

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'css') e.style.cssText = v;
    else if (v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.filter(k => k !== null && k !== undefined));
  return e;
}

// ------------------------------------------------------------------ icons

const ICONS = {
  undo: 'M4 8h8.5a4 4 0 0 1 0 8H8M4 8l3.5-3.5M4 8l3.5 3.5',
  redo: 'M16 8H7.5a4 4 0 0 0 0 8H12M16 8l-3.5-3.5M16 8l-3.5 3.5',
  down: 'M6 8l4 4 4-4', up: 'M6 12l4-4 4 4', minus: 'M5 10h10', plus: 'M5 10h10M10 5v10', close: 'M5.5 5.5l9 9M14.5 5.5l-9 9',
  bold: 'M6.5 4h4.2a2.9 2.9 0 0 1 0 5.8H6.5zM6.5 9.8h5a3.1 3.1 0 0 1 0 6.2h-5z',
  italic: 'M12 4H8.5M11.5 16H8M11 4L9 16M14 4h-3M9 16H6',
  underline: 'M6 4v5a4 4 0 0 0 8 0V4M5 16.5h10',
  strike: 'M4 10h12M13.5 6.2C13 4.800 11.700 4 10 4 8 4 6.500 5 6.500 6.800c0 .8.3 1.400.9 1.900M6.300 13.500C6.800 15.100 8.200 16 10 16c2.100 0 3.700-1 3.700-3 0-.4-.1-.7-.2-1',
  color: 'M5.500 13.500L10 3.500l4.500 10M7 10.500h6',
  mark: 'M12.500 4l3.500 3.500-7 7H5.500V11zM10 6.500l3.500 3.500',
  left: 'M4 5h12M4 8.500h7M4 12h12M4 15.500h7', center: 'M4 5h12M6.500 8.500h7M4 12h12M6.500 15.500h7',
  right: 'M4 5h12M9 8.500h7M4 12h12M9 15.500h7', justify: 'M4 5h12M4 8.500h12M4 12h12M4 15.500h12',
  bullet: 'M8 5.500h8.500M8 10h8.500M8 14.500h8.500M4 5.500h.01M4 10h.01M4 14.500h.01',
  number: 'M9 5.500h7.500M9 10h7.500M9 14.500h7.500M3.500 4.500l1.200-.7v3.700M3.400 12.600c.3-.6 2-.7 2 .4 0 .8-2 1.500-2 2.600h2.100',
  indent: 'M4 4.500h12M9.500 8.200h6.500M9.500 11.800h6.500M4 15.500h12M4 7.800l2.300 2.200L4 12.200',
  outdent: 'M4 4.500h12M9.500 8.200h6.500M9.500 11.800h6.500M4 15.500h12M6.300 7.800L4 10l2.300 2.200',
  spacing: 'M10 5h6.500M10 10h6.500M10 15h6.500M5.500 4v12M3.500 6l2-2 2 2M3.500 14l2 2 2-2',
  picture: 'M4 4.500h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM3 13.500l4-4 3.500 3.500 2-2 4.500 4M12.800 7.700h.01',
  table: 'M4 4h12a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM3 8h14M3 12h14M10 4v12',
  link: 'M8.500 11.500a3 3 0 0 0 4.200 0l2.400-2.400a3 3 0 0 0-4.200-4.200l-.9.9M11.500 8.500a3 3 0 0 0-4.200 0l-2.400 2.400a3 3 0 0 0 4.200 4.200l.9-.9',
  clear: 'M6 4h9M10.500 4l-1.800 7M4 16h6M12.500 12.500l4 4M16.500 12.500l-4 4',
  find: 'M8.800 14a5.200 5.200 0 1 0 0-10.400 5.200 5.200 0 0 0 0 10.400zM12.700 12.700L16.500 16.500',
  sun: 'M10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM10 2.500v1.500M10 16v1.500M2.500 10H4M16 10h1.500M4.700 4.700l1 1M14.300 14.300l1 1M15.300 4.700l-1 1M5.700 14.300l-1 1',
  moon: 'M16 11.800A6.500 6.500 0 0 1 8.200 4a6.500 6.500 0 1 0 7.800 7.800z',
};
const icon = n => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;
  return t.content.firstChild;
};

// ------------------------------------------------------------------ menus

let open = null;
function closeMenu(refocus = true) {
  if (!open) return;
  const { menu, button } = open;
  open = null;
  menu.remove();
  button.setAttribute('aria-expanded', 'false');
  if (refocus) E.focus();
}
function openMenu(button, build, width) {
  if (open?.button === button) return closeMenu();
  closeMenu(false);
  E.keepSelection();
  const menu = h('div', { class: 'menu', role: 'menu' });
  if (width) menu.style.width = width + 'px';
  menu.append(...build());
  document.body.append(menu);
  const b = button.getBoundingClientRect(), m = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(b.left, innerWidth - m.width - 8)) + 'px';
  menu.style.top = b.bottom + 5 + 'px';
  menu.style.maxHeight = `min(440px, ${innerHeight - b.bottom - 20}px)`;
  button.setAttribute('aria-expanded', 'true');
  open = { menu, button };
  const first = menu.querySelector('input') || menu.querySelector('[aria-checked="true"]') || menu.querySelector('button');
  first?.focus({ preventScroll: true });
  menu.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: 'center' });
  menu.addEventListener('keydown', e => {
    const items = [...menu.querySelectorAll('button')].filter(x => x.offsetParent);
    const grid = e.target.closest('.swatches, .sizes');
    const step = { ArrowDown: grid ? 8 : 1, ArrowUp: grid ? -8 : -1, ArrowRight: grid ? 1 : 0, ArrowLeft: grid ? -1 : 0 }[e.key];
    if (step) {
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      items[Math.max(0, Math.min(items.length - 1, i + step))]?.focus();
    } else if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); items[0]?.click(); }
  });
}
const item = (label, act, { key, checked, css, cls } = {}) => h('button', {
  role: checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': checked, onclick: () => { closeMenu(); act(); },
}, h('span', { css, class: cls }, label), key ? h('kbd', {}, key) : null);
const line = () => h('hr');

addEventListener('mousedown', e => { if (open && !open.menu.contains(e.target) && !open.button.contains(e.target)) closeMenu(false); }, true);
addEventListener('blur', () => closeMenu(false));
addEventListener('resize', () => closeMenu(false));

// ------------------------------------------------------------------ dialogs

/** Show a dialog. `buttons` are [label, value, class]; resolves to { value, form } or null when dismissed. */
function ask({ title, text, body = [], buttons, check }) {
  closeMenu(false);
  E.keepSelection();
  return new Promise(done => {
    const error = h('p', { class: 'error', role: 'alert', hidden: true });
    const form = h('form', { method: 'dialog' },
      h('h1', {}, title), text ? h('p', {}, text) : null, ...body, error,
      h('footer', {}, ...buttons.map(([label, value, cls = 'text']) => h('button', { class: cls, value, type: value === 'cancel' ? 'button' : 'submit', onclick: value === 'cancel' ? () => d.close() : undefined }, label))));
    const d = h('dialog', {}, form);
    let result = null;
    form.addEventListener('submit', e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const bad = check?.(data, e.submitter?.value);
      if (bad) { error.textContent = bad; error.hidden = false; return; }
      result = { value: e.submitter?.value, form: data };
      d.close();
    });
    d.addEventListener('close', () => { d.remove(); E.focus(); done(result); });
    document.body.append(d);
    d.showModal();
    const first = form.querySelector('input:not([type=checkbox]), select') || form.querySelector('.solid');
    first?.focus();
    first?.select?.();
  });
}
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3200);
}
const problem = (title, text) => ask({ title, text, buttons: [['OK', 'ok', 'solid']] });
function notice(text) { $('notice').hidden = !text; $('notice').firstElementChild.textContent = text || ''; }
$('notice').lastElementChild.addEventListener('click', () => { notice(''); E.focus(); });

// ------------------------------------------------------------------ files

const stem = n => n.replace(/\.(docx|docm|dotx|txt|md)$/i, '');
function showName() {
  $('name').firstElementChild.textContent = stem(file.name);
  $('name').title = file.path || 'Not saved yet';
  $('name').lastElementChild.hidden = !file.dirty;
  tell('title', { title: `${file.dirty ? '\u2022 ' : ''}${stem(file.name)} - Folio` });
}
function setDirty(d) {
  if (d) file.rev++;
  if (file.dirty === d) return;
  file.dirty = d;
  tell('dirty', { dirty: d });
  showName();
}

function blank() {
  const letter = /-(US|CA|MX|PH|CO|CL|VE)$/i.test(navigator.language);
  return { page: { w: letter ? 612 : 595.3, h: letter ? 792 : 841.9, top: 72, right: 72, bottom: 72, left: 72 }, blocks: [{ type: 'para', style: 'normal', runs: [] }] };
}
function show(doc, name, path, warnings = []) {
  E.load(doc);
  Object.assign(file, { path, name, lossy: warnings.length > 0, rev: 0 });
  file.dirty = true;
  setDirty(false);
  showName();
  recount();
  notice(warnings.length
    ? `Folio can\u2019t keep everything in this file: ${warnings.join('; ')}. Your original stays as it is, because Save will ask for a new file name.`
    : '');
}

let waiting = null;
function save(as = false) {
  if (waiting) return waiting.promise;
  E.commit();
  const rev = file.rev;
  const target = as || file.lossy || !file.path || /\.(docm|dotx)$/i.test(file.path) ? null : file.path;
  let done;
  const promise = new Promise(r => { done = r; });
  waiting = { promise, done, rev };
  const first = E.ed.querySelector('p[data-s="title"], p[data-s="h1"]')?.textContent.trim();
  const base = file.path ? stem(file.name) + (file.lossy ? ' (Folio)' : '') : file.name !== 'Untitled' ? stem(file.name) : first || 'Document';
  tell('save', { doc: E.serialize(), path: target, dir: file.path, name: base.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim().slice(0, 100) || 'Document' });
  return promise;
}
function saveDone(ok) { const w = waiting; waiting = null; w?.done(ok); return w; }

/** Resolves true when it is fine to throw away the current document. */
async function settle() {
  if (!file.dirty) return true;
  const r = await ask({
    title: `Save changes to ${stem(file.name)}?`, text: 'Your changes will be lost if you don\u2019t save them.',
    buttons: [['Don\u2019t save', 'drop', 'text left'], ['Cancel', 'cancel'], ['Save', 'save', 'solid']],
  });
  if (!r) return false;
  return r.value === 'drop' || await save();
}
async function newFile() { if (await settle()) { tell('clearRecovery'); show(blank(), 'Untitled', null); } }
async function openFile() { if (await settle()) tell('open'); }
async function openRecent(path) { if (await settle()) tell('openRecent', { path }); }
async function openDropped(f) {
  if (!/\.(docx|docm|dotx|txt|md)$/i.test(f.name)) return toast('Folio opens Word and text files.');
  if (await settle()) tell('openBytes', { name: f.name, data: await E.toBase64(f) });
}
function exportPdf() { toast('Making the PDF\u2026'); tell('pdf', { name: stem(file.name) }); }
const print = () => window.print();

window.folio = {
  receive(m) {
    switch (m.type) {
      case 'init':
        STYLES.push(...m.styles);
        recent = m.recent;
        setTheme(m.theme, false);
        E.setup();
        show(blank(), 'Untitled', null);
        break;
      case 'fonts': if (m.names.length) fonts = m.names; break;
      case 'loaded':
        if (m.recent) recent = m.recent;
        tell('clearRecovery');
        show(m.doc, m.name, m.path, m.warnings);
        break;
      case 'openFailed': if (m.recent) recent = m.recent; problem('This file couldn\u2019t be opened', m.message); break;
      case 'recovered':
        show(m.data.doc, m.data.name, m.data.path);
        file.lossy = m.data.lossy;
        setDirty(true);
        notice('Folio closed before this document was saved. Here is the last copy it kept; save it to keep it for good.');
        break;
      case 'saved': {
        const w = saveDone(true);
        recent = m.recent;
        Object.assign(file, { path: m.path, name: m.name, lossy: false });
        if (w && w.rev === file.rev) setDirty(false);
        showName();
        notice('');
        toast(`Saved ${m.name}`);
        break;
      }
      case 'saveCancelled': saveDone(false); break;
      case 'saveFailed': saveDone(false); problem('Your document wasn\u2019t saved', m.message); break;
      case 'pdfDone':
        if (m.error) problem('The PDF wasn\u2019t made', m.error);
        else if (m.cancelled) $('toast').classList.remove('show');
        else toast('PDF saved');
        break;
      case 'closeRequested': if (!document.querySelector('dialog')) settle().then(ok => { if (ok) tell('quit'); }); break;
    }
  },
};

// Keep a recovery copy while there are unsaved changes.
let kept = -1;
setInterval(() => {
  if (!file.dirty || kept === file.rev || waiting) return;
  kept = file.rev;
  tell('autosave', { data: { doc: E.serialize(), name: file.name, path: file.path, lossy: file.lossy } });
}, 8000);

// ------------------------------------------------------------------ dialogs for links, page setup

async function linkDialog() {
  const s = E.state();
  const collapsed = getSelection().isCollapsed && !s?.link;
  const r = await ask({
    title: s?.link ? 'Edit link' : 'Add a link',
    body: [
      collapsed ? h('label', {}, 'Text to show', h('input', { name: 'text', autocomplete: 'off' })) : null,
      h('label', {}, 'Web or email address', h('input', { name: 'url', value: s?.link || '', placeholder: 'https://', autocomplete: 'off', spellcheck: 'false' })),
    ].filter(Boolean),
    buttons: [...(s?.link ? [['Remove link', 'remove', 'text left']] : []), ['Cancel', 'cancel'], [s?.link ? 'Update link' : 'Add link', 'ok', 'solid']],
    check: (f, v) => v !== 'remove' && !address(f.url) && 'Enter a web address such as example.com, or an email address.',
  });
  if (!r) return;
  E.setLink(r.value === 'remove' ? '' : address(r.form.url), r.form.text?.trim());
}
function address(s) {
  s = s.trim();
  if (/^mailto:\S+@\S+$/i.test(s)) return s;
  if (/^[^\s@/:]+@[^\s@]+\.[^\s@]+$/.test(s)) return 'mailto:' + s;
  if (!/^https?:\/\//i.test(s)) { if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) return null; s = 'https://' + s; }
  try { const u = new URL(s); return u.hostname.includes('.') || u.hostname === 'localhost' ? u.href : null; } catch { return null; }
}

const PAPER = { A4: [595.3, 841.9], Letter: [612, 792], Legal: [612, 1008], A5: [419.5, 595.3], A3: [841.9, 1190.6] };
async function pageDialog() {
  const p = E.doc.page, wide = p.w > p.h, [s, l] = [Math.min(p.w, p.h), Math.max(p.w, p.h)];
  const paper = Object.keys(PAPER).find(k => Math.abs(PAPER[k][0] - s) < 2 && Math.abs(PAPER[k][1] - l) < 2);
  const inch = /-(US|CA)$/i.test(navigator.language), unit = inch ? 72 : 28.3465, u = inch ? 'in' : 'cm';
  const pick = (name, list, now) => h('select', { name }, ...list.map(([v, t]) => h('option', { value: v, selected: v === now }, t)));
  const margin = (k, t) => h('label', {}, `${t} margin (${u})`, h('input', { name: k, type: 'number', step: '0.1', min: '0', value: +(p[k] / unit).toFixed(2) }));
  const size = f => { const [a, b] = PAPER[f.paper] || [s, l]; return f.turn === 'wide' ? [b, a] : [a, b]; };
  const r = await ask({
    title: 'Page setup',
    body: [
      h('div', { class: 'two' },
        h('label', {}, 'Paper size', pick('paper', [...Object.keys(PAPER).map(k => [k, k]), ...(paper ? [] : [['custom', 'Custom']])], paper || 'custom')),
        h('label', {}, 'Orientation', pick('turn', [['tall', 'Portrait'], ['wide', 'Landscape']], wide ? 'wide' : 'tall')),
        margin('top', 'Top'), margin('bottom', 'Bottom'), margin('left', 'Left'), margin('right', 'Right')),
      h('label', {}, 'Header text', h('input', { name: 'header', value: E.doc.header, autocomplete: 'off' })),
      h('label', {}, 'Footer text', h('input', { name: 'footer', value: E.doc.footer, autocomplete: 'off' })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'numbers', checked: E.doc.pageNumbers }), 'Show page numbers'),
    ],
    buttons: [['Cancel', 'cancel'], ['Apply', 'ok', 'solid']],
    check: f => {
      const [w, ht] = size(f), m = k => parseFloat(f[k]) * unit;
      if (['top', 'bottom', 'left', 'right'].some(k => !(m(k) >= 0))) return 'Every margin needs a number, 0 or more.';
      if (w - m('left') - m('right') < 72 || ht - m('top') - m('bottom') < 72) return 'These margins leave no room for text. Make them smaller.';
    },
  });
  if (!r) return;
  const f = r.form, [w, ht] = size(f);
  Object.assign(E.doc, { header: f.header.trim(), footer: f.footer.trim(), pageNumbers: !!f.numbers });
  Object.assign(p, { w, h: ht });
  for (const k of ['top', 'bottom', 'left', 'right']) p[k] = Math.round(parseFloat(f[k]) * unit * 10) / 10;
  E.layout();
  setDirty(true);
}

// ------------------------------------------------------------------ find and replace

const findBox = $('find');
const query = h('input', { placeholder: 'Find', 'aria-label': 'Find', spellcheck: 'false' });
const swapTo = h('input', { placeholder: 'Replace with', 'aria-label': 'Replace with', spellcheck: 'false' });
const tally = h('output', {});
const small = (n, label, act) => h('button', { class: 'icon', title: label, 'aria-label': label, onclick: act }, icon(n));
let matches = 0;
const caseButton = h('button', { class: 'icon', title: 'Match case', 'aria-label': 'Match case', 'aria-pressed': 'false', onclick: () => { caseButton.setAttribute('aria-pressed', caseButton.getAttribute('aria-pressed') !== 'true'); search(); } }, 'Aa');
findBox.append(
  h('div', {}, query, caseButton, tally, small('up', 'Previous match', () => go(-1)), small('down', 'Next match', () => go(1)), small('close', 'Close', closeFind)),
  h('div', {}, swapTo,
    h('button', { class: 'text', onclick: () => { const i = E.replaceOne(swapTo.value); if (i !== undefined) { matches = rescan(); say(matches ? E.goToMatch(i % matches) : 0); } else go(1); } }, 'Replace'),
    h('button', { class: 'text', onclick: () => { const n = E.replaceAll(swapTo.value); matches = rescan(); say(0); toast(n ? `Replaced ${n} ${n === 1 ? 'match' : 'matches'}` : 'Nothing to replace'); } }, 'Replace all')));
const rescan = () => E.find(query.value, caseButton.getAttribute('aria-pressed') === 'true');
const say = at => { tally.textContent = !query.value ? '' : matches ? `${at || '\u2013'} of ${matches}` : 'No matches'; };
function search() { matches = rescan(); say(matches ? E.findStep(1) : 0); }
function go(by) { if (!matches) return search(); say(E.findStep(by)); }
function openFind() {
  E.keepSelection();
  const s = getSelection().toString();
  findBox.hidden = false;
  if (s && s.length < 80 && !s.includes('\n')) query.value = s;
  query.focus();
  query.select();
  search();
}
function closeFind() { findBox.hidden = true; E.endFind(); E.focus(); }
query.addEventListener('input', search);
findBox.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target === query) { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { e.stopPropagation(); closeFind(); }
});

// ------------------------------------------------------------------ header

const menuButton = (label, build) => { const b = h('button', { class: 'text', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(b, build) }, label); return b; };
$('menus').append(
  menuButton('File', () => [
    item('New', newFile, { key: 'Ctrl+N' }),
    item('Open\u2026', openFile, { key: 'Ctrl+O' }),
    line(),
    item('Save', () => save(), { key: 'Ctrl+S' }),
    item('Save as\u2026', () => save(true), { key: 'Ctrl+Shift+S' }),
    item('Export as PDF\u2026', exportPdf),
    item('Print\u2026', print, { key: 'Ctrl+P' }),
    ...(recent.length ? [line(), h('h2', {}, 'Recent'), ...recent.map(r => { const i = item(r.name, () => openRecent(r.path), { cls: 'path' }); i.title = r.path; return i; })] : []),
  ]),
  menuButton('Insert', () => [
    item('Picture\u2026', choosePicture),
    item('Link\u2026', linkDialog, { key: 'Ctrl+K' }),
    item('Page break', E.pageBreak, { key: 'Ctrl+Enter' }),
    line(),
    item('Header, footer and page numbers\u2026', pageDialog),
  ]),
  h('button', { class: 'text', onclick: pageDialog }, 'Page setup'),
);

const themeButton = small('moon', 'Switch to dark', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function setTheme(t, store = true) {
  theme = t;
  const dark = t === 'dark' || (t === 'system' && systemDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  themeButton.replaceChildren(icon(dark ? 'sun' : 'moon'));
  themeButton.title = dark ? 'Switch to light' : 'Switch to dark';
  themeButton.setAttribute('aria-label', themeButton.title);
  if (store) tell('theme', { theme: t });
}
systemDark.addEventListener('change', () => { if (theme === 'system') setTheme('system', false); });
$('actions').append(small('find', 'Find and replace (Ctrl+F)', openFind), themeButton, h('button', { class: 'solid', title: 'Save (Ctrl+S)', onclick: () => save() }, 'Save'));

function choosePicture() {
  const i = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp' });
  E.keepSelection();
  i.addEventListener('change', () => { if (i.files[0]) E.insertImage(i.files[0]); });
  i.click();
}

// ------------------------------------------------------------------ toolbar

const ui = {};
const tool = (id, name, label, act, toggle) => ui[id] = h('button', { class: 'icon', title: label, 'aria-label': label.replace(/ \(.*/, ''), 'aria-pressed': toggle ? 'false' : undefined, onclick: act }, icon(name));
const gap = () => h('span', { class: 'gap' });
const pick = (id, label, build, width) => ui[id] = h('button', { id: id + '-pick', class: 'pick', title: label, 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(ui[id], build, width) }, h('span'), icon('down'));
const drop = (id, name, label, build, cls = '') => ui[id] = h('button', { class: 'icon ' + cls, title: label, 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(ui[id], build) }, icon(name));

const COLORS = ['#000000', '#404040', '#7f7f7f', '#bfbfbf', '#ffffff', '#7b241c', '#c0392b', '#e67e22', '#b7950b', '#1e8449', '#1f6b5a', '#117a8b', '#1f5fa8', '#2e4a9e', '#6c3fa0', '#a8327d'];
const MARKS = ['#ffff00', '#ffe9a8', '#ffd1a6', '#ffc9c9', '#f6c6e6', '#d9ccf5', '#c3dcfb', '#b8ecee', '#c4edc8', '#00ff00', '#00ffff', '#e3e6e5'];
const swatches = (list, act) => h('div', { class: 'swatches' }, ...list.map(c => h('button', { css: `--c:${c}`, title: c, 'aria-label': c, onclick: () => { closeMenu(); act(c); } })));
const custom = act => {
  const i = h('input', { type: 'color', value: '#1f6b5a', css: 'position:absolute;opacity:0;pointer-events:none;width:1px;height:1px' });
  i.addEventListener('change', () => { closeMenu(); act(i.value); });
  return [h('button', { role: 'menuitem', onclick: () => i.showPicker() }, h('span', {}, 'More colors\u2026')), i];
};
const last = { color: '#c0392b', mark: '#ffff00' };
const paintText = c => { last.color = c; ui.color.style.setProperty('--swatch', c); E.format('foreColor', c); };
const paintMark = c => { last.mark = c; ui.mark.style.setProperty('--swatch', c); E.format('hiliteColor', c); };

function fontMenu() {
  const now = E.state()?.font, list = h('div');
  const fill = q => {
    const hit = fonts.filter(f => f.toLowerCase().includes(q.toLowerCase()));
    list.replaceChildren(...hit.slice(0, 400).map(f => item(f, () => E.format('fontName', f), { checked: f === now, css: `font-family:"${f.replace(/["\\]/g, '')}";font-size:14px` })));
    if (!hit.length) list.append(h('h2', {}, 'No fonts with that name'));
  };
  const box = h('input', { type: 'search', placeholder: 'Search fonts', 'aria-label': 'Search fonts', oninput: () => fill(box.value) });
  fill('');
  return [box, list];
}
function tableMenu() {
  const note = h('p', {}, 'Choose a size');
  const cells = Array.from({ length: 64 }, (_, i) => {
    const c = i % 8 + 1, r = (i >> 3) + 1;
    const light = () => { cells.forEach((b, j) => b.classList.toggle('on', j % 8 < c && (j >> 3) < r)); note.textContent = `${c} \u00d7 ${r}`; };
    return h('button', { 'aria-label': `${c} columns, ${r} rows`, onmouseenter: light, onfocus: light, onclick: () => { closeMenu(); E.insertTable(r, c); } });
  });
  return [h('div', { class: 'sizes' }, ...cells), note];
}
const spacingMenu = () => {
  const s = E.state();
  return [
    h('h2', {}, 'Line spacing'),
    ...[1, 1.15, 1.5, 2].map(v => item({ 1: 'Single', 1.15: '1.15', 1.5: '1.5', 2: 'Double' }[v], () => E.setLine(v), { checked: s?.line === v })),
    line(), h('h2', {}, 'Space after paragraph'),
    ...[[0, 'None'], [8, 'Small'], [16, 'Large']].map(([v, t]) => item(t, () => E.setSpace('after', v))),
  ];
};

const sizeBox = h('input', { 'aria-label': 'Font size', title: 'Font size', inputmode: 'decimal' });
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72, 96];
const bump = by => {
  const now = E.state()?.size || 11;
  E.setSize(by > 0 ? SIZES.find(s => s > now) || now + 12 : SIZES.findLast(s => s < now) || Math.max(1, now - 1));
};
const applySize = () => { const v = Math.round(parseFloat(sizeBox.value.replace(',', '.')) * 2) / 2; if (v >= 1 && v <= 400) E.setSize(v); else { E.focus(); update(); } };
sizeBox.addEventListener('focus', () => sizeBox.select());
sizeBox.addEventListener('mousedown', E.keepSelection);
sizeBox.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); applySize(); }
  if (e.key === 'Escape') { e.stopPropagation(); E.focus(); update(); }
});

const ALIGN = ['left', 'center', 'right', 'justify'];
const alignGroup = h('span', { class: 'slide', role: 'radiogroup', 'aria-label': 'Alignment' }, ...ALIGN.map((a, i) => {
  const label = ['Align left (Ctrl+L)', 'Center (Ctrl+E)', 'Align right (Ctrl+R)', 'Justify (Ctrl+J)'][i];
  return ui[a] = h('button', { class: 'icon', role: 'radio', title: label, 'aria-label': label.replace(/ \(.*/, ''), onclick: () => E.setAlign(a) }, icon(a));
}));

const tableTools = h('span', { id: 'table-tools', hidden: true }, (() => {
  const b = h('button', { class: 'text', 'aria-haspopup': 'menu', 'aria-expanded': 'false', css: 'color:var(--accent);font-weight:600', onclick: () => openMenu(b, () => [
    item('Add row above', () => E.addRow(false)), item('Add row below', () => E.addRow(true)),
    item('Add column left', () => E.addColumn(false)), item('Add column right', () => E.addColumn(true)), line(),
    h('h2', {}, 'Cell shading'), swatches(['#ffffff', '#eef1f0', '#d9e0dd', '#d6e9e2', '#dbe8f7', '#fff3c9', '#fde0d2', '#e8defa'], c => E.shadeCell(c === '#ffffff' ? '' : c)),
    item('Show or hide borders', E.toggleBorders), line(),
    item('Delete row', E.deleteRow), item('Delete column', E.deleteColumn), item('Delete table', E.deleteTable),
  ]) }, 'Table');
  return b;
})());

$('bar').append(
  tool('undo', 'undo', 'Undo (Ctrl+Z)', E.undo), tool('redo', 'redo', 'Redo (Ctrl+Y)', E.redo), gap(),
  pick('style', 'Paragraph style', () => STYLES.map(s => item(s.label, () => E.setStyle(s.id), {
    checked: E.state()?.style === s.id,
    css: `font-family:"${s.font}";font-size:${Math.min(22, Math.max(13, s.size * 1.1))}px;font-weight:${s.b ? 700 : 400};font-style:${s.i ? 'italic' : 'normal'}`,
  })), 210),
  pick('font', 'Font', fontMenu, 250),
  h('span', { class: 'size' }, tool('smaller', 'minus', 'Smaller text (Ctrl+[)', () => bump(-1)), sizeBox, tool('larger', 'plus', 'Larger text (Ctrl+])', () => bump(1))), gap(),
  tool('bold', 'bold', 'Bold (Ctrl+B)', () => E.format('bold'), true), tool('italic', 'italic', 'Italic (Ctrl+I)', () => E.format('italic'), true),
  tool('underline', 'underline', 'Underline (Ctrl+U)', () => E.format('underline'), true), tool('strike', 'strike', 'Strikethrough', () => E.format('strikeThrough'), true),
  drop('color', 'color', 'Text color', () => [swatches(COLORS, paintText), ...custom(paintText)], 'ink'),
  drop('mark', 'mark', 'Highlight', () => [swatches(MARKS, paintMark), item('No highlight', () => E.format('hiliteColor', 'transparent'))], 'ink'),
  tool('clear', 'clear', 'Clear formatting (Ctrl+\\)', E.clearFormatting), gap(),
  alignGroup, gap(),
  tool('bullet', 'bullet', 'Bulleted list (Ctrl+Shift+8)', () => E.toggleList('bullet'), true), tool('number', 'number', 'Numbered list (Ctrl+Shift+7)', () => E.toggleList('number'), true),
  tool('outdent', 'outdent', 'Decrease indent', () => E.indent(-1)), tool('indent', 'indent', 'Increase indent', () => E.indent(1)),
  drop('spacing', 'spacing', 'Line and paragraph spacing', spacingMenu), gap(),
  tool('picture', 'picture', 'Insert picture', choosePicture), drop('table', 'table', 'Insert table', tableMenu), tool('link', 'link', 'Link (Ctrl+K)', linkDialog),
);
$('menus').append(tableTools);
ui.color.style.setProperty('--swatch', last.color);
ui.mark.style.setProperty('--swatch', last.mark);

// Clicking a button must not take the selection away from the page.
for (const id of ['bar', 'top', 'status']) $(id).addEventListener('mousedown', e => { if (!e.target.closest('input')) e.preventDefault(); });

// ------------------------------------------------------------------ status bar

const pageText = h('span'), wordText = h('span');
const slider = h('input', { type: 'range', min: 50, max: 200, step: 10, value: 100, 'aria-label': 'Zoom' });
const zoomText = h('button', { class: 'text', title: 'Reset zoom (Ctrl+0)', onclick: () => zoom(100) }, '100%');
$('status').append(pageText, wordText, h('span', { class: 'zoom' }, small('minus', 'Zoom out', () => zoom(level - 10)), slider, small('plus', 'Zoom in', () => zoom(level + 10)), zoomText));
let level = 100;
function zoom(v) {
  const box = $('scroll'), mid = (box.scrollTop + box.clientHeight / 2) / level;
  level = Math.min(200, Math.max(50, Math.round(v / 10) * 10));
  $('sheet').style.zoom = level / 100;
  slider.value = level;
  zoomText.textContent = level + '%';
  box.scrollTop = mid * level - box.clientHeight / 2;
  E.refresh();
}
slider.addEventListener('input', () => zoom(+slider.value));
$('scroll').addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); zoom(level - Math.sign(e.deltaY) * 10); } }, { passive: false });

let countTimer;
function recount() {
  clearTimeout(countTimer);
  countTimer = setTimeout(() => {
    const { words, chars } = E.count();
    wordText.textContent = `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}`;
    wordText.title = `${chars.toLocaleString()} characters`;
  }, 250);
}

// ------------------------------------------------------------------ reflecting the caret in the toolbar

let updating = false;
function update() {
  if (updating) return;
  updating = true;
  requestAnimationFrame(() => {
    updating = false;
    ui.undo.disabled = !E.canUndo();
    ui.redo.disabled = !E.canRedo();
    pageText.textContent = `Page ${E.currentPage()} of ${Math.max(1, E.pageCount)}`;
    const s = E.state();
    if (!s) return;
    for (const k of ['bold', 'italic', 'underline', 'strike']) ui[k].setAttribute('aria-pressed', s[k]);
    for (const k of ['bullet', 'number']) ui[k].setAttribute('aria-pressed', s.list === k);
    for (const a of ALIGN) ui[a].setAttribute('aria-checked', s.align === a);
    alignGroup.style.setProperty('--at', ALIGN.indexOf(s.align));
    ui.style.firstElementChild.textContent = styleOf(s.style).label;
    ui.font.firstElementChild.textContent = s.font;
    if (document.activeElement !== sizeBox) sizeBox.value = s.size;
    tableTools.hidden = !s.table;
  });
}

Object.assign(E.on, {
  change() { setDirty(true); recount(); update(); },
  select: update,
  message: toast,
  openFile: openDropped,
  link: url => tell('link', { url }),
});

// ------------------------------------------------------------------ shortcuts

const KEYS = {
  'c+n': newFile, 'c+o': openFile, 'c+s': () => save(), 'cs+s': () => save(true), 'c+p': print,
  'c+f': openFind, 'c+h': openFind, 'c+k': linkDialog,
  'c+z': E.undo, 'c+y': E.redo, 'cs+z': E.redo,
  'c+b': () => E.format('bold'), 'c+i': () => E.format('italic'), 'c+u': () => E.format('underline'),
  'c+=': () => E.format('subscript'), 'cs+=': () => E.format('superscript'), 'cs++': () => E.format('superscript'),
  'c+[': () => bump(-1), 'c+]': () => bump(1), 'c+\\': E.clearFormatting,
  'c+l': () => E.setAlign('left'), 'c+e': () => E.setAlign('center'), 'c+r': () => E.setAlign('right'), 'c+j': () => E.setAlign('justify'),
  'cs+Digit8': () => E.toggleList('bullet'), 'cs+Digit7': () => E.toggleList('number'),
  'ca+0': () => E.setStyle('normal'), 'ca+1': () => E.setStyle('h1'), 'ca+2': () => E.setStyle('h2'), 'ca+3': () => E.setStyle('h3'),
  'c+Enter': E.pageBreak, 'c+0': () => zoom(100),
};
addEventListener('keydown', e => {
  if (e.key === 'Escape' && open) { e.preventDefault(); return closeMenu(); }
  if (e.key === 'Escape' && !findBox.hidden) { e.preventDefault(); return closeFind(); }
  if (document.querySelector('dialog[open]') || e.isComposing) return;
  if (e.key === 'F6') { e.preventDefault(); return $('bar').contains(document.activeElement) ? E.focus() : (E.keepSelection(), ui.style.focus()); }
  if (!e.ctrlKey) return;
  // AltGr types characters on many keyboards; leave it alone.
  if (e.getModifierState('AltGraph')) return;
  const mods = 'c' + (e.altKey ? 'a' : '') + (e.shiftKey ? 's' : '');
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mods === 'cs' && key === 'v') return E.pastePlainNext();
  const act = KEYS[`${mods}+${key}`] || KEYS[`${mods}+${e.code}`];
  if (!act) return;
  // Text boxes keep their own undo and editing keys.
  if (e.target.matches?.('input') && !/^c\+[fhnops]$/.test(`${mods}+${key}`)) return;
  e.preventDefault();
  act();
});
addEventListener('contextmenu', e => { if (!E.ed.contains(e.target) && !e.target.matches?.('input')) e.preventDefault(); });

tell('ready');
