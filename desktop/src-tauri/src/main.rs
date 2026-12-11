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

use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

struct EngineState(Mutex<Option<Child>>);

const DEFAULT_PORT: u16 = 8080;
const HTTPS_PORT: u16 = 8443;

fn engine_candidates(app: &AppHandle) -> Vec<PathBuf> {
  let mut out = Vec::new();
  if let Ok(p) = std::env::var("QLX_ENGINE") {
    out.push(PathBuf::from(p));
  }
  if let Ok(exe) = std::env::current_exe() {
    if let Some(dir) = exe.parent() {
      out.push(dir.join("qlx-engine.exe"));
      out.push(dir.join("qlx-engine"));
      out.push(dir.join("QLX.exe")); // last resort if someone renamed SEA to QLX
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

fn wait_for_http(port: u16, tries: u32) -> bool {
  let path = format!("GET /api/look HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
  for _ in 0..tries {
    if let Ok(mut s) = TcpStream::connect(("127.0.0.1", port)) {
      let _ = s.set_read_timeout(Some(Duration::from_millis(400)));
      let _ = s.set_write_timeout(Some(Duration::from_millis(400)));
      if s.write_all(path.as_bytes()).is_ok() {
        let mut buf = [0u8; 64];
        if let Ok(n) = s.read(&mut buf) {
          let head = String::from_utf8_lossy(&buf[..n]);
          if head.contains("200") || head.starts_with("HTTP/1.") {
            return true;
          }
        }
      }
    }
    thread::sleep(Duration::from_millis(250));
  }
  false
}

fn spawn_engine(path: &Path, port: u16) -> Result<Child, String> {
  let https = if port == DEFAULT_PORT { HTTPS_PORT } else { port.saturating_add(363) };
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

      // If something already answers on the port, just attach the window.
      let need_spawn = !wait_for_http(port, 2);
      if need_spawn {
        let engine = resolve_engine(&handle)?;
        let child = spawn_engine(&engine, port)?;
        *handle.state::<EngineState>().0.lock().unwrap() = Some(child);
        if !wait_for_http(port, 80) {
          return Err(
            format!("QLX engine started but did not answer on http://127.0.0.1:{port}/").into(),
          );
        }
      }

      let url = format!("http://127.0.0.1:{port}/");
      // Replace the boot window content by navigating the main webview.
      if let Some(win) = handle.get_webview_window("main") {
        let _ = win.navigate(url.parse().map_err(|e: url::ParseError| e.to_string())?);
      } else {
        WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse()?))
          .title("QLX")
          .inner_size(1440.0, 900.0)
          .build()?;
      }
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
