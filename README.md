# Folio

A free word processor for Windows, written in Rust. It opens and saves normal Word `.docx` files, so you can trade documents with people who use Word.

## Run it

Double-click `Folio.exe`. It is a single file with no installer. It needs the WebView2 runtime, which is part of Windows 11 and most Windows 10 PCs.

To open a Word file with it: right-click the file, choose **Open with**, then pick `Folio.exe`.

## What it does

- Real pages, with paper size, margins, header, footer and page numbers
- Styles, fonts, sizes, colors, highlight, alignment, spacing
- Bulleted and numbered lists (type `* ` or `1. ` to start one)
- Tables, pictures, links, page breaks
- Find and replace, undo and redo, spell check, word count, zoom, dark mode
- Saves `.docx` and `.txt`, exports PDF, prints
- Keeps a recovery copy every few seconds and offers it back after a crash

## What it can't do

Comments, tracked changes, footnotes, equations, charts, text boxes, columns and mail merge. If a file contains something Folio can't keep, it says so when you open it, and Save asks for a new file name so the original is never damaged.

## Build it

Needs [Rust](https://rustup.rs) and the Microsoft C++ Build Tools.

```powershell
cargo build --release
cargo test
```

## Where things are

| Path | What |
| --- | --- |
| `src/model.rs` | The document model and the built-in paragraph styles |
| `src/docx_read.rs`, `src/docx_write.rs` | Word file support |
| `src/main.rs` | Window, dialogs, saving, PDF |
| `src/store.rs` | Settings, recent files, crash recovery |
| `ui/` | The editing surface and toolbar, built into the exe |
