//! Settings, recent files and crash recovery, all in %LOCALAPPDATA%\Folio.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: String,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
    pub recent: Vec<PathBuf>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { theme: "system".into(), width: 1180.0, height: 820.0, maximized: false, recent: vec![] }
    }
}

pub struct Store {
    pub dir: PathBuf,
    pub settings: Settings,
    /// Held for as long as the app runs; a lock nobody holds marks a crashed session.
    _lock: Option<File>,
}

impl Store {
    pub fn open() -> Store {
        let dir = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("Folio");
        let _ = fs::create_dir_all(dir.join("recovery"));
        let settings = fs::read(dir.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let lock = File::create(dir.join("recovery").join(format!("{}.lock", std::process::id()))).ok().filter(|f| f.try_lock().is_ok());
        Store { dir, settings, _lock: lock }
    }

    pub fn save(&self) {
        if let Ok(b) = serde_json::to_vec_pretty(&self.settings) {
            let _ = fs::write(self.dir.join("settings.json"), b);
        }
    }

    pub fn add_recent(&mut self, p: &Path) {
        self.settings.recent.retain(|r| r != p);
        self.settings.recent.insert(0, p.to_path_buf());
        self.settings.recent.truncate(8);
        self.save();
    }

    pub fn remove_recent(&mut self, p: &Path) {
        self.settings.recent.retain(|r| r != p);
        self.save();
    }

    pub fn recent(&self) -> Vec<Value> {
        self.settings
            .recent
            .iter()
            .map(|p| json!({ "path": p.to_string_lossy(), "name": p.file_name().unwrap_or_default().to_string_lossy() }))
            .collect()
    }

    fn recovery_file(&self) -> PathBuf {
        self.dir.join("recovery").join(format!("{}.json", std::process::id()))
    }

    pub fn write_recovery(&self, data: &Value) {
        let tmp = self.recovery_file().with_extension("tmp");
        if fs::write(&tmp, data.to_string()).is_ok() {
            let _ = fs::rename(tmp, self.recovery_file());
        }
    }

    pub fn clear_recovery(&self) {
        let _ = fs::remove_file(self.recovery_file());
    }

    /// Unsaved work left by a session that ended without closing properly.
    pub fn take_orphan(&mut self) -> Option<Value> {
        let own = std::process::id().to_string();
        for e in fs::read_dir(self.dir.join("recovery")).ok()?.flatten() {
            let path = e.path();
            if path.extension().is_none_or(|x| x != "lock") || path.file_stem().is_some_and(|s| s == own.as_str()) {
                continue;
            }
            let Ok(f) = File::open(&path) else { continue };
            if f.try_lock().is_err() {
                continue; // still running
            }
            drop(f);
            let _ = fs::remove_file(&path);
            let data = path.with_extension("json");
            let found = fs::read(&data).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
            if let Some(v) = found {
                // Keep it safe under this session's name until the user saves or discards it.
                let _ = fs::rename(&data, self.recovery_file());
                return Some(v);
            }
        }
        None
    }
}
