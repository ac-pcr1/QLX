// QLX desktop shell (path B) — minimal window. Next: spawn SEA sidecar and load the panel URL.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  tauri::Builder::default()
    .run(tauri::generate_context!())
    .expect("QLX desktop failed to start");
}
