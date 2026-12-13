//! Window, file access and dialogs. The page in ui/ is the editor; it talks to this
//! side with small JSON messages and never touches the disk itself.
#![windows_subsystem = "windows"]

mod store;

use base64::{engine::general_purpose::STANDARD, Engine};
use folio::{docx_read, docx_write, model::*};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use store::Store;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    window::{Icon, Theme, Window, WindowBuilder},
};
use wry::{http, WebContext, WebView, WebViewBuilder};

#[cfg(windows)]
use tao::platform::windows::IconExtWindows;
#[cfg(windows)]
use wry::{WebViewBuilderExtWindows, WebViewExtWindows};

enum Ev {
    /// A message from the page.
    Page(String),
    /// A message for the page.
    Send(Value),
    /// Print the page into this file.
    Pdf(PathBuf),
    Title(String),
}

fn asset(path: &str) -> Option<(&'static str, &'static str)> {
    Some(match path {
        "/" | "/index.html" => ("text/html", include_str!("../ui/index.html")),
        "/style.css" => ("text/css", include_str!("../ui/style.css")),
        "/convert.js" => ("text/javascript", include_str!("../ui/convert.js")),
        "/editor.js" => ("text/javascript", include_str!("../ui/editor.js")),
        "/app.js" => ("text/javascript", include_str!("../ui/app.js")),
        _ => return None,
    })
}

fn main() {
    let store = Arc::new(Mutex::new(Store::open()));
    let event_loop = EventLoopBuilder::<Ev>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let (w, h, max, theme) = {
        let s = &store.lock().unwrap().settings;
        (s.width, s.height, s.maximized, s.theme.clone())
    };
    let window = WindowBuilder::new()
        .with_title("Folio")
        .with_inner_size(LogicalSize::new(w, h))
        .with_min_inner_size(LogicalSize::new(560.0, 420.0))
        .with_maximized(max)
        .with_theme(window_theme(&theme))
        .with_window_icon(Icon::from_resource(1, None).ok())
        .build(&event_loop)
        .expect("could not create the window");

    let mut context = WebContext::new(Some(store.lock().unwrap().dir.join("webview")));
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("folio".into(), |_, req| {
            let (status, mime, body) = match asset(req.uri().path()) {
                Some((m, b)) => (200, m, b),
                None => (404, "text/plain", ""),
            };
            http::Response::builder()
                .status(status)
                .header("Content-Type", format!("{mime}; charset=utf-8"))
                .body(Cow::Borrowed(body.as_bytes()))
                .unwrap()
        })
        .with_url("folio://app/")
        // The editor page is the only thing ever shown in this window.
        .with_navigation_handler(|url| url.starts_with("folio://") || url.starts_with("https://folio."))
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_ipc_handler({
            let proxy = proxy.clone();
            move |req| {
                let _ = proxy.send_event(Ev::Page(req.into_body()));
            }
        })
        .with_devtools(cfg!(debug_assertions))
        .with_hotkeys_zoom(false)
        .with_browser_accelerator_keys(false)
        // A secure origin, so the page may use the clipboard.
        .with_https_scheme(true)
        .build(&window);
    let webview = match webview {
        Ok(v) => v,
        Err(e) => {
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Error)
                .set_title("Folio can't start")
                .set_description(format!("Folio needs the Microsoft Edge WebView2 Runtime, which is free from Microsoft and part of Windows 11.\n\n{e}"))
                .show();
            return;
        }
    };

    let mut dirty = false;
    let mut ready = false;
    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        // The web context must live as long as the view.
        let _ = &context;
        match event {
            Event::UserEvent(Ev::Send(v)) => send(&webview, &v),
            Event::UserEvent(Ev::Title(t)) => window.set_title(&t),
            Event::UserEvent(Ev::Pdf(path)) => export_pdf(&webview, path, proxy.clone()),
            Event::UserEvent(Ev::Page(body)) => {
                let Ok(m) = serde_json::from_str::<Value>(&body) else { return };
                match m["cmd"].as_str().unwrap_or("") {
                    "ready" => {
                        ready = true;
                        start(&store, &proxy);
                        let _ = webview.focus();
                    }
                    "dirty" => dirty = m["dirty"] == true,
                    "quit" => {
                        remember_window(&store, &window);
                        store.lock().unwrap().clear_recovery();
                        *flow = ControlFlow::Exit;
                    }
                    "theme" => {
                        let t = m["theme"].as_str().unwrap_or("system").to_string();
                        window.set_theme(window_theme(&t));
                        let mut s = store.lock().unwrap();
                        s.settings.theme = t;
                        s.save();
                    }
                    cmd => command(cmd.to_string(), m, &store, &window, &proxy),
                }
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                if dirty && ready {
                    send(&webview, &json!({ "type": "closeRequested" }));
                } else {
                    remember_window(&store, &window);
                    store.lock().unwrap().clear_recovery();
                    *flow = ControlFlow::Exit;
                }
            }
            Event::WindowEvent { event: WindowEvent::Focused(true), .. } if ready => {
                let _ = webview.focus();
            }
            _ => {}
        }
    });
}

fn window_theme(name: &str) -> Option<Theme> {
    match name {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

fn remember_window(store: &Mutex<Store>, window: &Window) {
    let mut s = store.lock().unwrap();
    s.settings.maximized = window.is_maximized();
    if !window.is_maximized() && !window.is_minimized() {
        let size = window.inner_size().to_logical::<f64>(window.scale_factor());
        s.settings.width = size.width;
        s.settings.height = size.height;
    }
    s.save();
}

fn send(webview: &WebView, v: &Value) {
    let _ = webview.evaluate_script(&format!("folio.receive({v})"));
}

/// First message to the page: styles, settings, and whatever should be open.
fn start(store: &Arc<Mutex<Store>>, proxy: &EventLoopProxy<Ev>) {
    let mut s = store.lock().unwrap();
    let _ = proxy.send_event(Ev::Send(json!({
        "type": "init",
        "styles": STYLES,
        "theme": s.settings.theme,
        "recent": s.recent(),
    })));
    // A file the user asked for comes first; recovered work waits for the next plain start.
    if let Some(path) = std::env::args_os().nth(1) {
        open_in_background(PathBuf::from(path), store.clone(), proxy.clone());
    } else if let Some(r) = s.take_orphan() {
        let _ = proxy.send_event(Ev::Send(json!({ "type": "recovered", "data": r })));
    }
    let proxy = proxy.clone();
    std::thread::spawn(move || {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let mut names: Vec<&str> = db
            .faces()
            .filter_map(|f| f.families.first().map(|n| n.0.as_str()))
            .filter(|n| !n.starts_with('@') && !n.starts_with('.'))
            .collect();
        names.sort_by_key(|n| n.to_lowercase());
        names.dedup();
        let _ = proxy.send_event(Ev::Send(json!({ "type": "fonts", "names": names })));
    });
}

/// Commands that touch the disk run on their own thread so the window never freezes.
fn command(cmd: String, mut m: Value, store: &Arc<Mutex<Store>>, window: &Window, proxy: &EventLoopProxy<Ev>) {
    let (store, proxy) = (store.clone(), proxy.clone());
    let dialog = rfd::FileDialog::new().set_parent(window);
    let text = |k: &str| m[k].as_str().unwrap_or("").to_string();
    match cmd.as_str() {
        "title" => {
            let _ = proxy.send_event(Ev::Title(text("title")));
        }
        "open" => {
            std::thread::spawn(move || {
                let picked = dialog
                    .add_filter("Documents", &["docx", "docm", "dotx", "txt", "md"])
                    .add_filter("All files", &["*"])
                    .pick_file();
                if let Some(path) = picked {
                    open(&path, &store, &proxy);
                }
            });
        }
        "openRecent" => open_in_background(PathBuf::from(text("path")), store, proxy),
        "openBytes" => {
            let (name, data) = (text("name"), text("data"));
            std::thread::spawn(move || {
                let r = STANDARD.decode(data).map_err(|e| e.to_string()).and_then(|b| parse(&name, &b));
                let _ = proxy.send_event(Ev::Send(loaded(r, &name, None)));
            });
        }
        "save" => {
            std::thread::spawn(move || {
                let reply = match save(&mut m, dialog) {
                    Ok(Some(path)) => {
                        let mut s = store.lock().unwrap();
                        s.add_recent(&path);
                        s.clear_recovery();
                        json!({ "type": "saved", "path": path.to_string_lossy(), "name": file_name(&path), "recent": s.recent() })
                    }
                    Ok(None) => json!({ "type": "saveCancelled" }),
                    Err(e) => json!({ "type": "saveFailed", "message": e }),
                };
                let _ = proxy.send_event(Ev::Send(reply));
            });
        }
        "pdf" => {
            let name = text("name");
            std::thread::spawn(move || {
                let picked = dialog.add_filter("PDF", &["pdf"]).set_file_name(format!("{name}.pdf")).save_file();
                let _ = proxy.send_event(match picked {
                    Some(path) => Ev::Pdf(path),
                    None => Ev::Send(json!({ "type": "pdfDone", "cancelled": true })),
                });
            });
        }
        "autosave" => {
            let data = m["data"].take();
            std::thread::spawn(move || store.lock().unwrap().write_recovery(&data));
        }
        "clearRecovery" => store.lock().unwrap().clear_recovery(),
        "link" => {
            let url = text("url");
            if docx_read::safe_link(&url) {
                let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url.trim()]).spawn();
            }
        }
        _ => {}
    }
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn open_in_background(path: PathBuf, store: Arc<Mutex<Store>>, proxy: EventLoopProxy<Ev>) {
    std::thread::spawn(move || open(&path, &store, &proxy));
}

fn open(path: &Path, store: &Mutex<Store>, proxy: &EventLoopProxy<Ev>) {
    let path = std::path::absolute(path).unwrap_or(path.to_path_buf());
    let name = file_name(&path);
    let result = std::fs::read(&path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("{name} isn't there any more. It may have been moved, renamed or deleted."),
            _ => format!("{name} couldn't be read: {e}"),
        })
        .and_then(|b| parse(&name, &b));
    let mut s = store.lock().unwrap();
    if result.is_ok() {
        s.add_recent(&path);
    } else if !path.exists() {
        s.remove_recent(&path);
    }
    let mut msg = loaded(result, &name, Some(&path));
    msg["recent"] = json!(s.recent());
    let _ = proxy.send_event(Ev::Send(msg));
}

fn loaded(r: Result<docx_read::Loaded, String>, name: &str, path: Option<&Path>) -> Value {
    match r {
        Ok(l) => json!({ "type": "loaded", "doc": l.doc, "warnings": l.warnings, "name": name, "path": path.map(|p| p.to_string_lossy()) }),
        Err(e) => json!({ "type": "openFailed", "message": e }),
    }
}

fn is_text(name: &str) -> bool {
    let n = name.to_lowercase();
    n.ends_with(".txt") || n.ends_with(".md")
}

fn parse(name: &str, bytes: &[u8]) -> Result<docx_read::Loaded, String> {
    if !is_text(name) {
        return docx_read::read(bytes);
    }
    let utf16 = |f: fn([u8; 2]) -> u16| String::from_utf16_lossy(&bytes[2..].chunks_exact(2).map(|c| f([c[0], c[1]])).collect::<Vec<_>>());
    let text = match bytes.get(..2) {
        Some([0xFF, 0xFE]) => utf16(u16::from_le_bytes),
        Some([0xFE, 0xFF]) => utf16(u16::from_be_bytes),
        _ => match std::str::from_utf8(bytes) {
            Ok(s) => s.trim_start_matches('\u{FEFF}').to_string(),
            Err(_) => bytes.iter().map(|b| *b as char).collect(),
        },
    };
    let mut lines: Vec<&str> = text.split('\n').map(|l| l.trim_end_matches('\r')).collect();
    if lines.len() > 1 && lines.last() == Some(&"") {
        lines.pop();
    }
    let blocks = lines
        .into_iter()
        .map(|l| {
            let runs = if l.is_empty() { vec![] } else { vec![Inline::Text(Run { text: l.into(), ..Default::default() })] };
            Block::Para(Para { style: "normal".into(), after: Some(0.0), runs, ..Default::default() })
        })
        .collect();
    Ok(docx_read::Loaded { doc: Doc { blocks, ..Default::default() }, warnings: vec![] })
}

fn plain_text(blocks: &[Block], out: &mut String) {
    for b in blocks {
        match b {
            Block::Para(p) => {
                for r in &p.runs {
                    match r {
                        Inline::Text(t) => out.push_str(&t.text),
                        Inline::Break => out.push_str("\r\n"),
                        Inline::Image(_) => {}
                    }
                }
                out.push_str("\r\n");
            }
            Block::Table(t) => {
                for row in &t.rows {
                    let cells: Vec<String> = row
                        .cells
                        .iter()
                        .map(|c| {
                            let mut s = String::new();
                            plain_text(&c.blocks, &mut s);
                            s.trim_end().replace("\r\n", " ")
                        })
                        .collect();
                    out.push_str(&cells.join("\t"));
                    out.push_str("\r\n");
                }
            }
        }
    }
}

/// Ok(None) means the user cancelled the dialog.
fn save(m: &mut Value, dialog: rfd::FileDialog) -> Result<Option<PathBuf>, String> {
    let doc: Doc = serde_json::from_value(m["doc"].take()).map_err(|e| format!("The document couldn't be prepared for saving: {e}"))?;
    let path = match m["path"].as_str() {
        Some(p) => PathBuf::from(p),
        None => {
            let mut d = dialog
                .add_filter("Word document", &["docx"])
                .add_filter("Plain text (no formatting)", &["txt"])
                .set_file_name(format!("{}.docx", m["name"].as_str().unwrap_or("Document")));
            if let Some(dir) = m["dir"].as_str().and_then(|p| Path::new(p).parent()) {
                d = d.set_directory(dir);
            }
            match d.save_file() {
                Some(p) if p.extension().is_none() => p.with_extension("docx"),
                Some(p) => p,
                None => return Ok(None),
            }
        }
    };
    let bytes = if is_text(&path.to_string_lossy()) {
        let mut s = String::new();
        plain_text(&doc.blocks, &mut s);
        s.into_bytes()
    } else {
        docx_write::write(&doc)?
    };
    write_safely(&path, &bytes).map_err(|e| match e.raw_os_error() {
        Some(32 | 33) => format!("{} is open in another program. Close it there, then save again.", file_name(&path)),
        Some(5) => format!("{} is read-only or in a protected folder. Use Save as to put it somewhere else.", file_name(&path)),
        _ => format!("{} couldn't be saved: {e}", file_name(&path)),
    })?;
    Ok(Some(path))
}

/// Write beside the target, then swap, so a crash or full disk never leaves half a document.
fn write_safely(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = path.with_file_name(format!("~{}.{}.tmp", file_name(path), std::process::id()));
    let result = std::fs::File::create(&tmp)
        .and_then(|mut f| {
            f.write_all(bytes)?;
            f.sync_all()
        })
        .and_then(|_| std::fs::rename(&tmp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Ask the browser engine for a PDF. Page size and margins come from the page's own CSS.
#[cfg(windows)]
fn export_pdf(webview: &WebView, path: PathBuf, proxy: EventLoopProxy<Ev>) {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};
    let reply = |proxy: &EventLoopProxy<Ev>, r: Result<(), String>| {
        let _ = proxy.send_event(Ev::Send(match r {
            Ok(()) => json!({ "type": "pdfDone" }),
            Err(e) => json!({ "type": "pdfDone", "error": e }),
        }));
    };
    let done = proxy.clone();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, result| {
        std::thread::spawn(move || {
            let r = status.map_err(|e| format!("The PDF couldn't be made: {e}")).and_then(|_| {
                let v: Value = serde_json::from_str(&result).map_err(|e| e.to_string())?;
                let pdf = STANDARD.decode(v["data"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
                write_safely(&path, &pdf).map_err(|e| match e.raw_os_error() {
                    Some(5 | 32 | 33) => format!("{} is open in another program or read-only.", file_name(&path)),
                    _ => format!("The PDF couldn't be saved: {e}"),
                })
            });
            reply(&done, r);
        });
        Ok(())
    }));
    let method = CoTaskMemPWSTR::from("Page.printToPDF");
    let params = CoTaskMemPWSTR::from(r#"{"preferCSSPageSize":true,"printBackground":true,"displayHeaderFooter":false}"#);
    let r = unsafe { webview.webview().CallDevToolsProtocolMethod(*method.as_ref().as_pcwstr(), *params.as_ref().as_pcwstr(), &handler) };
    if let Err(e) = r {
        reply(&proxy, Err(e.to_string()));
    }
}
