//! studio-lx: the Q-LX look server.
//!   studio-lx --show=path/to/show.qlx.json [--port=8080] [--host=0.0.0.0] [--public=DIR] [--setup-pin=PIN]
//! `--public` serves the panel from a folder (live edits) instead of the copy embedded in the binary.
use studio_lx::look::{start_look_server, LookServerOpts};

fn main() {
    let mut o = LookServerOpts { port: 8080, host: "0.0.0.0".into(), log: true, persist: true, ..Default::default() };
    let (mut no_sacn, mut unicast, mut iface): (bool, Option<String>, Option<std::net::Ipv4Addr>) = (false, None, None);
    o.pair_cli = serde_json::json!({});
    if let Ok(k) = std::env::var("QLX_PAIR_KEY") { o.pair_cli["key"] = k.into(); }
    let mut ports: (u16, u16, u16) = (7788, 7789, 8000);
    for a in std::env::args().skip(1) {
        match a.strip_prefix("--").and_then(|r| Some(r.split_once('=').unwrap_or((r, "")))) {
            Some(("show", v)) => o.show = Some(v.into()),
            Some(("port", v)) => o.port = v.parse().unwrap_or_else(|_| die("bad --port")),
            Some(("host", v)) => o.host = v.into(),
            Some(("no-sacn", _)) => no_sacn = true,
            Some(("unicast", v)) => unicast = Some(v.to_string()),
            Some(("iface", v)) => iface = Some(v.parse().unwrap_or_else(|_| die("bad --iface"))),
            Some(("state", v)) => o.state_file = Some(v.into()),
            Some(("log", v)) => o.log_file = Some(v.into()),
            Some(("no-log", _)) => o.no_log_file = true,
            Some(("setup-pin", v)) => o.setup_pin = Some(v.into()),
            Some(("setup-timeout", v)) => o.setup_timeout = v.parse().ok(),
            Some(("public", v)) => studio_lx::assets::use_folder(v),
            Some(("rosstalk", v)) => ports.0 = v.parse().unwrap_or_else(|_| die("bad --rosstalk")),
            Some(("closures", v)) => ports.1 = v.parse().unwrap_or_else(|_| die("bad --closures")),
            Some(("osc", v)) => ports.2 = v.parse().unwrap_or_else(|_| die("bad --osc")),
            Some(("node", v)) => o.pair_cli["node"] = v.into(),
            Some(("peer", v)) => o.pair_cli["peer"] = v.into(),
            Some(("pair-key", v)) => o.pair_cli["key"] = v.into(),
            Some(("help", _)) => usage(0),
            _ => usage(2),
        }
    }
    if o.show.is_none() { usage(2) }
    let on = |p: u16| (p != 0).then_some(p);
    o.inputs = studio_lx::look::inputs::InputPorts { rosstalk: on(ports.0), closures: on(ports.1), osc: on(ports.2) };
    if !no_sacn {
        let u = match unicast.as_deref().map(studio_lx::look::sacn::parse_unicast).transpose() { Ok(u) => u.flatten(), Err(e) => die(&e) };
        o.sacn = Some(studio_lx::look::sacn::SacnConfig { unicast: u, iface, port: None, art_port: None });
    }
    match start_look_server(o) {
        Ok(_server) => loop { std::thread::park() },
        Err(e) => die(&e),
    }
}

fn die(m: &str) -> ! { eprintln!("studio-lx: {m}"); std::process::exit(1) }
fn usage(code: i32) -> ! {
    eprintln!("usage: studio-lx --show=FILE [--port=8080] [--host=0.0.0.0] [--public=DIR] [--setup-pin=PIN] [--setup-timeout=MIN] [--rosstalk=7788] [--closures=7789] [--osc=8000] [--node=A|B --peer=HOST[:PORT] --pair-key=KEY] [--state=FILE] [--log=FILE|--no-log] [--no-sacn] [--unicast=IP[@universes],...] [--iface=IP]");
    std::process::exit(code)
}
