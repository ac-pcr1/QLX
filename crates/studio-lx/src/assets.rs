//! The operator panel (`public/`), embedded in the binary at build time. `--public=<dir>` serves from disk
//! instead, so panel edits show on reload without a rebuild.

use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/assets.rs"));
}

static DISK: OnceLock<PathBuf> = OnceLock::new();

/// Serve from this folder instead of the embedded copy. Call once, before serving.
pub fn use_folder(dir: impl Into<PathBuf>) {
    let _ = DISK.set(dir.into());
}

/// An asset's bytes by its path under `public/`, e.g. `look/index.html`. `None` if absent or the path escapes.
pub fn read(rel: &str) -> Option<Vec<u8>> {
    let rel = rel.trim_start_matches('/');
    if rel.is_empty() || Path::new(rel).components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    match DISK.get() {
        Some(dir) => std::fs::read(dir.join(rel)).ok(),
        None => embedded::FILES.binary_search_by(|(p, _)| (*p).cmp(rel)).ok().map(|i| embedded::FILES[i].1.to_vec()),
    }
}

pub fn mime(rel: &str) -> &'static str {
    match rel.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        "glb" => "model/gltf-binary",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Map a request path to a file under `public/`, the same routes the Node look server serves:
/// `/` and `/setup` are the panel, `/kiosk/<id>` the kiosk page, `/look|v2|viewer|sacn/...` and `/lib/...` by prefix.
pub fn route(path: &str) -> Option<String> {
    let path = path.split(['?', '#']).next().unwrap_or("");
    if path == "/" || path == "/setup" || path == "/setup/" {
        return Some("look/index.html".into());
    }
    if path == "/status" {
        return Some("look/status.html".into());
    }
    if let Some(id) = path.strip_prefix("/kiosk/") {
        let id = id.trim_end_matches('/');
        if !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            return Some("look/kiosk.html".into());
        }
        return None;
    }
    for dir in ["viewer", "sacn"] {
        if path == format!("/{dir}") || path == format!("/{dir}/") {
            return Some(format!("{dir}/index.html"));
        }
    }
    if ["/look/", "/v2/", "/viewer/", "/sacn/", "/lib/"].iter().any(|p| path.starts_with(p)) {
        return Some(path.trim_start_matches('/').to_string());
    }
    None
}

/// `(status, content-type, body)` for a GET of `path`, or `None` when it is not a panel file.
/// Whether a file under `public/` is there (the viewer is optional in a build).
pub fn exists(rel: &str) -> bool { read(rel).is_some() }

pub fn serve(path: &str, version: &str) -> Option<(u16, &'static str, Vec<u8>)> {
    let rel = route(path)?;
    let rel = percent_decode(&rel);
    match read(&rel) {
        Some(mut body) => {
            if rel == "look/sw.js" {
                body = String::from_utf8_lossy(&body).replace("__QLX_VERSION__", version).into_bytes();
            }
            Some((200, mime(&rel), body))
        }
        None => Some((404, "text/plain; charset=utf-8", b"not found".to_vec())),
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes() {
        assert_eq!(route("/").as_deref(), Some("look/index.html"));
        assert_eq!(route("/setup/").as_deref(), Some("look/index.html"));
        assert_eq!(route("/kiosk/desk-1").as_deref(), Some("look/kiosk.html"));
        assert_eq!(route("/viewer").as_deref(), Some("viewer/index.html"));
        assert_eq!(route("/status").as_deref(), Some("look/status.html"));
        assert_eq!(route("/lib/cli/wasm.js?x=1").as_deref(), Some("lib/cli/wasm.js"));
        assert_eq!(route("/api/look"), None);
        assert_eq!(route("/etc/passwd"), None);
    }

    #[test]
    fn no_escape() {
        assert!(read("../Cargo.toml").is_none());
        assert!(read("look/../../Cargo.toml").is_none());
        assert_eq!(serve("/lib/%2e%2e/x.js", "v").map(|r| r.0), Some(404));
    }

    #[test]
    fn panel_is_embedded() {
        let (st, ct, body) = serve("/", "v").unwrap();
        assert_eq!(st, 200);
        assert!(ct.starts_with("text/html"));
        assert!(String::from_utf8_lossy(&body).contains("<html"));
        // every module the browser imports is served from /lib, not /qlx-src
        for m in ["show.js", "cli/wasm.js", "cli/qlx_cli.wasm", "colour.js", "gels.js", "deck.js"] {
            assert_eq!(serve(&format!("/lib/{m}"), "v").map(|r| r.0), Some(200), "{m}");
        }
        assert_eq!(serve("/v2/core.css", "v").map(|r| r.0), Some(200));
        let sw = serve("/look/sw.js", "9.9").unwrap().2;
        assert!(!String::from_utf8_lossy(&sw).contains("__QLX_VERSION__"));
    }
}
