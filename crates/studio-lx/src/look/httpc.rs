//! A small HTTP/1.1 client for the pair link: plain `http://` POST of JSON, with a timeout. No TLS (the link is a
//! private LAN between two copies, carrying a shared key header), no redirects, no chunked bodies beyond what our
//! own server and Node's send.

use serde_json::Value;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

/// `http://host:port` and a path. Returns the status and the parsed JSON body (Null when it is not JSON).
pub fn post_json(base: &str, path: &str, headers: &[(&str, &str)], body: &Value, timeout: Duration) -> Result<(u16, Value), String> {
    let hostport = base.strip_prefix("http://").ok_or("only http:// peers")?.trim_end_matches('/');
    let addr = hostport.to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("ENOTFOUND")?;
    let mut s = TcpStream::connect_timeout(&addr, timeout).map_err(|e| format!("ECONNREFUSED {e}"))?;
    s.set_read_timeout(Some(timeout)).ok();
    s.set_write_timeout(Some(timeout)).ok();
    let payload = body.to_string();
    let mut req = format!("POST {path} HTTP/1.1\r\nHost: {hostport}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n", payload.len());
    for (k, v) in headers { req.push_str(&format!("{k}: {v}\r\n")); }
    req.push_str("\r\n");
    s.write_all(req.as_bytes()).and_then(|_| s.write_all(payload.as_bytes())).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).map_err(|e| if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut { "timeout".to_string() } else { e.to_string() })?;
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("bad response")?;
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let status: u16 = head.split_whitespace().nth(1).and_then(|c| c.parse().ok()).ok_or("bad status")?;
    let mut body = raw[split + 4..].to_vec();
    if head.to_lowercase().contains("transfer-encoding: chunked") { body = unchunk(&body); }
    Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

fn unchunk(b: &[u8]) -> Vec<u8> {
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        let Some(e) = b[i..].windows(2).position(|w| w == b"\r\n") else { break };
        let n = usize::from_str_radix(String::from_utf8_lossy(&b[i..i + e]).trim(), 16).unwrap_or(0);
        i += e + 2;
        if n == 0 || i + n > b.len() { break; }
        out.extend(&b[i..i + n]);
        i += n + 2;
    }
    out
}
