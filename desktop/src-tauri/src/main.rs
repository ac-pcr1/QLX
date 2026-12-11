// QLX desktop shell — native window (WKWebView / WebView2) around the local look server.
// Spawns the SEA engine as a child (`qlx-engine` next to this app, or QLX_ENGINE), then loads the panel.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder};

struct EngineState(Mutex<Option<Child>>);

const DEFAULT_PORT: u16 = 8080;
const HTTPS_PORT: u16 = 8443;
const SHELL_VERSION: &str = env!("CARGO_PKG_VERSION");
const MAIN_WINDOW: &str = "main";
// Only web links leave the app; file:, javascript: and the like are dropped.
const BROWSER_SCHEMES: [&str; 2] = ["http", "https"];

// The webview drops target="_blank" links (Help > PRINT CHEAT SHEET) unless the shell handles them.
fn open_in_browser(url: &url::Url) {
  if !BROWSER_SCHEMES.contains(&url.scheme()) {
    return;
  }
  #[cfg(target_os = "windows")]
  let result = Command::new("explorer").arg(url.as_str()).spawn();
  #[cfg(target_os = "macos")]
  let result = Command::new("open").arg(url.as_str()).spawn();
  #[cfg(not(any(target_os = "windows", target_os = "macos")))]
  let result = Command::new("xdg-open").arg(url.as_str()).spawn();
  if let Err(e) = result {
    eprintln!("QLX: could not open {url} in the browser: {e}");
  }
}

// A finished download (CSV, JSON export) is shown selected in Explorer / Finder.
fn reveal_in_file_manager(path: &Path) {
  #[cfg(target_os = "windows")]
  let result = {
    use std::os::windows::process::CommandExt;
    Command::new("explorer")
      .raw_arg(format!("/select,\"{}\"", path.display()))
      .spawn()
  };
  #[cfg(target_os = "macos")]
  let result = Command::new("open").arg("-R").arg(path).spawn();
  #[cfg(not(any(target_os = "windows", target_os = "macos")))]
  let result = match path.parent() {
    Some(dir) => Command::new("xdg-open").arg(dir).spawn(),
    None => return,
  };
  if let Err(e) = result {
    eprintln!("QLX: could not show {}: {e}", path.display());
  }
}

fn engine_candidates(app: &AppHandle) -> Vec<PathBuf> {
  let mut out = Vec::new();
  if let Ok(p) = std::env::var("QLX_ENGINE") {
    out.push(PathBuf::from(p));
  }
  if let Ok(exe) = std::env::current_exe() {
    if let Some(dir) = exe.parent() {
      // Prefer the sibling SEA shipped next to this shell. Do not treat QLX.exe as the
      // engine — that is this shell binary (or a leftover SEA-as-QLX layout).
      out.push(dir.join("qlx-engine.exe"));
      out.push(dir.join("qlx-engine"));
      // Dev: first matching SEA under repo dist/
      for dist in [dir.join("../../../dist"), dir.join("../../../../dist")] {
        if let Ok(rd) = std::fs::read_dir(&dist) {
          let mut seas: Vec<PathBuf> = rd
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
              p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("qlx-") && (n.ends_with(".exe") || !n.contains('.')))
                .unwrap_or(false)
            })
            .collect();
          seas.sort();
          // Prefer the newest-looking filename first among dist candidates.
          out.extend(seas.into_iter().rev());
        }
      }
    }
  }
  if let Ok(res) = app.path().resource_dir() {
    out.push(res.join("qlx-engine.exe"));
    out.push(res.join("qlx-engine"));
  }
  out
}

fn resolve_engine(app: &AppHandle) -> Result<PathBuf, String> {
  for p in engine_candidates(app) {
    if p.is_file() {
      return Ok(p);
    }
  }
  Err(
    "QLX engine not found. Place qlx-engine next to this app, or set QLX_ENGINE to the SEA binary."
      .into(),
  )
}

fn http_get(port: u16, path: &str, tries: u32) -> Option<String> {
  let req = format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
  for _ in 0..tries {
    if let Ok(mut s) = TcpStream::connect(("127.0.0.1", port)) {
      let _ = s.set_read_timeout(Some(Duration::from_millis(800)));
      let _ = s.set_write_timeout(Some(Duration::from_millis(400)));
      if s.write_all(req.as_bytes()).is_ok() {
        let mut buf = Vec::new();
        if s.read_to_end(&mut buf).is_ok() {
          let raw = String::from_utf8_lossy(&buf);
          if let Some(idx) = raw.find("\r\n\r\n") {
            return Some(raw[idx + 4..].to_string());
          }
          if let Some(idx) = raw.find("\n\n") {
            return Some(raw[idx + 2..].to_string());
          }
        }
      }
    }
    thread::sleep(Duration::from_millis(250));
  }
  None
}

fn wait_for_http(port: u16, tries: u32) -> bool {
  http_get(port, "/api/look", tries).is_some()
}

fn about_version(port: u16) -> Option<String> {
  let body = http_get(port, "/api/about", 4)?;
  let v: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
  v.get("version")
    .and_then(|x| x.as_str())
    .map(|s| s.to_string())
}

fn attach_or_reject_existing(port: u16) -> Result<bool, String> {
  if !wait_for_http(port, 2) {
    return Ok(false);
  }
  match about_version(port) {
    Some(ver) if ver == SHELL_VERSION => Ok(true),
    Some(ver) => Err(format!(
      "Another QLX (version {ver}) is already answering on http://127.0.0.1:{port}/. \
Quit that process (or free the port), then start this shell again. \
This shell expects version {SHELL_VERSION}."
    )),
    None => Err(format!(
      "Something is already answering on http://127.0.0.1:{port}/ but it is not a matching QLX engine. \
Quit whatever owns that port, then start this shell again."
    )),
  }
}

fn spawn_engine(path: &Path, port: u16) -> Result<Child, String> {
  let https = if port == DEFAULT_PORT {
    HTTPS_PORT
  } else {
    port.saturating_add(363)
  };
  Command::new(path)
    .args([
      "--no-open".into(),
      format!("--port={port}"),
      format!("--https-port={https}"),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .spawn()
    .map_err(|e| format!("Could not start engine {}: {e}", path.display()))
}

fn main() {
  tauri::Builder::default()
    .manage(EngineState(Mutex::new(None)))
    .setup(|app| {
      let handle = app.handle().clone();
      let port: u16 = std::env::var("QLX_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(DEFAULT_PORT);

      // Attach only when an already-running engine matches this shell's version.
      // Otherwise always prefer spawning the sibling qlx-engine next to this app.
      let attached = attach_or_reject_existing(port)?;
      if !attached {
        let engine = resolve_engine(&handle)?;
        let child = spawn_engine(&engine, port)?;
        *handle.state::<EngineState>().0.lock().unwrap() = Some(child);
        if !wait_for_http(port, 80) {
          return Err(
            format!("QLX engine started but did not answer on http://127.0.0.1:{port}/").into(),
          );
        }
        if let Some(ver) = about_version(port) {
          if ver != SHELL_VERSION {
            return Err(
              format!(
                "Sibling engine reported version {ver}, but this shell is {SHELL_VERSION}."
              )
              .into(),
            );
          }
        }
      }

      let url: url::Url = format!("http://127.0.0.1:{port}/").parse()?;
      // The main window is "create": false in tauri.conf.json so the link and download handlers can be attached here.
      let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_WINDOW)
        .ok_or("tauri.conf.json has no main window")?
        .clone();
      let downloads_dir = app.path().download_dir().ok();
      let win = WebviewWindowBuilder::from_config(app, &config)?
        .on_new_window(|target, _features| {
          open_in_browser(&target);
          NewWindowResponse::Deny
        })
        .on_download(move |_webview, event| {
          match event {
            DownloadEvent::Requested { destination, .. } => {
              if !destination.is_absolute() {
                if let (Some(dir), Some(name)) = (&downloads_dir, destination.file_name()) {
                  *destination = dir.join(name);
                }
              }
            }
            DownloadEvent::Finished { path: Some(path), success: true, .. } => {
              reveal_in_file_manager(&path);
            }
            _ => {}
          }
          true
        })
        .build()?;
      win.navigate(url)?;
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("QLX desktop failed to start")
    .run(|app, event| {
      if let RunEvent::Exit = event {
        if let Some(state) = app.try_state::<EngineState>() {
          if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
              let _ = child.kill();
              let _ = child.wait();
            }
          }
        }
      }
    });
}
