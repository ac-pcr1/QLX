//! studio-lx: the Q-LX look server.
//!   studio-lx --show=path/to/show.qlx.json [--port=8080] [--host=0.0.0.0] [--public=DIR] [--setup-pin=PIN]
//! `--public` serves the panel from a folder (live edits) instead of the copy embedded in the binary.
use studio_lx::look::{start_look_server, LookServerOpts};

fn main() {
    let mut o = LookServerOpts { port: 8080, host: "0.0.0.0".into(), log: true, ..Default::default() };
    for a in std::env::args().skip(1) {
        match a.strip_prefix("--").and_then(|r| Some(r.split_once('=').unwrap_or((r, "")))) {
            Some(("show", v)) => o.show = Some(v.into()),
            Some(("port", v)) => o.port = v.parse().unwrap_or_else(|_| die("bad --port")),
            Some(("host", v)) => o.host = v.into(),
            Some(("setup-pin", v)) => o.setup_pin = Some(v.into()),
            Some(("setup-timeout", v)) => o.setup_timeout = v.parse().ok(),
            Some(("public", v)) => studio_lx::assets::use_folder(v),
            Some(("help", _)) => usage(0),
            _ => usage(2),
        }
    }
    if o.show.is_none() { usage(2) }
    match start_look_server(o) {
        Ok(_server) => loop { std::thread::park() },
        Err(e) => die(&e),
    }
}

fn die(m: &str) -> ! { eprintln!("studio-lx: {m}"); std::process::exit(1) }
fn usage(code: i32) -> ! {
    eprintln!("usage: studio-lx --show=FILE [--port=8080] [--host=0.0.0.0] [--public=DIR] [--setup-pin=PIN] [--setup-timeout=MIN]");
    std::process::exit(code)
}
