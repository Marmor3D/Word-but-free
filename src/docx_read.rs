//! .docx bytes -> document model.
//!
//! Anything the editor cannot represent is reported in `Loaded::warnings`
//! so the user is never surprised by content disappearing on save.

use crate::docx_write::{HIGHLIGHTS, IMAGE_TYPES};
use crate::model::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use roxmltree::{Document, Node};
use std::collections::{BTreeSet, HashMap};
use std::io::{Cursor, Read};

pub struct Loaded {
    pub doc: Doc,
    pub warnings: Vec<String>,
}

const MAX_PART: u64 = 300 * 1024 * 1024;
const MAX_DEPTH: u32 = 40;

type Zip<'a> = zip::ZipArchive<Cursor<&'a [u8]>>;

fn part(zip: &mut Zip, name: &str) -> Option<Vec<u8>> {
    let f = zip.by_name(name).ok()?;
    let mut v = Vec::new();
    f.take(MAX_PART).read_to_end(&mut v).ok()?;
    Some(v)
}

fn xml_part(zip: &mut Zip, name: &str) -> Option<String> {
    let v = part(zip, name)?;
    // A few producers write UTF-16 parts.
    let utf16 = |v: &[u8], f: fn([u8; 2]) -> u16| {
        String::from_utf16_lossy(&v[2..].chunks_exact(2).map(|c| f([c[0], c[1]])).collect::<Vec<_>>())
    };
    Some(match v.get(..2) {
        Some([0xFF, 0xFE]) => utf16(&v, u16::from_le_bytes),
        Some([0xFE, 0xFF]) => utf16(&v, u16::from_be_bytes),
        _ => String::from_utf8_lossy(&v).trim_start_matches('\u{FEFF}').to_string(),
    })
}

// --- small XML helpers; everything matches on local names so strict and transitional files both work

fn kid<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.is_element() && c.tag_name().name() == name)
}
fn kids<'a, 'i: 'a>(n: Node<'a, 'i>, name: &'static str) -> impl Iterator<Item = Node<'a, 'i>> {
    n.children().filter(move |c| c.is_element() && c.tag_name().name() == name)
}
fn at<'a>(n: Node<'a, '_>, name: &str) -> Option<&'a str> {
    n.attributes().find(|a| a.name() == name).map(|a| a.value())
}
fn val<'a>(n: Node<'a, '_>, name: &str) -> Option<&'a str> {
    kid(n, name).and_then(|c| at(c, "val"))
}
fn num(s: Option<&str>) -> Option<f64> {
    s?.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}
/// Twentieths of a point, or a strict-mode measure such as "12pt".
fn twips(s: Option<&str>) -> Option<f64> {
    let s = s?.trim();
    for (unit, k) in [("pt", 1.0), ("in", 72.0), ("cm", 28.3465), ("mm", 2.83465)] {
        if let Some(v) = s.strip_suffix(unit) {
            return num(Some(v)).map(|v| v * k);
        }
    }
    num(Some(s)).map(|v| v / 20.0)
}
fn on(n: Node, name: &str) -> Option<bool> {
    kid(n, name).map(|c| !matches!(at(c, "val"), Some("0" | "false" | "off" | "none")))
}
fn color(s: &str) -> Option<String> {
    (s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit())).then(|| format!("#{}", s.to_lowercase()))
}

// --- resolved properties

#[derive(Clone, Debug, PartialEq)]
struct Chars {
    font: String,
    size: f64,
    b: bool,
    i: bool,
    u: bool,
    s: bool,
    va: Option<String>,
    color: Option<String>,
    hl: Option<String>,
    hidden: bool,
}

#[derive(Clone, Debug)]
struct Pars {
    align: String,
    left: f64,
    first: f64,
    before: f64,
    after: f64,
    line: f64,
    line_pt: Option<f64>,
    tight: bool,
    page_break: bool,
    num: Option<(String, u8)>,
}

impl Default for Pars {
    fn default() -> Self {
        Pars { align: "left".into(), left: 0.0, first: 0.0, before: 0.0, after: 0.0, line: 1.0, line_pt: None, tight: false, page_break: false, num: None }
    }
}

struct Rel {
    target: String,
    external: bool,
}

#[derive(Default, Clone)]
struct Level {
    fmt: String,
    text: String,
    start: u32,
}

struct Reader<'a, 'x, 'z> {
    zip: Zip<'z>,
    rels: HashMap<String, Rel>,
    styles: HashMap<&'a str, Node<'a, 'x>>,
    default_para: Option<&'a str>,
    base_chars: Chars,
    base_pars: Pars,
    theme: (Option<String>, Option<String>),
    nums: HashMap<String, HashMap<u8, Level>>,
    list_ids: HashMap<String, u32>,
    warnings: BTreeSet<&'static str>,
}

/// State carried while walking the content of one paragraph.
#[derive(Default)]
struct Flow {
    runs: Vec<Inline>,
    fields: Vec<Field>,
    link: Option<String>,
    /// Completed paragraph pieces, split at page breaks.
    pieces: Vec<Vec<Inline>>,
}

#[derive(Default)]
struct Field {
    instr: String,
    showing: bool,
    link: Option<String>,
}

pub fn read(bytes: &[u8]) -> Result<Loaded, String> {
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
        return Err("This is an old .doc file or a password-protected document. Save it as a normal .docx first.".into());
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "This file isn't a Word document, or it is damaged.".to_string())?;

    let main = xml_part(&mut zip, "_rels/.rels")
        .and_then(|x| {
            let d = Document::parse(&x).ok()?;
            let r = d.descendants().find(|n| at(*n, "Type").is_some_and(|t| t.ends_with("/officeDocument")))?;
            Some(at(r, "Target")?.trim_start_matches('/').to_string())
        })
        .unwrap_or_else(|| "word/document.xml".into());
    let dir = main.rsplit_once('/').map(|(d, _)| format!("{d}/")).unwrap_or_default();

    let document = xml_part(&mut zip, &main).ok_or("This file has no document text in it.")?;
    let rels = read_rels(&mut zip, &main);
    let side = |zip: &mut Zip, kind: &str| -> String {
        let name = rels.values().find(|r| r.kind == kind).map(|r| r.target.clone()).unwrap_or(format!("{dir}{kind}.xml"));
        xml_part(zip, &name).unwrap_or_else(|| "<x/>".into())
    };
    let styles = side(&mut zip, "styles");
    let numbering = side(&mut zip, "numbering");
    let theme = side(&mut zip, "theme");

    let err = |e: roxmltree::Error| format!("The document is damaged ({e}).");
    let document = Document::parse(&document).map_err(err)?;
    let empty = Document::parse("<x/>").unwrap();
    let styles_doc = Document::parse(&styles);
    let styles_root = styles_doc.as_ref().unwrap_or(&empty).root_element();

    let mut rd = Reader {
        zip,
        rels: rels.into_iter().map(|(k, v)| (k, Rel { target: v.target, external: v.external })).collect(),
        styles: HashMap::new(),
        default_para: None,
        base_chars: Chars { font: "Times New Roman".into(), size: 10.0, b: false, i: false, u: false, s: false, va: None, color: None, hl: None, hidden: false },
        base_pars: Pars::default(),
        theme: read_theme(&theme),
        nums: read_numbering(&numbering),
        list_ids: HashMap::new(),
        warnings: BTreeSet::new(),
    };
    for s in kids(styles_root, "style") {
        if let Some(id) = at(s, "styleId") {
            if at(s, "type") == Some("paragraph") && matches!(at(s, "default"), Some("1" | "true" | "on")) {
                rd.default_para = Some(id);
            }
            rd.styles.insert(id, s);
        }
    }
    if let Some(d) = kid(styles_root, "docDefaults") {
        if let Some(r) = kid(d, "rPrDefault").and_then(|n| kid(n, "rPr")) {
            let mut c = rd.base_chars.clone();
            rd.chars(&mut c, r);
            rd.base_chars = c;
        }
        if let Some(p) = kid(d, "pPrDefault").and_then(|n| kid(n, "pPr")) {
            let mut b = Pars::default();
            rd.pars(&mut b, p);
            rd.base_pars = b;
        }
    }

    let body = kid(document.root_element(), "body").ok_or("This file has no document text in it.")?;
    let mut doc = Doc::default();
    let sects: Vec<Node> = body.descendants().filter(|n| n.tag_name().name() == "sectPr").collect();
    if sects.len() > 1 {
        rd.warnings.insert("separate sections (one page layout is used for the whole document)");
    }
    if let Some(s) = kid(body, "sectPr").or(sects.last().copied()) {
        rd.section(&mut doc, s);
    }
    doc.blocks = rd.blocks(body, false, None, 0);
    if doc.blocks.is_empty() {
        doc.blocks.push(Block::Para(Para { style: "normal".into(), ..Default::default() }));
    }
    Ok(Loaded { doc, warnings: rd.warnings.iter().map(|s| s.to_string()).collect() })
}

struct RawRel {
    kind: String,
    target: String,
    external: bool,
}

fn read_rels(zip: &mut Zip, for_part: &str) -> HashMap<String, RawRel> {
    let (dir, file) = for_part.rsplit_once('/').unwrap_or(("", for_part));
    let name = if dir.is_empty() { format!("_rels/{file}.rels") } else { format!("{dir}/_rels/{file}.rels") };
    let mut out = HashMap::new();
    let Some(x) = xml_part(zip, &name) else { return out };
    let Ok(d) = Document::parse(&x) else { return out };
    for r in kids(d.root_element(), "Relationship") {
        let (Some(id), Some(target)) = (at(r, "Id"), at(r, "Target")) else { continue };
        let external = at(r, "TargetMode") == Some("External");
        let target = if external { target.to_string() } else { resolve(dir, target) };
        let kind = at(r, "Type").and_then(|t| t.rsplit('/').next()).unwrap_or("").to_string();
        out.insert(id.to_string(), RawRel { kind, target, external });
    }
    out
}

fn resolve(dir: &str, target: &str) -> String {
    if let Some(t) = target.strip_prefix('/') {
        return t.to_string();
    }
    let mut parts: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    for p in target.split('/') {
        match p {
            ".." => { parts.pop(); }
            "." | "" => {}
            p => parts.push(p),
        }
    }
    parts.join("/")
}

/// (major, minor) latin typefaces.
fn read_theme(x: &str) -> (Option<String>, Option<String>) {
    let Ok(d) = Document::parse(x) else { return (None, None) };
    let face = |name: &str| {
        d.descendants()
            .find(|n| n.tag_name().name() == name)
            .and_then(|n| kid(n, "latin"))
            .and_then(|n| at(n, "typeface"))
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    (face("majorFont"), face("minorFont"))
}

fn read_numbering(x: &str) -> HashMap<String, HashMap<u8, Level>> {
    let mut out = HashMap::new();
    let Ok(d) = Document::parse(x) else { return out };
    let root = d.root_element();
    let level = |l: Node| -> Option<(u8, Level)> {
        Some((
            at(l, "ilvl")?.parse().ok()?,
            Level {
                fmt: val(l, "numFmt").unwrap_or("decimal").into(),
                text: val(l, "lvlText").unwrap_or("").into(),
                start: val(l, "start").and_then(|s| s.parse().ok()).unwrap_or(1),
            },
        ))
    };
    let abstracts: HashMap<&str, HashMap<u8, Level>> = kids(root, "abstractNum")
        .filter_map(|a| Some((at(a, "abstractNumId")?, kids(a, "lvl").filter_map(level).collect())))
        .collect();
    for n in kids(root, "num") {
        let Some(id) = at(n, "numId") else { continue };
        let mut levels = val(n, "abstractNumId").and_then(|a| abstracts.get(a)).cloned().unwrap_or_default();
        for o in kids(n, "lvlOverride") {
            if let Some((i, l)) = kid(o, "lvl").and_then(level) {
                levels.insert(i, l);
            }
            if let (Some(i), Some(s)) = (at(o, "ilvl").and_then(|s| s.parse().ok()), val(o, "startOverride").and_then(|s| s.parse().ok())) {
                levels.entry(i).or_default().start = s;
            }
        }
        out.insert(id.to_string(), levels);
    }
    out
}

impl<'a, 'x> Reader<'a, 'x, '_> {
    /// Overlay an rPr element.
    fn chars(&self, c: &mut Chars, r: Node) {
        if let Some(f) = kid(r, "rFonts") {
            let theme = at(f, "asciiTheme").or(at(f, "hAnsiTheme")).and_then(|t| {
                if t.starts_with("major") { self.theme.0.clone() } else { self.theme.1.clone() }
            });
            if let Some(n) = theme.or_else(|| at(f, "ascii").or(at(f, "hAnsi")).map(str::to_string)) {
                c.font = n;
            }
        }
        if let Some(v) = num(val(r, "sz")) {
            c.size = v / 2.0;
        }
        if let Some(v) = on(r, "b") {
            c.b = v;
        }
        if let Some(v) = on(r, "i") {
            c.i = v;
        }
        if let Some(v) = on(r, "u") {
            c.u = v;
        }
        if let Some(v) = on(r, "strike").or(on(r, "dstrike")) {
            c.s = v;
        }
        if let Some(v) = on(r, "vanish") {
            c.hidden = v;
        }
        if let Some(v) = val(r, "vertAlign") {
            c.va = match v {
                "subscript" => Some("sub".into()),
                "superscript" => Some("sup".into()),
                _ => None,
            };
        }
        if let Some(v) = val(r, "color") {
            c.color = color(v);
        }
        if let Some(f) = kid(r, "shd").and_then(|s| at(s, "fill")) {
            c.hl = color(f);
        }
        if let Some(v) = val(r, "highlight") {
            c.hl = HIGHLIGHTS.iter().find(|(n, _)| *n == v).map(|(_, h)| format!("#{}", h.to_lowercase()));
        }
    }

    /// Overlay a pPr element.
    fn pars(&self, p: &mut Pars, n: Node) {
        if let Some(v) = val(n, "jc") {
            p.align = match v {
                "center" => "center",
                "right" | "end" => "right",
                "both" | "distribute" => "justify",
                _ => "left",
            }
            .into();
        }
        if let Some(i) = kid(n, "ind") {
            if let Some(v) = twips(at(i, "left").or(at(i, "start"))) {
                p.left = v;
            }
            if let Some(v) = twips(at(i, "hanging")) {
                p.first = -v;
            } else if let Some(v) = twips(at(i, "firstLine")) {
                p.first = v;
            }
        }
        if let Some(s) = kid(n, "spacing") {
            let auto = |k| matches!(at(s, k), Some("1" | "true" | "on"));
            if let Some(v) = twips(at(s, "before")) {
                p.before = v;
            }
            if let Some(v) = twips(at(s, "after")) {
                p.after = v;
            }
            if auto("beforeAutospacing") {
                p.before = 14.0;
            }
            if auto("afterAutospacing") {
                p.after = 14.0;
            }
            if let Some(v) = at(s, "line") {
                if matches!(at(s, "lineRule"), Some("exact" | "atLeast")) {
                    p.line_pt = twips(Some(v)).filter(|v| *v > 0.0);
                } else if let Some(v) = num(Some(v)).filter(|v| *v > 0.0) {
                    p.line = v / 240.0;
                    p.line_pt = None;
                }
            }
        }
        if let Some(v) = on(n, "contextualSpacing") {
            p.tight = v;
        }
        if let Some(v) = on(n, "pageBreakBefore") {
            p.page_break = v;
        }
        if let Some(np) = kid(n, "numPr") {
            let old = p.num.take();
            let id = val(np, "numId").map(str::to_string).or(old.as_ref().map(|o| o.0.clone()));
            let lvl = val(np, "ilvl").and_then(|s| s.parse().ok()).or(old.map(|o| o.1)).unwrap_or(0);
            p.num = id.filter(|i| i != "0").map(|i| (i, lvl));
        }
    }

    /// A style followed by the styles it is based on, outermost base first.
    fn chain(&self, id: Option<&str>) -> Vec<Node<'a, 'x>> {
        let mut out = vec![];
        let mut cur = id.and_then(|i| self.styles.get(i)).copied();
        while let Some(s) = cur {
            if out.len() > 30 {
                break;
            }
            out.push(s);
            cur = val(s, "basedOn").and_then(|b| self.styles.get(b)).copied();
        }
        out.reverse();
        out
    }

    fn builtin(&self, chain: &[Node]) -> &'static Style {
        for s in chain.iter().rev() {
            let name = val(*s, "name").unwrap_or("").to_lowercase();
            if let Some(b) = STYLES.iter().find(|b| b.word_name.to_lowercase() == name) {
                return b;
            }
            if name.starts_with("heading ") {
                return style("h4");
            }
        }
        &STYLES[0]
    }

    fn section(&mut self, doc: &mut Doc, s: Node) {
        if let Some(z) = kid(s, "pgSz") {
            if let (Some(w), Some(h)) = (twips(at(z, "w")), twips(at(z, "h"))) {
                if w >= 72.0 && h >= 72.0 {
                    doc.page.w = w;
                    doc.page.h = h;
                }
            }
        }
        if let Some(m) = kid(s, "pgMar") {
            let g = |k, d: f64| twips(at(m, k)).map(f64::abs).unwrap_or(d);
            let p = doc.page.clone();
            doc.page.top = g("top", p.top);
            doc.page.bottom = g("bottom", p.bottom);
            doc.page.left = g("left", p.left) + g("gutter", 0.0);
            doc.page.right = g("right", p.right);
        }
        // Never let odd margins leave no room for text.
        let p = &mut doc.page;
        if p.w - p.left - p.right < 36.0 {
            (p.left, p.right) = (p.w * 0.1, p.w * 0.1);
        }
        if p.h - p.top - p.bottom < 36.0 {
            (p.top, p.bottom) = (p.h * 0.1, p.h * 0.1);
        }
        if num(kid(s, "cols").and_then(|c| at(c, "num"))).is_some_and(|n| n > 1.0) {
            self.warnings.insert("newspaper-style columns");
        }
        if on(s, "titlePg") == Some(true) {
            self.warnings.insert("a different first-page header or footer");
        }
        for (tag, is_header) in [("headerReference", true), ("footerReference", false)] {
            let mut refs = kids(s, tag);
            let Some(r) = refs.find(|r| matches!(at(*r, "type"), None | Some("default"))) else { continue };
            let Some(target) = at(r, "id").and_then(|i| self.rels.get(i)).map(|r| r.target.clone()) else { continue };
            let Some(x) = xml_part(&mut self.zip, &target) else { continue };
            let Ok(d) = Document::parse(&x) else { continue };
            let (text, has_page, complex) = margin_text(d.root_element());
            if complex || (is_header && has_page) {
                self.warnings.insert("header and footer layout (only the text and page number are kept)");
            }
            if has_page {
                doc.page_numbers = true;
            }
            if is_header {
                doc.header = text;
            } else {
                doc.footer = text;
            }
        }
    }

    fn blocks(&mut self, parent: Node<'a, 'x>, in_cell: bool, table_ppr: Option<Node<'a, 'x>>, depth: u32) -> Vec<Block> {
        let mut out = vec![];
        if depth > MAX_DEPTH {
            self.warnings.insert("very deeply nested content");
            return out;
        }
        let mut pending_break = false;
        self.blocks_into(parent, in_cell, table_ppr, depth, &mut out, &mut pending_break);
        if pending_break {
            out.push(Block::Para(Para { style: "normal".into(), page_break: true, ..Default::default() }));
        }
        out
    }

    fn blocks_into(&mut self, parent: Node<'a, 'x>, in_cell: bool, table_ppr: Option<Node<'a, 'x>>, depth: u32, out: &mut Vec<Block>, pending: &mut bool) {
        if depth > MAX_DEPTH {
            self.warnings.insert("very deeply nested content");
            return;
        }
        for n in parent.children().filter(Node::is_element) {
            match n.tag_name().name() {
                "p" => self.para(n, in_cell, table_ppr, out, pending),
                "tbl" => {
                    if std::mem::take(pending) {
                        out.push(Block::Para(Para { style: "normal".into(), page_break: true, ..Default::default() }));
                    }
                    let t = self.table(n, depth + 1);
                    if !t.rows.is_empty() {
                        out.push(Block::Table(t));
                    }
                }
                "sdt" => {
                    if let Some(c) = kid(n, "sdtContent") {
                        self.blocks_into(c, in_cell, table_ppr, depth + 1, out, pending);
                    }
                }
                "ins" | "customXml" | "smartTag" | "moveTo" => self.blocks_into(n, in_cell, table_ppr, depth + 1, out, pending),
                "altChunk" => { self.warnings.insert("embedded documents"); }
                "oMathPara" | "oMath" => { self.warnings.insert("equations"); }
                _ => {}
            }
        }
    }

    fn para(&mut self, n: Node<'a, 'x>, in_cell: bool, table_ppr: Option<Node<'a, 'x>>, out: &mut Vec<Block>, pending: &mut bool) {
        let ppr = kid(n, "pPr");
        let chain = self.chain(ppr.and_then(|p| val(p, "pStyle")).or(self.default_para));
        let st = self.builtin(&chain);

        let mut pp = self.base_pars.clone();
        let mut cc = self.base_chars.clone();
        if let Some(t) = table_ppr {
            self.pars(&mut pp, t);
        }
        for s in &chain {
            if let Some(p) = kid(*s, "pPr") {
                self.pars(&mut pp, p);
            }
            if let Some(r) = kid(*s, "rPr") {
                self.chars(&mut cc, r);
            }
        }
        if let Some(p) = ppr {
            self.pars(&mut pp, p);
        }

        let mut flow = Flow::default();
        self.inlines(n, &cc, st, &mut flow, 0);

        let list = pp.num.take().and_then(|(id, lvl)| self.list(&id, lvl.min(8)));
        let ne = |a: f64, b: f64| ((a - b).abs() > 0.04).then_some((a * 100.0).round() / 100.0);
        let after = if pp.tight && list.is_some() { 0.0 } else { pp.after };
        let mut p = Para {
            style: st.id.into(),
            align: (pp.align != "left").then_some(pp.align),
            left: if list.is_some() { None } else { ne(pp.left, st.left) },
            first: if list.is_some() { None } else { ne(pp.first, 0.0) },
            before: ne(pp.before, st.before),
            after: ne(after, default_after(st, list.is_some(), in_cell)),
            line: if pp.line_pt.is_some() { None } else { ne(pp.line, st.line) },
            line_pt: pp.line_pt,
            list,
            page_break: pp.page_break,
            runs: vec![],
        };

        let split = !flow.pieces.is_empty();
        let last = std::mem::take(&mut flow.runs);
        let count = flow.pieces.len();
        for (i, runs) in flow.pieces.into_iter().enumerate() {
            // A paragraph holding nothing but a page break is just the break.
            if i == 0 && runs.is_empty() && !p.page_break {
                continue;
            }
            let mut q = p.clone();
            q.runs = merge(runs);
            q.page_break = p.page_break && i == 0 || i > 0 || std::mem::take(pending);
            out.push(Block::Para(q));
        }
        if split {
            if last.is_empty() {
                *pending = true;
                return;
            }
            p.page_break = true;
            if count > 0 {
                p.list = None;
            }
        }
        p.page_break |= std::mem::take(pending);
        p.runs = merge(last);
        out.push(Block::Para(p));
    }

    fn list(&mut self, id: &str, level: u8) -> Option<List> {
        let l = self.nums.get(id)?.get(&level).cloned().unwrap_or(Level { fmt: "decimal".into(), text: String::new(), start: 1 });
        if l.fmt == "none" {
            return None;
        }
        let next = self.list_ids.len() as u32 + 1;
        let lid = *self.list_ids.entry(id.to_string()).or_insert(next);
        if l.fmt == "bullet" {
            return Some(List { kind: "bullet".into(), level, id: lid, ..Default::default() });
        }
        if l.text != format!("%{}.", level + 1) && !l.text.is_empty() {
            self.warnings.insert("custom list numbering such as 1.1 or (a)");
        }
        let fmt = match l.fmt.as_str() {
            f @ ("decimal" | "lowerLetter" | "upperLetter" | "lowerRoman" | "upperRoman") => f,
            _ => "decimal",
        };
        Some(List {
            kind: "number".into(),
            level,
            id: lid,
            fmt: (fmt != default_fmt(level)).then(|| fmt.to_string()),
            start: (level == 0 && l.start != 1).then_some(l.start),
        })
    }

    fn inlines(&mut self, parent: Node<'a, 'x>, base: &Chars, st: &'static Style, f: &mut Flow, depth: u32) {
        if depth > MAX_DEPTH {
            return;
        }
        for n in parent.children().filter(Node::is_element) {
            match n.tag_name().name() {
                "r" => self.run(n, base, st, f, depth),
                "hyperlink" => {
                    let url = at(n, "id").and_then(|i| self.rels.get(i)).filter(|r| r.external).map(|r| r.target.clone());
                    let old = f.link.take();
                    f.link = url.filter(|u| safe_link(u));
                    self.inlines(n, base, st, f, depth + 1);
                    f.link = old;
                }
                "ins" | "moveTo" | "smartTag" | "customXml" => {
                    if matches!(n.tag_name().name(), "ins" | "moveTo") {
                        self.warnings.insert("tracked changes (shown as if accepted)");
                    }
                    self.inlines(n, base, st, f, depth + 1);
                }
                "del" | "moveFrom" => { self.warnings.insert("tracked changes (shown as if accepted)"); }
                "sdt" => {
                    if let Some(c) = kid(n, "sdtContent") {
                        self.inlines(c, base, st, f, depth + 1);
                    }
                }
                "fldSimple" => {
                    self.warnings.insert("automatic fields such as a table of contents (kept as plain text)");
                    self.inlines(n, base, st, f, depth + 1);
                }
                "oMath" | "oMathPara" => { self.warnings.insert("equations"); }
                "commentRangeStart" => { self.warnings.insert("comments"); }
                _ => {}
            }
        }
    }

    fn run(&mut self, n: Node<'a, 'x>, base: &Chars, st: &'static Style, f: &mut Flow, depth: u32) {
        let mut c = base.clone();
        let link = f.fields.iter().rev().find_map(|x| x.link.clone()).or(f.link.clone());
        if let Some(r) = kid(n, "rPr") {
            // Links get their look from the editor, so skip Word's Hyperlink character style.
            if link.is_none() {
                for s in self.chain(val(r, "rStyle")) {
                    if let Some(sr) = kid(s, "rPr") {
                        self.chars(&mut c, sr);
                    }
                }
            }
            self.chars(&mut c, r);
        }
        self.run_content(n, &c, st, &link, f, depth);
    }

    fn run_content(&mut self, n: Node<'a, 'x>, c: &Chars, st: &'static Style, link: &Option<String>, f: &mut Flow, depth: u32) {
        let hidden = c.hidden;
        if hidden {
            self.warnings.insert("hidden text");
        }
        for k in n.children().filter(Node::is_element) {
            let name = k.tag_name().name();
            match name {
                "fldChar" => {
                    match at(k, "fldCharType") {
                        Some("begin") => f.fields.push(Field::default()),
                        Some("separate") => {
                            if let Some(fl) = f.fields.last_mut() {
                                fl.showing = true;
                                let i = fl.instr.trim();
                                if let Some(rest) = i.strip_prefix("HYPERLINK") {
                                    fl.link = rest.split('"').nth(1).filter(|u| !rest.trim_start().starts_with('\\') && safe_link(u)).map(str::to_string);
                                } else if !i.is_empty() {
                                    self.warnings.insert("automatic fields such as a table of contents (kept as plain text)");
                                }
                            }
                        }
                        Some("end") => { f.fields.pop(); }
                        _ => {}
                    }
                    continue;
                }
                "instrText" => {
                    if let Some(fl) = f.fields.last_mut() {
                        fl.instr.push_str(k.text().unwrap_or(""));
                    }
                    continue;
                }
                _ => {}
            }
            if hidden || f.fields.iter().any(|x| !x.showing) {
                continue;
            }
            let text = match name {
                "t" => k.text().unwrap_or("").replace(['\n', '\r'], " "),
                "tab" | "ptab" => "\t".into(),
                "noBreakHyphen" => "\u{2011}".into(),
                "softHyphen" => "\u{00AD}".into(),
                "sym" => {
                    // Symbol fonts live in the private use area; keep the character and its font.
                    let ch = at(k, "char").and_then(|h| u32::from_str_radix(h, 16).ok()).and_then(char::from_u32);
                    let mut c2 = c.clone();
                    if let Some(font) = at(k, "font") {
                        c2.font = font.into();
                    }
                    if let Some(ch) = ch {
                        f.runs.push(Inline::Text(diff(ch.to_string(), &c2, st, link)));
                    }
                    continue;
                }
                "br" | "cr" => {
                    match at(k, "type") {
                        Some("page") => {
                            let done = std::mem::take(&mut f.runs);
                            f.pieces.push(done);
                        }
                        _ => f.runs.push(Inline::Break),
                    }
                    continue;
                }
                "drawing" => {
                    self.drawing(k, f);
                    continue;
                }
                "AlternateContent" => {
                    if let Some(ch) = kid(k, "Choice").or(kid(k, "Fallback")) {
                        if depth < MAX_DEPTH {
                            self.run_content(ch, c, st, link, f, depth + 1);
                        }
                    }
                    continue;
                }
                "pict" | "object" => {
                    let img = k.descendants().find(|d| d.tag_name().name() == "imagedata").and_then(|d| at(d, "id"));
                    let shape = k.descendants().find_map(|d| at(d, "style").filter(|s| s.contains("width")));
                    let dim = |key: &str| {
                        shape?.split(';').find_map(|s| s.trim().strip_prefix(key)?.strip_prefix(':')).and_then(|v| v.trim().ends_with("pt").then(|| num(v.trim().strip_suffix("pt")))?)
                    };
                    if name == "object" {
                        self.warnings.insert("embedded objects (kept as pictures)");
                    }
                    if !img.is_some_and(|i| self.image(i, dim("width").unwrap_or(200.0), dim("height").unwrap_or(150.0), "", f)) {
                        self.warnings.insert("shapes and text boxes");
                    }
                    continue;
                }
                "footnoteReference" | "endnoteReference" => {
                    self.warnings.insert("footnotes and endnotes");
                    continue;
                }
                "commentReference" => {
                    self.warnings.insert("comments");
                    continue;
                }
                _ => continue,
            };
            f.runs.push(Inline::Text(diff(text, c, st, link)));
        }
    }

    fn drawing(&mut self, n: Node, f: &mut Flow) {
        let find = |name: &str| n.descendants().find(|d| d.tag_name().name() == name);
        if find("anchor").is_some() {
            self.warnings.insert("floating pictures (placed in line with the text)");
        }
        let blips = n.descendants().filter(|d| d.tag_name().name() == "blip").count();
        let ext = find("extent");
        let emu = |k| num(ext.and_then(|e| at(e, k))).map(|v| v / 12700.0).unwrap_or(200.0);
        let alt = find("docPr").and_then(|d| at(d, "descr")).unwrap_or("");
        let ok = blips == 1 && find("txbxContent").is_none() && find("blip").and_then(|b| at(b, "embed")).is_some_and(|id| self.image(id, emu("cx"), emu("cy"), alt, f));
        if !ok {
            self.warnings.insert("shapes, charts and text boxes");
        }
    }

    fn image(&mut self, id: &str, w: f64, h: f64, alt: &str, f: &mut Flow) -> bool {
        let Some(rel) = self.rels.get(id).filter(|r| !r.external) else { return false };
        let target = rel.target.clone();
        let ext = target.rsplit('.').next().unwrap_or("").to_lowercase();
        let Some((_, mime)) = IMAGE_TYPES.iter().find(|(e, _)| *e == ext) else { return false };
        let Some(data) = part(&mut self.zip, &target) else { return false };
        if matches!(ext.as_str(), "emf" | "wmf" | "tif" | "tiff") {
            self.warnings.insert("pictures in an old format (kept in the file but can't be shown here)");
        }
        f.runs.push(Inline::Image(Image { mime: mime.to_string(), data: STANDARD.encode(data), w, h, alt: alt.into() }));
        true
    }

    fn table(&mut self, n: Node<'a, 'x>, depth: u32) -> Table {
        let pr = kid(n, "tblPr");
        let chain = self.chain(pr.and_then(|p| val(p, "tblStyle")));
        let visible = |b: Node| b.children().filter(Node::is_element).any(|s| !matches!(at(s, "val"), None | Some("nil" | "none")));
        let borders_of = |p: Node| kid(p, "tblBorders").map(visible);
        let mut borders = chain.iter().rev().find_map(|s| kid(*s, "tblPr").and_then(borders_of)).unwrap_or(false);
        if let Some(b) = pr.and_then(borders_of) {
            borders = b;
        }
        // Some tools only put borders on the cells.
        borders |= n.descendants().filter(|d| d.tag_name().name() == "tcBorders").any(visible);
        let style_ppr = chain.iter().rev().find_map(|s| kid(*s, "pPr"));

        let mut t = Table {
            borders,
            cols: kid(n, "tblGrid").map(|g| kids(g, "gridCol").map(|c| twips(at(c, "w")).unwrap_or(0.0)).collect()).unwrap_or_default(),
            rows: vec![],
        };
        // grid column -> (row, cell) of the open vertical merge
        let mut open: HashMap<u32, (usize, usize)> = HashMap::new();
        let mut trs = vec![];
        collect(n, "tr", &mut trs, 0);
        for tr in trs {
            let mut row = Row::default();
            let mut col = num(kid(tr, "trPr").and_then(|p| val(p, "gridBefore"))).unwrap_or(0.0).min(63.0) as u32;
            if col > 0 {
                row.cells.push(Cell { colspan: col, blocks: vec![Block::Para(Para { style: "normal".into(), ..Default::default() })], ..Default::default() });
            }
            let mut tcs = vec![];
            collect(tr, "tc", &mut tcs, 0);
            for tc in tcs {
                let p = kid(tc, "tcPr");
                let span = num(p.and_then(|p| val(p, "gridSpan"))).unwrap_or(1.0).clamp(1.0, 63.0) as u32;
                let merge = p.and_then(|p| kid(p, "vMerge"));
                if let Some(m) = merge {
                    if at(m, "val") != Some("restart") {
                        if let Some(&(r, c)) = open.get(&col) {
                            t.rows[r].cells[c].rowspan += 1;
                            col += span;
                            continue;
                        }
                    }
                    open.insert(col, (t.rows.len(), row.cells.len()));
                } else {
                    open.remove(&col);
                }
                let mut blocks = self.blocks(tc, true, style_ppr, depth + 1);
                if !matches!(blocks.last(), Some(Block::Para(_))) {
                    blocks.push(Block::Para(Para { style: "normal".into(), ..Default::default() }));
                }
                row.cells.push(Cell {
                    colspan: span,
                    rowspan: 1,
                    bg: p.and_then(|p| kid(p, "shd")).and_then(|s| at(s, "fill")).and_then(color),
                    blocks,
                });
                col += span;
            }
            t.rows.push(row);
        }
        t
    }
}

/// Rows and cells may be wrapped in content controls or change marks.
fn collect<'a, 'x>(n: Node<'a, 'x>, name: &str, out: &mut Vec<Node<'a, 'x>>, depth: u32) {
    if depth > 8 {
        return;
    }
    for c in n.children().filter(Node::is_element) {
        match c.tag_name().name() {
            t if t == name => out.push(c),
            "sdt" | "sdtContent" | "ins" | "customXml" => collect(c, name, out, depth + 1),
            _ => {}
        }
    }
}

/// Text of a header/footer, whether it has a page number, and whether anything was lost.
fn margin_text(root: Node) -> (String, bool, bool) {
    let mut lines = vec![];
    let mut has_page = false;
    let mut complex = root.descendants().any(|n| matches!(n.tag_name().name(), "drawing" | "pict" | "tbl"));
    for p in root.descendants().filter(|n| n.tag_name().name() == "p") {
        let mut s = String::new();
        // (is a page field, result being shown)
        let mut fields: Vec<(String, bool)> = vec![];
        for n in p.descendants() {
            match n.tag_name().name() {
                "fldSimple" => {
                    if at(n, "instr").is_some_and(|i| i.trim().starts_with("PAGE")) {
                        has_page = true;
                    }
                }
                "fldChar" => match at(n, "fldCharType") {
                    Some("begin") => fields.push((String::new(), false)),
                    Some("separate") => {
                        if let Some(f) = fields.last_mut() {
                            f.1 = true;
                        }
                    }
                    _ => {
                        if fields.pop().is_some_and(|f| f.0.trim().starts_with("PAGE")) {
                            has_page = true;
                        }
                    }
                },
                "instrText" => {
                    if let Some(f) = fields.last_mut() {
                        f.0.push_str(n.text().unwrap_or(""));
                    }
                }
                "t" => {
                    let in_page = fields.iter().any(|f| f.0.trim().starts_with("PAGE"))
                        || n.ancestors().any(|a| a.tag_name().name() == "fldSimple" && at(a, "instr").is_some_and(|i| i.trim().starts_with("PAGE")));
                    if !in_page {
                        s.push_str(n.text().unwrap_or(""));
                    }
                }
                "tab" if n.parent().is_some_and(|p| p.tag_name().name() == "r") => s.push(' '),
                _ => {}
            }
        }
        let s = s.trim().to_string();
        if !s.is_empty() {
            lines.push(s);
        }
    }
    complex |= lines.len() > 1;
    (lines.join("  "), has_page, complex)
}

pub fn safe_link(u: &str) -> bool {
    let l = u.trim().to_lowercase();
    ["http://", "https://", "mailto:"].iter().any(|p| l.starts_with(p))
}

/// Keep only what differs from the paragraph style.
fn diff(text: String, c: &Chars, st: &Style, link: &Option<String>) -> Run {
    let ne = |a: bool, b: bool| (a != b).then_some(a);
    Run {
        text,
        b: ne(c.b, st.b),
        i: ne(c.i, st.i),
        u: ne(c.u, false),
        s: ne(c.s, false),
        va: c.va.clone(),
        font: (!c.font.eq_ignore_ascii_case(st.font)).then(|| c.font.clone()),
        size: (c.size != st.size).then_some(c.size),
        color: match (&c.color, st.color) {
            (Some(a), Some(b)) if a.eq_ignore_ascii_case(b) => None,
            (Some(a), _) => Some(a.clone()),
            (None, Some(_)) => Some("#000000".into()),
            (None, None) => None,
        },
        hl: c.hl.clone(),
        link: link.clone(),
    }
}

/// Word splits text into many runs; join neighbours that look the same.
fn merge(runs: Vec<Inline>) -> Vec<Inline> {
    let mut out: Vec<Inline> = vec![];
    for r in runs {
        if let (Some(Inline::Text(a)), Inline::Text(b)) = (out.last_mut(), &r) {
            if (Run { text: String::new(), ..a.clone() }) == (Run { text: String::new(), ..b.clone() }) {
                a.text.push_str(&b.text);
                continue;
            }
        }
        if matches!(&r, Inline::Text(t) if t.text.is_empty()) {
            continue;
        }
        out.push(r);
    }
    out
}
