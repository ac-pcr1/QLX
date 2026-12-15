//! CLI for native Patch review and atomic apply against a show file.
//!
//! Does not send sACN or allocate transport. Apply writes the show only after
//! an explicit `--confirm` with a fresh review token.

use qlx_native::patch::{
    apply_to_show_file, fingerprint_file, PatchRequest, PatchService, PatchStoreSnapshot,
};
use serde_json::Value;
use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::ExitCode,
};

const USAGE: &str = "\
Usage:
  qlx-patch review <show.qlx.json> <request.json> [--session=ID]
  qlx-patch apply  <show.qlx.json> <token> --confirm [--session=ID]

request.json fields: profile, mode, draft_mode, optional revision, mode_base,
candidate, moves. Review prints JSON (token when clean) and stores the token
beside the show. Apply with --confirm revalidates and writes atomically.";

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    match run(&args) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}

fn run(args: &[String]) -> Result<bool, String> {
    let mut session: Option<String> = None;
    let mut confirm = false;
    let mut positional = Vec::new();
    for arg in args {
        if let Some(rest) = arg.strip_prefix("--session=") {
            session = Some(rest.to_string());
        } else if arg == "--confirm" {
            confirm = true;
        } else if arg.starts_with("--") {
            return Err(format!("Unknown flag {arg}"));
        } else {
            positional.push(arg.clone());
        }
    }
    match positional.as_slice() {
        [cmd, show, request] if cmd == "review" => review(
            PathBuf::from(show),
            PathBuf::from(request),
            session.as_deref(),
        ),
        [cmd, show, token] if cmd == "apply" => {
            apply(PathBuf::from(show), token, confirm, session.as_deref())
        }
        _ => Err(USAGE.into()),
    }
}

fn review(show: PathBuf, request_path: PathBuf, session: Option<&str>) -> Result<bool, String> {
    let bytes = fs::read(&show).map_err(|e| format!("{}: {e}", show.display()))?;
    let doc: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let disk = fingerprint_file(&show)?;
    let request_raw: Value = serde_json::from_slice(
        &fs::read(&request_path).map_err(|e| format!("{}: {e}", request_path.display()))?,
    )
    .map_err(|e| e.to_string())?;
    let request: PatchRequest =
        serde_json::from_value(request_raw).map_err(|e| format!("request: {e}"))?;
    let store_path = review_store_path(&show);
    let mut service = load_service(&store_path)?;
    let response = service.review(&doc, &disk, request, session);
    save_service(&store_path, &service)?;
    let mut out = io::stdout().lock();
    serde_json::to_writer_pretty(&mut out, &response).map_err(|e| e.to_string())?;
    writeln!(out).map_err(|e| e.to_string())?;
    Ok(response.ok)
}

fn apply(show: PathBuf, token: &str, confirm: bool, session: Option<&str>) -> Result<bool, String> {
    let store_path = review_store_path(&show);
    let mut service = load_service(&store_path)?;
    let response = apply_to_show_file(&show, token, &mut service, confirm, session);
    save_service(&store_path, &service)?;
    let mut out = io::stdout().lock();
    let summary = if response.ok {
        serde_json::json!({
            "ok": true,
            "problems": response.problems,
            "show": show.display().to_string(),
            "fingerprint": fingerprint_file(&show)?,
        })
    } else {
        serde_json::json!({
            "ok": false,
            "problems": response.problems,
        })
    };
    serde_json::to_writer_pretty(&mut out, &summary).map_err(|e| e.to_string())?;
    writeln!(out).map_err(|e| e.to_string())?;
    Ok(response.ok)
}

fn review_store_path(show: &Path) -> PathBuf {
    let mut path = show.as_os_str().to_os_string();
    path.push(".qlx-patch-reviews.json");
    PathBuf::from(path)
}

fn load_service(path: &Path) -> Result<PatchService, String> {
    let mut service = PatchService::new();
    if !path.exists() {
        return Ok(service);
    }
    let snap: PatchStoreSnapshot =
        serde_json::from_slice(&fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?)
            .map_err(|e| e.to_string())?;
    service.restore_from_store(snap.show_seq, snap.reviews)?;
    Ok(service)
}

fn save_service(path: &Path, service: &PatchService) -> Result<(), String> {
    let snap = service.export_store();
    let body = serde_json::to_vec_pretty(&snap).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    {
        let mut f = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(&body).map_err(|e| e.to_string())?;
        f.write_all(b"\n").map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}
