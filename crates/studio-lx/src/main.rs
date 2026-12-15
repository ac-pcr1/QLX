//! studio-lx: the Q-LX look server.
//!   studio-lx --show=path/to/show.qlx.json [--port=8080] [--host=0.0.0.0] [--public=DIR] [--setup-pin=PIN]
//! `--public` serves the panel from a folder (live edits) instead of the copy embedded in the binary.
//! Options are in `app.rs`. On Windows, `--windows-service` runs under the service manager (`winsvc.rs`,
//! deploy/windows/install-service.ps1).
fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    #[cfg(windows)]
    if studio_lx::winsvc::wanted(&argv) {
        std::process::exit(studio_lx::winsvc::run(argv));
    }
    std::process::exit(studio_lx::app::run(argv));
}
