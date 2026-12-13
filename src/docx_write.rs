//! Document model -> .docx bytes.

use crate::model::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::{Cursor, Write as _};
use zip::write::SimpleFileOptions;

const DECL: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const NS: &str = concat!(
    r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" "#,
    r#"xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" "#,
    r#"xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" "#,
    r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" "#,
    r#"xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture""#
);
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// Escape for XML text and attributes, dropping characters XML 1.0 forbids.
pub fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\t' | '\n' | '\r' => o.push(c),
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => o.push(c),
        }
    }
    o
}

fn tw(pt: f64) -> i64 {
    (pt * 20.0).round() as i64
}

fn hex(c: &str) -> Option<String> {
    let c = c.trim_start_matches('#');
    (c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit())).then(|| c.to_uppercase())
}

#[derive(Default)]
struct Ctx {
    rels: String,
    next_rel: u32,
    media: Vec<(String, Vec<u8>)>,
    exts: BTreeMap<&'static str, &'static str>,
    /// list id -> numId. Bullets are all numId 1.
    nums: BTreeMap<u32, NumList>,
}

#[derive(Default)]
struct NumList {
    num_id: u32,
    fmts: BTreeMap<u8, String>,
    start: Option<u32>,
}

impl Ctx {
    fn rel(&mut self, kind: &str, target: &str, external: bool) -> String {
        self.next_rel += 1;
        let id = format!("rId{}", self.next_rel);
        let mode = if external { r#" TargetMode="External""# } else { "" };
        let _ = write!(self.rels, r#"<Relationship Id="{id}" Type="{REL}/{kind}" Target="{}"{mode}/>"#, esc(target));
        id
    }
}

pub fn write(doc: &Doc) -> Result<Vec<u8>, String> {
    let mut cx = Ctx::default();
    cx.rel("styles", "styles.xml", false);
    cx.rel("numbering", "numbering.xml", false);
    cx.rel("settings", "settings.xml", false);

    let text_width = doc.page.w - doc.page.left - doc.page.right;
    let mut body = String::new();
    blocks(&mut body, &mut cx, &doc.blocks, false, text_width)?;

    let mut refs = String::new();
    let has_header = !doc.header.trim().is_empty();
    let has_footer = doc.page_numbers || !doc.footer.trim().is_empty();
    if has_header {
        let id = cx.rel("header", "header1.xml", false);
        let _ = write!(refs, r#"<w:headerReference w:type="default" r:id="{id}"/>"#);
    }
    if has_footer {
        let id = cx.rel("footer", "footer1.xml", false);
        let _ = write!(refs, r#"<w:footerReference w:type="default" r:id="{id}"/>"#);
    }
    let p = &doc.page;
    let orient = if p.w > p.h { r#" w:orient="landscape""# } else { "" };
    let document = format!(
        r#"{DECL}<w:document {NS}><w:body>{body}<w:sectPr>{refs}<w:pgSz w:w="{}" w:h="{}"{orient}/><w:pgMar w:top="{}" w:right="{}" w:bottom="{}" w:left="{}" w:header="{}" w:footer="{}" w:gutter="0"/></w:sectPr></w:body></w:document>"#,
        tw(p.w), tw(p.h), tw(p.top), tw(p.right), tw(p.bottom), tw(p.left),
        tw((p.top / 2.0).min(36.0)), tw((p.bottom / 2.0).min(36.0)),
    );

    let mut types = format!(
        r#"{DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>"#
    );
    for (ext, mime) in &cx.exts {
        let _ = write!(types, r#"<Default Extension="{ext}" ContentType="{mime}"/>"#);
    }
    let mut parts = vec![("document", "document.main"), ("styles", "styles"), ("numbering", "numbering"), ("settings", "settings")];
    if has_header {
        parts.push(("header1", "header"));
    }
    if has_footer {
        parts.push(("footer1", "footer"));
    }
    for (part, kind) in parts {
        let _ = write!(types, r#"<Override PartName="/word/{part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml"/>"#);
    }
    types.push_str("</Types>");

    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opt = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut add = |name: &str, data: &[u8]| -> Result<(), String> {
        zip.start_file(name, opt).map_err(|e| e.to_string())?;
        zip.write_all(data).map_err(|e| e.to_string())
    };
    const PKG: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
    add("[Content_Types].xml", types.as_bytes())?;
    add("_rels/.rels", format!(r#"{DECL}<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>"#).as_bytes())?;
    add("word/document.xml", document.as_bytes())?;
    add("word/_rels/document.xml.rels", format!(r#"{DECL}<Relationships xmlns="{PKG}">{}</Relationships>"#, cx.rels).as_bytes())?;
    add("word/styles.xml", styles_xml().as_bytes())?;
    add("word/numbering.xml", numbering_xml(&cx.nums).as_bytes())?;
    add("word/settings.xml", format!(r#"{DECL}<w:settings {NS}><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>"#).as_bytes())?;
    if has_header {
        add("word/header1.xml", format!(r#"{DECL}<w:hdr {NS}><w:p>{MARGIN_PPR}{}</w:p></w:hdr>"#, text_run("", &doc.header)).as_bytes())?;
    }
    if has_footer {
        add("word/footer1.xml", footer_xml(doc, text_width).as_bytes())?;
    }
    for (name, data) in &cx.media {
        add(&format!("word/{name}"), data)?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

const MARGIN_PPR: &str = r#"<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>"#;

fn footer_xml(doc: &Doc, width: f64) -> String {
    const NUM: &str = r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>"#;
    let text = doc.footer.trim();
    let inner = match (text.is_empty(), doc.page_numbers) {
        (true, _) => format!(r#"<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>{NUM}"#),
        (false, false) => format!("{MARGIN_PPR}{}", text_run("", text)),
        (false, true) => format!(
            r#"<w:pPr><w:tabs><w:tab w:val="right" w:pos="{}"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>{}<w:r><w:tab/></w:r>{NUM}"#,
            tw(width),
            text_run("", text)
        ),
    };
    format!(r#"{DECL}<w:ftr {NS}><w:p>{inner}</w:p></w:ftr>"#)
}

fn blocks(o: &mut String, cx: &mut Ctx, list: &[Block], in_cell: bool, width: f64) -> Result<(), String> {
    for b in list {
        match b {
            Block::Para(p) => para(o, cx, p, in_cell)?,
            Block::Table(t) => table(o, cx, t, width)?,
        }
    }
    // Word requires a paragraph after the last table, in the body and in every cell.
    if !matches!(list.last(), Some(Block::Para(_))) {
        o.push_str("<w:p/>");
    }
    Ok(())
}

fn para(o: &mut String, cx: &mut Ctx, p: &Para, in_cell: bool) -> Result<(), String> {
    let st = style(&p.style);
    o.push_str("<w:p><w:pPr>");
    if st.id != "normal" {
        let _ = write!(o, r#"<w:pStyle w:val="{}"/>"#, st.word_id);
    }
    if p.page_break {
        o.push_str("<w:pageBreakBefore/>");
    }
    if let Some(l) = &p.list {
        let level = l.level.min(8);
        let num_id = if l.kind == "number" {
            let next = cx.nums.len() as u32 + 2;
            let e = cx.nums.entry(l.id).or_insert_with(|| NumList { num_id: next, ..Default::default() });
            if let Some(f) = &l.fmt {
                e.fmts.entry(level).or_insert_with(|| f.clone());
            }
            if level == 0 && e.start.is_none() {
                e.start = l.start;
            }
            e.num_id
        } else {
            1
        };
        let _ = write!(o, r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num_id}"/></w:numPr>"#);
    }
    let after = p.after.or_else(|| {
        let d = default_after(st, p.list.is_some(), in_cell);
        (d != st.after).then_some(d)
    });
    let mut sp = String::new();
    if let Some(v) = p.before {
        let _ = write!(sp, r#" w:before="{}""#, tw(v));
    }
    if let Some(v) = after {
        let _ = write!(sp, r#" w:after="{}""#, tw(v));
    }
    if let Some(v) = p.line_pt {
        let _ = write!(sp, r#" w:line="{}" w:lineRule="exact""#, tw(v));
    } else if let Some(v) = p.line {
        let _ = write!(sp, r#" w:line="{}" w:lineRule="auto""#, (v * 240.0).round() as i64);
    }
    if !sp.is_empty() {
        let _ = write!(o, "<w:spacing{sp}/>");
    }
    // List indents come from numbering.xml.
    if p.list.is_none() && (p.left.is_some() || p.first.is_some()) {
        o.push_str("<w:ind");
        if let Some(v) = p.left {
            let _ = write!(o, r#" w:left="{}""#, tw(v));
        }
        match p.first {
            Some(v) if v < 0.0 => { let _ = write!(o, r#" w:hanging="{}""#, tw(-v)); }
            Some(v) => { let _ = write!(o, r#" w:firstLine="{}""#, tw(v)); }
            None => {}
        }
        o.push_str("/>");
    }
    if let Some(a) = &p.align {
        let v = match a.as_str() {
            "center" => "center",
            "right" => "right",
            "justify" => "both",
            _ => "left",
        };
        let _ = write!(o, r#"<w:jc w:val="{v}"/>"#);
    }
    o.push_str("</w:pPr>");
    for r in &p.runs {
        match r {
            Inline::Break => o.push_str("<w:r><w:br/></w:r>"),
            Inline::Image(im) => image(o, cx, im)?,
            Inline::Text(t) => run(o, cx, t),
        }
    }
    o.push_str("</w:p>");
    Ok(())
}

fn text_run(rpr: &str, text: &str) -> String {
    let mut o = format!("<w:r>{rpr}");
    for (li, line) in text.split('\n').enumerate() {
        if li > 0 {
            o.push_str("<w:br/>");
        }
        for (ti, part) in line.split('\t').enumerate() {
            if ti > 0 {
                o.push_str("<w:tab/>");
            }
            if !part.is_empty() {
                let _ = write!(o, r#"<w:t xml:space="preserve">{}</w:t>"#, esc(part));
            }
        }
    }
    o.push_str("</w:r>");
    o
}

fn run(o: &mut String, cx: &mut Ctx, r: &Run) {
    let mut p = String::new();
    if r.link.is_some() {
        p.push_str(r#"<w:rStyle w:val="Hyperlink"/>"#);
    }
    if let Some(f) = &r.font {
        let f = esc(f);
        let _ = write!(p, r#"<w:rFonts w:ascii="{f}" w:hAnsi="{f}" w:eastAsia="{f}" w:cs="{f}"/>"#);
    }
    let mut flag = |tag: &str, v: Option<bool>| match v {
        Some(true) => { let _ = write!(p, "<w:{tag}/>"); }
        Some(false) => { let _ = write!(p, r#"<w:{tag} w:val="0"/>"#); }
        None => {}
    };
    flag("b", r.b);
    flag("i", r.i);
    flag("strike", r.s);
    if let Some(c) = r.color.as_deref().and_then(hex) {
        let _ = write!(p, r#"<w:color w:val="{c}"/>"#);
    }
    if let Some(s) = r.size {
        let half = (s * 2.0).round().clamp(2.0, 3276.0) as i64;
        let _ = write!(p, r#"<w:sz w:val="{half}"/><w:szCs w:val="{half}"/>"#);
    }
    let hl = r.hl.as_deref().and_then(hex);
    let named = hl.as_deref().and_then(|h| HIGHLIGHTS.iter().find(|(_, v)| *v == h));
    if let Some((name, _)) = named {
        let _ = write!(p, r#"<w:highlight w:val="{name}"/>"#);
    }
    match r.u {
        Some(true) => p.push_str(r#"<w:u w:val="single"/>"#),
        Some(false) => p.push_str(r#"<w:u w:val="none"/>"#),
        None => {}
    }
    if let (Some(h), None) = (&hl, named) {
        let _ = write!(p, r#"<w:shd w:val="clear" w:color="auto" w:fill="{h}"/>"#);
    }
    match r.va.as_deref() {
        Some("sub") => p.push_str(r#"<w:vertAlign w:val="subscript"/>"#),
        Some("sup") => p.push_str(r#"<w:vertAlign w:val="superscript"/>"#),
        _ => {}
    }
    let rpr = if p.is_empty() { p } else { format!("<w:rPr>{p}</w:rPr>") };
    let text = text_run(&rpr, &r.text);
    match &r.link {
        Some(url) => {
            let id = cx.rel("hyperlink", url, true);
            let _ = write!(o, r#"<w:hyperlink r:id="{id}">{text}</w:hyperlink>"#);
        }
        None => o.push_str(&text),
    }
}

pub const HIGHLIGHTS: &[(&str, &str)] = &[
    ("yellow", "FFFF00"), ("green", "00FF00"), ("cyan", "00FFFF"), ("magenta", "FF00FF"),
    ("blue", "0000FF"), ("red", "FF0000"), ("darkBlue", "000080"), ("darkCyan", "008080"),
    ("darkGreen", "008000"), ("darkMagenta", "800080"), ("darkRed", "800000"), ("darkYellow", "808000"),
    ("darkGray", "808080"), ("lightGray", "C0C0C0"), ("black", "000000"), ("white", "FFFFFF"),
];

pub const IMAGE_TYPES: &[(&str, &str)] = &[
    ("png", "image/png"), ("jpeg", "image/jpeg"), ("jpg", "image/jpeg"), ("gif", "image/gif"),
    ("bmp", "image/bmp"), ("webp", "image/webp"), ("svg", "image/svg+xml"), ("tiff", "image/tiff"),
    ("tif", "image/tiff"), ("emf", "image/x-emf"), ("wmf", "image/x-wmf"),
];

fn image(o: &mut String, cx: &mut Ctx, im: &Image) -> Result<(), String> {
    let (ext, mime) = IMAGE_TYPES
        .iter()
        .find(|(_, m)| *m == im.mime)
        .ok_or_else(|| format!("Pictures of type {} can't be saved.", im.mime))?;
    let bytes = STANDARD.decode(&im.data).map_err(|_| "A picture in the document is damaged.".to_string())?;
    let n = cx.media.len() + 1;
    let name = format!("media/image{n}.{ext}");
    cx.exts.insert(ext, mime);
    let id = cx.rel("image", &name, false);
    cx.media.push((name, bytes));
    let (w, h) = ((im.w.max(1.0) * 12700.0) as i64, (im.h.max(1.0) * 12700.0) as i64);
    let alt = esc(&im.alt);
    let _ = write!(
        o,
        r#"<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{w}" cy="{h}"/><wp:docPr id="{n}" name="Picture {n}" descr="{alt}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{n}" name="Picture {n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"#
    );
    Ok(())
}

fn table(o: &mut String, cx: &mut Ctx, t: &Table, width: f64) -> Result<(), String> {
    // Place every cell on a grid so that row spans become Word's vMerge cells.
    let nrows = t.rows.len();
    let mut grid: Vec<Vec<Option<(usize, usize)>>> = vec![vec![]; nrows];
    let mut starts = BTreeMap::new();
    for (r, row) in t.rows.iter().enumerate() {
        let mut c = 0;
        for (i, cell) in row.cells.iter().enumerate() {
            while grid[r].get(c).copied().flatten().is_some() {
                c += 1;
            }
            starts.insert((r, i), c);
            let cs = cell.colspan.clamp(1, 63) as usize;
            for rr in r..(r + cell.rowspan.max(1) as usize).min(nrows) {
                if grid[rr].len() < c + cs {
                    grid[rr].resize(c + cs, None);
                }
                for cc in c..c + cs {
                    grid[rr][cc] = Some((r, i));
                }
            }
            c += cs;
        }
    }
    let ncols = grid.iter().map(Vec::len).max().unwrap_or(0);
    if ncols == 0 {
        return Ok(());
    }
    let cols: Vec<f64> = if t.cols.len() == ncols && t.cols.iter().all(|w| *w > 0.0) {
        t.cols.clone()
    } else {
        vec![width / ncols as f64; ncols]
    };
    o.push_str("<w:tbl><w:tblPr>");
    if t.borders {
        o.push_str(r#"<w:tblStyle w:val="TableGrid"/>"#);
    }
    let _ = write!(o, r#"<w:tblW w:w="{}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>"#, tw(cols.iter().sum()));
    for w in &cols {
        let _ = write!(o, r#"<w:gridCol w:w="{}"/>"#, tw(*w));
    }
    o.push_str("</w:tblGrid>");
    for (r, line) in grid.iter().enumerate() {
        o.push_str("<w:tr>");
        let mut c = 0;
        while c < ncols {
            let Some((or, oi)) = line.get(c).copied().flatten() else {
                let _ = write!(o, r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/></w:tcPr><w:p/></w:tc>"#, tw(cols[c]));
                c += 1;
                continue;
            };
            let cell = &t.rows[or].cells[oi];
            let start = starts[&(or, oi)];
            let cs = (cell.colspan.clamp(1, 63) as usize).min(ncols - start);
            let w: f64 = cols[start..start + cs].iter().sum();
            let _ = write!(o, r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/>"#, tw(w));
            if cs > 1 {
                let _ = write!(o, r#"<w:gridSpan w:val="{cs}"/>"#);
            }
            if cell.rowspan > 1 {
                o.push_str(if or == r { r#"<w:vMerge w:val="restart"/>"# } else { "<w:vMerge/>" });
            }
            if let Some(bg) = cell.bg.as_deref().and_then(hex) {
                let _ = write!(o, r#"<w:shd w:val="clear" w:color="auto" w:fill="{bg}"/>"#);
            }
            o.push_str("</w:tcPr>");
            if or == r {
                blocks(o, cx, &cell.blocks, true, w - 10.8)?;
            } else {
                o.push_str("<w:p/>");
            }
            o.push_str("</w:tc>");
            c = start + cs;
        }
        o.push_str("</w:tr>");
    }
    o.push_str("</w:tbl>");
    Ok(())
}

fn styles_xml() -> String {
    let n = &STYLES[0];
    let mut o = format!(
        r#"{DECL}<w:styles {NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{f}" w:hAnsi="{f}" w:eastAsia="{f}" w:cs="{f}"/><w:sz w:val="{s}"/><w:szCs w:val="{s}"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>"#,
        f = n.font,
        s = (n.size * 2.0) as i64
    );
    for s in STYLES {
        let normal = s.id == "normal";
        let _ = write!(
            o,
            r#"<w:style w:type="paragraph"{} w:styleId="{}"><w:name w:val="{}"/>{}<w:qFormat/><w:pPr>{}<w:spacing w:before="{}" w:after="{}" w:line="{}" w:lineRule="auto"/><w:ind w:left="{}"/>{}</w:pPr><w:rPr><w:rFonts w:ascii="{f}" w:hAnsi="{f}" w:eastAsia="{f}" w:cs="{f}"/>{}{}{}<w:sz w:val="{z}"/><w:szCs w:val="{z}"/></w:rPr></w:style>"#,
            if normal { r#" w:default="1""# } else if s.id == "code" { r#" w:customStyle="1""# } else { "" },
            s.word_id,
            s.word_name,
            if normal { "" } else { r#"<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>"# },
            if s.id.starts_with('h') { "<w:keepNext/>" } else { "" },
            tw(s.before),
            tw(s.after),
            (s.line * 240.0).round() as i64,
            tw(s.left),
            match s.id { "h1" => r#"<w:outlineLvl w:val="0"/>"#, "h2" => r#"<w:outlineLvl w:val="1"/>"#, "h3" => r#"<w:outlineLvl w:val="2"/>"#, "h4" => r#"<w:outlineLvl w:val="3"/>"#, _ => "" },
            if s.b { "<w:b/>" } else { "" },
            if s.i { "<w:i/>" } else { "" },
            s.color.and_then(hex).map(|c| format!(r#"<w:color w:val="{c}"/>"#)).unwrap_or_default(),
            f = s.font,
            z = (s.size * 2.0) as i64,
        );
    }
    o.push_str(r#"<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>"#);
    for side in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        let _ = write!(o, r#"<w:{side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>"#);
    }
    o.push_str("</w:tblBorders></w:tblPr></w:style></w:styles>");
    o
}

fn numbering_xml(nums: &BTreeMap<u32, NumList>) -> String {
    let mut o = format!("{DECL}<w:numbering {NS}>");
    let level = |o: &mut String, lvl: u8, start: u32, fmt: &str, text: &str| {
        let _ = write!(
            o,
            r#"<w:lvl w:ilvl="{lvl}"><w:start w:val="{start}"/><w:numFmt w:val="{}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="360"/></w:pPr></w:lvl>"#,
            esc(fmt),
            720 * (lvl as i64 + 1)
        );
    };
    o.push_str(r#"<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>"#);
    for l in 0..9 {
        level(&mut o, l, 1, "bullet", ["\u{2022}", "\u{25E6}", "\u{25AA}"][l as usize % 3]);
    }
    o.push_str("</w:abstractNum>");
    for n in nums.values() {
        let _ = write!(o, r#"<w:abstractNum w:abstractNumId="{}"><w:multiLevelType w:val="multilevel"/>"#, n.num_id);
        for l in 0..9u8 {
            let fmt = n.fmts.get(&l).map(String::as_str).unwrap_or(default_fmt(l));
            level(&mut o, l, if l == 0 { n.start.unwrap_or(1) } else { 1 }, fmt, &format!("%{}.", l + 1));
        }
        o.push_str("</w:abstractNum>");
    }
    for id in std::iter::once(1).chain(nums.values().map(|n| n.num_id)) {
        let _ = write!(o, r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{id}"/></w:num>"#);
    }
    o.push_str("</w:numbering>");
    o
}
