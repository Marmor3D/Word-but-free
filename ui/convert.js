// Document model <-> editor DOM. The model mirrors src/model.rs; lengths are points.
//
// In the DOM every paragraph is a <p> whose data-* attributes are the truth;
// paint() derives the visible style from them.

export const STYLES = [];
export const styleOf = id => STYLES.find(s => s.id === id) || STYLES[0];

/** blob: url -> { mime, data } so undo snapshots stay small */
const images = new Map();

export function imageUrl(mime, data) {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  images.set(url, { mime, data });
  return url;
}
export const imageData = url => images.get(url);

export function forgetImages() {
  for (const url of images.keys()) URL.revokeObjectURL(url);
  images.clear();
}

/** Turn the shared style table into CSS. */
export function styleSheet() {
  const f = s => `font-family:"${s.font}",sans-serif;font-size:${s.size}pt;font-weight:${s.b ? 700 : 400};`
    + `font-style:${s.i ? 'italic' : 'normal'};${s.color ? `color:${s.color};` : ''}`
    + `margin:${s.before}pt 0 ${s.after}pt ${s.left}pt;--line:${s.line};`;
  return STYLES.map(s => `#editor p[data-s="${s.id}"]{${f(s)}}`).join('\n')
    + '\n#editor p[data-s="normal"][data-list]{margin-bottom:3pt}'
    + '\n#editor td p[data-s="normal"]{margin-bottom:0}';
}

// ---------------------------------------------------------------- model -> DOM

const NUMERIC = { left: 'left', first: 'first', before: 'before', after: 'after', line: 'line', linePt: 'linept' };

export function paint(p) {
  const d = p.dataset, s = p.style;
  const pt = v => v === undefined ? '' : v + 'pt';
  const listed = d.list !== undefined;
  s.textAlign = d.align || '';
  s.marginLeft = listed ? 36 * (+d.lvl + 1) + 'pt' : pt(d.left);
  s.textIndent = listed ? '' : pt(d.first);
  s.marginTop = pt(d.before);
  s.marginBottom = pt(d.after);
  s.lineHeight = pt(d.linept);
  if (d.line !== undefined) s.setProperty('--line', d.line); else s.removeProperty('--line');
  if (!p.getAttribute('style')) p.removeAttribute('style');
  const h = /^h(\d)$/.exec(d.s);
  if (h) { p.setAttribute('role', 'heading'); p.setAttribute('aria-level', h[1]); }
  else { p.removeAttribute('role'); p.removeAttribute('aria-level'); }
}

export function buildRun(r) {
  if (r.type === 'break') return document.createElement('br');
  if (r.type === 'image') {
    const img = new Image();
    img.src = imageUrl(r.mime, r.data);
    img.alt = r.alt || '';
    if (r.w > 0) { img.style.width = r.w + 'pt'; img.style.height = r.h + 'pt'; }
    return img;
  }
  let node = document.createTextNode(r.text);
  const wrap = tag => { const e = document.createElement(tag); e.append(node); return node = e; };
  if (r.va) wrap(r.va === 'sub' ? 'sub' : 'sup');
  const css = {};
  if (r.b !== undefined) css.fontWeight = r.b ? 'bold' : 'normal';
  if (r.i !== undefined) css.fontStyle = r.i ? 'italic' : 'normal';
  const lines = [r.u && 'underline', r.s && 'line-through'].filter(Boolean).join(' ');
  if (lines) css.textDecorationLine = lines;
  if (r.font) css.fontFamily = `"${r.font.replace(/["\\]/g, '')}"`;
  if (r.size) css.fontSize = r.size + 'pt';
  if (r.color) css.color = r.color;
  if (r.hl) css.backgroundColor = r.hl;
  if (Object.keys(css).length) Object.assign(wrap('span').style, css);
  if (r.link) wrap('a').href = r.link;
  return node;
}

export function buildPara(m) {
  const p = document.createElement('p');
  const d = p.dataset;
  d.s = styleOf(m.style).id;
  if (m.align) d.align = m.align;
  for (const [k, a] of Object.entries(NUMERIC)) if (m[k] !== undefined) d[a] = m[k];
  if (m.pageBreak) d.pb = '1';
  if (m.list) {
    d.list = m.list.kind; d.lvl = m.list.level; d.lid = m.list.id;
    if (m.list.fmt) d.fmt = m.list.fmt;
    if (m.list.start !== undefined) d.start = m.list.start;
  }
  p.append(...m.runs.map(buildRun));
  if (!m.runs.length || m.runs.at(-1).type === 'break') p.append(document.createElement('br'));
  paint(p);
  return p;
}

export const emptyPara = (props = {}) => buildPara({ style: 'normal', runs: [], ...props });

export function setColumns(table, cols) {
  let group = table.querySelector(':scope > colgroup');
  if (!group) table.prepend(group = document.createElement('colgroup'));
  group.replaceChildren(...cols.map(w => {
    const c = document.createElement('col');
    c.style.width = Math.round(w * 100) / 100 + 'pt';
    return c;
  }));
  table.style.width = cols.reduce((a, b) => a + b, 0) + 'pt';
}
export const columns = table => [...table.querySelectorAll(':scope > colgroup > col')].map(c => parseFloat(c.style.width) || 0);

export function buildCell(c) {
  const td = document.createElement('td');
  if (c.colspan > 1) td.colSpan = c.colspan;
  if (c.rowspan > 1) td.rowSpan = c.rowspan;
  if (c.bg) { td.dataset.bg = c.bg; td.style.backgroundColor = c.bg; }
  td.append(...buildBlocks(c.blocks));
  if (td.lastElementChild?.tagName !== 'P') td.append(emptyPara());
  return td;
}

export function buildTable(m, width = 451) {
  const t = document.createElement('table');
  if (m.borders) t.dataset.borders = '1';
  const body = document.createElement('tbody');
  for (const r of m.rows) {
    const tr = document.createElement('tr');
    tr.append(...r.cells.map(buildCell));
    body.append(tr);
  }
  t.append(body);
  const n = Math.max(1, ...grid(t).map(r => r.length));
  setColumns(t, m.cols.length === n && m.cols.every(w => w > 0) ? m.cols : Array(n).fill(width / n));
  return t;
}

export const buildBlocks = (blocks, width) => blocks.map(b => b.type === 'table' ? buildTable(b, width) : buildPara(b));

/** Rows of cells with row and column spans filled in. */
export function grid(table) {
  const g = [];
  [...table.rows].forEach((tr, r) => {
    g[r] ||= [];
    let c = 0;
    for (const td of tr.cells) {
      while (g[r][c]) c++;
      for (let y = 0; y < td.rowSpan && r + y < table.rows.length; y++)
        for (let x = 0; x < td.colSpan; x++) (g[r + y] ||= [])[c + x] = td;
      c += td.colSpan;
    }
  });
  return g;
}

// ---------------------------------------------------------------- DOM -> model

export function toHex(c) {
  if (!c) return null;
  if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?/.exec(c);
  if (m) return m[4] === '0' ? null : '#' + [1, 2, 3].map(i => (+m[i]).toString(16).padStart(2, '0')).join('');
  if (/^[a-z]+$/i.test(c) && !/^(transparent|inherit|initial|unset|currentcolor|windowtext)$/i.test(c)) {
    const x = document.createElement('canvas').getContext('2d');
    x.fillStyle = c;
    return /^#/.test(x.fillStyle) ? x.fillStyle : null;
  }
  return null;
}

const round = v => Math.round(v * 100) / 100;
function points(v) {
  const n = parseFloat(v);
  if (!(n >= 0)) return undefined;
  return /pt$/.test(v) ? round(n) : /px$/.test(v) ? round(n * .75) : undefined;
}

const TAGS = {
  B: { b: true }, STRONG: { b: true }, I: { i: true }, EM: { i: true }, U: { u: true }, INS: { u: true },
  S: { s: true }, STRIKE: { s: true }, DEL: { s: true }, SUB: { va: 'sub' }, SUP: { va: 'sup' },
};

/** Formatting of an inline element added to what it inherits. */
function formatOf(el, base, foreign) {
  const f = { ...base, ...TAGS[el.tagName] }, s = el.style;
  if (el.tagName === 'A') {
    const href = el.getAttribute('href') || '';
    if (/^(https?:|mailto:)/i.test(href)) f.link = href;
  }
  if (s.fontWeight) f.b = s.fontWeight === 'bold' || s.fontWeight === 'bolder' || +s.fontWeight >= 600;
  if (s.fontStyle) f.i = s.fontStyle !== 'normal';
  if (s.textDecorationLine && !f.link) {
    if (s.textDecorationLine.includes('underline')) f.u = true;
    if (s.textDecorationLine.includes('line-through')) f.s = true;
    if (s.textDecorationLine === 'none' && !foreign) f.u = f.s = false;
  }
  if (s.verticalAlign === 'sub') f.va = 'sub';
  if (s.verticalAlign === 'super') f.va = 'sup';
  if (s.verticalAlign === 'baseline') delete f.va;
  const color = toHex(s.color || (el.tagName === 'FONT' && el.getAttribute('color')));
  if (foreign) {
    // Pasted text takes on this document's fonts, and never arrives white on white.
    if (color && !f.link) {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
      const lum = .3 * r + .59 * g + .11 * b, vivid = Math.max(r, g, b) - Math.min(r, g, b) > 40;
      if (vivid && lum < 190) f.color = color; else delete f.color;
    }
    return f;
  }
  if (color) f.color = color;
  if (s.fontFamily) f.font = s.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
  else if (el.tagName === 'FONT' && el.getAttribute('face')) f.font = el.getAttribute('face');
  if (s.fontSize) { const z = points(s.fontSize); if (z) f.size = z; }
  if (s.backgroundColor) { const h = toHex(s.backgroundColor); if (h) f.hl = h; else delete f.hl; }
  return f;
}

/** Drop whatever the paragraph style already says. */
function prune(r, st) {
  const o = { ...r };
  if (!!o.b === st.b) delete o.b;
  if (!!o.i === st.i) delete o.i;
  if (!o.u) delete o.u;
  if (!o.s) delete o.s;
  if (o.font && o.font.toLowerCase() === st.font.toLowerCase()) delete o.font;
  if (o.size === st.size) delete o.size;
  if (o.color === (st.color || '#000000')) delete o.color;
  return o;
}

const same = (a, b) => ['b', 'i', 'u', 's', 'va', 'font', 'size', 'color', 'hl', 'link'].every(k => a[k] === b[k]);

function finish(p) {
  const st = styleOf(p.style), out = [];
  for (let r of p.runs) {
    if (r.type === 'text') {
      r = prune(r, st);
      const last = out.at(-1);
      if (last?.type === 'text' && same(last, r)) { last.text += r.text; continue; }
    }
    out.push(r);
  }
  // A <br> at the very end only holds the line open.
  if (out.at(-1)?.type === 'break') out.pop();
  p.runs = out;
  return p;
}

function paraProps(p) {
  const d = p.dataset, m = { style: styleOf(d.s).id };
  if (d.align && d.align !== 'left') m.align = d.align;
  for (const [k, a] of Object.entries(NUMERIC)) if (d[a] !== undefined && isFinite(d[a])) m[k] = +d[a];
  if (d.pb) m.pageBreak = true;
  if (d.list) {
    m.list = { kind: d.list, level: +d.lvl || 0, id: +d.lid || 0 };
    if (d.fmt) m.list.fmt = d.fmt;
    if (d.start !== undefined) m.list.start = +d.start;
  }
  return m;
}

const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'META', 'LINK', 'TITLE', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'OBJECT', 'VIDEO', 'AUDIO', 'CANVAS']);
const BLOCKS = new Set(['P', 'DIV', 'LI', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD', 'ADDRESS', 'HR', 'FORM', 'FIELDSET', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

/** Read paragraphs and tables out of any DOM: the editor's own, or pasted HTML (foreign). */
export function toBlocks(root, foreign = false, newListId = () => 1) {
  const out = [];
  let cur = null;
  const flush = keepEmpty => {
    if (cur && (keepEmpty || cur.runs.length)) {
      if (foreign) trim(cur);
      if (keepEmpty || cur.runs.length) out.push(finish(cur));
    }
    cur = null;
  };
  const trim = p => {
    const a = p.runs[0], b = p.runs.at(-1);
    if (a?.type === 'text' && !p.pre) a.text = a.text.trimStart();
    if (b?.type === 'text') b.text = b.text.trimEnd();
    p.runs = p.runs.filter(r => r.type !== 'text' || r.text);
    delete p.pre;
  };
  const need = ctx => cur ||= { type: 'para', style: 'normal', ...ctx.para, runs: [] };

  const walk = (n, fmt, ctx) => {
    if (n.nodeType === 3) {
      let t = n.data.replace(/[\u200b\ufeff]/g, '');
      if (foreign && !ctx.pre) t = t.replace(/[ \t\r\n\f]+/g, ' ');
      if (!t || (foreign && !ctx.pre && !cur && !t.trim())) return;
      if (foreign && ctx.pre) {
        t.replace(/\r/g, '').split('\n').forEach((line, i) => {
          if (i) { need(ctx); flush(true); }
          if (line) need(ctx).runs.push({ type: 'text', ...fmt, text: line });
        });
        return;
      }
      if (!foreign) t = t.replace(/\u00a0/g, ' ');
      need(ctx).runs.push({ type: 'text', ...fmt, text: t });
      return;
    }
    if (n.nodeType !== 1) return;
    const tag = n.tagName.toUpperCase();
    if (SKIP.has(tag)) return;
    const kids = (f, c) => { for (const k of n.childNodes) walk(k, f, c); };
    if (tag === 'BR') { if (cur || !foreign) need(ctx).runs.push({ type: 'break' }); return; }
    if (tag === 'IMG') {
      const src = n.getAttribute('src') || '';
      const own = images.get(src);
      const inline = /^data:(image\/(?:png|jpeg|gif|webp|bmp));base64,(.+)$/i.exec(src);
      const im = own || (inline && { mime: inline[1].toLowerCase(), data: inline[2] });
      if (im) need(ctx).runs.push({ type: 'image', ...im, alt: n.alt || '', w: points(n.style.width) || 0, h: points(n.style.height) || 0 });
      return;
    }
    if (tag === 'TABLE') {
      flush();
      const rows = [...n.rows].map(tr => ({
        cells: [...tr.cells].map(td => {
          const blocks = toBlocks(td, foreign, newListId);
          const c = { colspan: td.colSpan, rowspan: td.rowSpan, blocks: blocks.length ? blocks : [{ type: 'para', style: 'normal', pageBreak: false, runs: [] }] };
          if (td.dataset.bg) c.bg = td.dataset.bg;
          return c;
        }),
      })).filter(r => r.cells.length);
      if (rows.length) out.push({ type: 'table', borders: foreign || n.dataset.borders === '1', cols: foreign ? [] : columns(n), rows });
      return;
    }
    if (!foreign && tag === 'P') {
      flush();
      cur = { type: 'para', ...paraProps(n), runs: [] };
      kids({}, ctx);
      need({ para: paraProps(n) });
      flush(true);
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      flush();
      const level = ctx.level === undefined ? 0 : Math.min(8, ctx.level + 1);
      kids(fmt, { ...ctx, level, kind: tag === 'OL' ? 'number' : 'bullet', id: newListId(), para: {} });
      flush();
      return;
    }
    if (BLOCKS.has(tag)) {
      // <li><p>text</p></li> is one paragraph, not two.
      if (!(cur && cur.list && !cur.runs.length)) flush();
      const c = { ...ctx };
      if (tag === 'LI') c.para = { list: { kind: ctx.kind || 'bullet', level: ctx.level || 0, id: ctx.id || newListId() } };
      else if (/^H\d$/.test(tag)) c.para = { ...ctx.para, style: 'h' + Math.min(4, +tag[1]) };
      else if (tag === 'BLOCKQUOTE') c.para = { style: 'quote' };
      else if (tag === 'PRE') { c.para = { style: 'code' }; c.pre = true; }
      if (tag === 'LI') need(c);
      const f = formatOf(n, fmt, foreign);
      if (/^H\d$/.test(tag)) f.b = true;
      kids(f, c);
      flush();
      return;
    }
    kids(formatOf(n, fmt, foreign), ctx);
  };
  for (const n of root.childNodes) walk(n, {}, {});
  flush();
  return out;
}
