//! The document model shared by the .docx engine and the editor page.
//! All lengths are in points. `None` always means "whatever the paragraph style says".

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Doc {
    pub page: Page,
    pub header: String,
    pub footer: String,
    pub page_numbers: bool,
    pub blocks: Vec<Block>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Page {
    pub w: f64,
    pub h: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

impl Default for Page {
    fn default() -> Self {
        Page { w: 595.3, h: 841.9, top: 72.0, right: 72.0, bottom: 72.0, left: 72.0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Block {
    Para(Para),
    Table(Table),
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Para {
    pub style: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list: Option<List>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<f64>,
    /// First-line indent; negative is a hanging indent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<f64>,
    /// Line spacing as a multiple of single spacing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<f64>,
    /// Exact line height; wins over `line`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_pt: Option<f64>,
    pub page_break: bool,
    pub runs: Vec<Inline>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct List {
    /// "bullet" or "number"
    pub kind: String,
    pub level: u8,
    /// Items sharing an id keep counting together even when text separates them.
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fmt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Inline {
    Text(Run),
    Image(Image),
    Break,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Run {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub b: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub i: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub u: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub s: Option<bool>,
    /// "sub" or "sup"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub va: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    /// "#rrggbb"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hl: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Image {
    pub mime: String,
    /// base64
    pub data: String,
    pub w: f64,
    pub h: f64,
    pub alt: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Table {
    pub borders: bool,
    pub cols: Vec<f64>,
    pub rows: Vec<Row>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Row {
    pub cells: Vec<Cell>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Cell {
    pub colspan: u32,
    pub rowspan: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
    pub blocks: Vec<Block>,
}

impl Default for Cell {
    fn default() -> Self {
        Cell { colspan: 1, rowspan: 1, bg: None, blocks: vec![] }
    }
}

/// A built-in paragraph style. This table is the single source of truth:
/// it becomes styles.xml when saving and CSS in the editor.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    pub id: &'static str,
    pub label: &'static str,
    #[serde(skip)]
    pub word_id: &'static str,
    #[serde(skip)]
    pub word_name: &'static str,
    pub font: &'static str,
    pub size: f64,
    pub b: bool,
    pub i: bool,
    pub color: Option<&'static str>,
    pub left: f64,
    pub before: f64,
    pub after: f64,
    pub line: f64,
}

const NORMAL: Style = Style {
    id: "normal",
    label: "Normal text",
    word_id: "Normal",
    word_name: "Normal",
    font: "Calibri",
    size: 11.0,
    b: false,
    i: false,
    color: None,
    left: 0.0,
    before: 0.0,
    after: 8.0,
    line: 1.15,
};

pub const STYLES: &[Style] = &[
    NORMAL,
    Style { id: "title", label: "Title", word_id: "Title", word_name: "Title", size: 28.0, b: true, after: 4.0, line: 1.0, ..NORMAL },
    Style { id: "subtitle", label: "Subtitle", word_id: "Subtitle", word_name: "Subtitle", size: 14.0, color: Some("#595959"), after: 14.0, line: 1.0, ..NORMAL },
    Style { id: "h1", label: "Heading 1", word_id: "Heading1", word_name: "heading 1", size: 20.0, b: true, before: 18.0, after: 6.0, line: 1.0, ..NORMAL },
    Style { id: "h2", label: "Heading 2", word_id: "Heading2", word_name: "heading 2", size: 15.0, b: true, before: 14.0, after: 4.0, line: 1.0, ..NORMAL },
    Style { id: "h3", label: "Heading 3", word_id: "Heading3", word_name: "heading 3", size: 12.0, b: true, before: 12.0, after: 4.0, line: 1.0, ..NORMAL },
    Style { id: "h4", label: "Heading 4", word_id: "Heading4", word_name: "heading 4", b: true, i: true, before: 10.0, after: 2.0, line: 1.0, ..NORMAL },
    Style { id: "quote", label: "Quote", word_id: "Quote", word_name: "Quote", i: true, color: Some("#505050"), left: 28.0, before: 6.0, after: 10.0, ..NORMAL },
    Style { id: "code", label: "Code", word_id: "Code", word_name: "Code", font: "Consolas", size: 10.0, after: 0.0, line: 1.0, ..NORMAL },
];

pub fn style(id: &str) -> &'static Style {
    STYLES.iter().find(|s| s.id == id).unwrap_or(&STYLES[0])
}

/// Space after a paragraph that sets none itself. Lists and table cells are tighter.
pub fn default_after(style: &Style, in_list: bool, in_cell: bool) -> f64 {
    if style.id != "normal" {
        style.after
    } else if in_cell {
        0.0
    } else if in_list {
        3.0
    } else {
        style.after
    }
}

pub const LIST_FORMATS: [&str; 3] = ["decimal", "lowerLetter", "lowerRoman"];

pub fn default_fmt(level: u8) -> &'static str {
    LIST_FORMATS[level as usize % 3]
}
