//! Minimal WebSocket server side (RFC 6455): text frames, ping/pong, close.
use serde_json::Value;
use std::io::{Read, Write};
use std::net::TcpStream;

const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

pub fn accept_key(key: &str) -> String {
    let mut h = sha1_smol::Sha1::new();
    h.update(key.as_bytes());
    h.update(GUID.as_bytes());
    crate::util::b64_encode(&h.digest().bytes())
}

pub fn frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let len = payload.len();
    let mut out = Vec::with_capacity(len + 10);
    out.push(0x80 | opcode);
    if len < 126 { out.push(len as u8); }
    else if len < 65536 { out.push(126); out.extend_from_slice(&(len as u16).to_be_bytes()); }
    else { out.push(127); out.extend_from_slice(&(len as u64).to_be_bytes()); }
    out.extend_from_slice(payload);
    out
}

/// Reads frames until the client goes away. Text messages that parse as JSON go to on_message.
pub fn read_loop(mut s: TcpStream, mut on_message: impl FnMut(Value)) {
    let mut buf: Vec<u8> = vec![];
    let mut tmp = [0u8; 8192];
    s.set_read_timeout(None).ok();
    loop {
        let n = match s.read(&mut tmp) { Ok(0) | Err(_) => break, Ok(n) => n };
        buf.extend_from_slice(&tmp[..n]);
        loop {
            if buf.len() < 2 { break; }
            let opcode = buf[0] & 0x0f;
            let masked = buf[1] & 0x80 != 0;
            let mut len = (buf[1] & 0x7f) as usize;
            let mut off = 2;
            if len == 126 { if buf.len() < 4 { break; } len = u16::from_be_bytes([buf[2], buf[3]]) as usize; off = 4; }
            else if len == 127 { if buf.len() < 10 { break; } len = u64::from_be_bytes(buf[2..10].try_into().unwrap()) as usize; off = 10; }
            if len > 1 << 20 { return; } // 1 MB cap on incoming messages
            let need = off + if masked { 4 } else { 0 } + len;
            if buf.len() < need { break; }
            let mut payload = buf[off + if masked { 4 } else { 0 }..need].to_vec();
            if masked { let m = [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]; for (i, b) in payload.iter_mut().enumerate() { *b ^= m[i & 3]; } }
            buf.drain(..need);
            match opcode {
                0x8 => { let _ = s.write_all(&frame(0x8, &[])); return; }
                0x9 => { let _ = s.write_all(&frame(0xA, &payload)); }
                0x1 => { if let Ok(v) = serde_json::from_slice::<Value>(&payload) { on_message(v); } }
                _ => {}
            }
        }
    }
}
