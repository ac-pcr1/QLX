//! Art-Net ArtDmx sender. Same frame callback shape as `SacnSender` (`OutUniverse` map).
//!
//! Universe mapping: QLX E1.31 universe `u` (1..) → Art-Net Port-Address `(u - 1) & 0x7FFF`
//! (net/sub/uni packed in 15 bits). UDP 6454; unicast if set, else limited broadcast 255.255.255.255
//! (override with an explicit broadcast/unicast address).

use crate::engine::OutUniverse;
use crate::util::now_ms;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};

pub const ARTNET_PORT: u16 = 6454;
pub const OP_DMX: u16 = 0x5000;

/// Build one ArtDmx packet (header + 512 slots). `seq` 0 = do not use sequence tracking on receivers.
pub fn build_artdmx(sequence: u8, physical: u8, port_address: u16, data: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(18 + 512);
    b.extend_from_slice(b"Art-Net\0");
    b.extend_from_slice(&OP_DMX.to_le_bytes());
    b.extend_from_slice(&14u16.to_be_bytes()); // ProtVer 14
    b.push(sequence);
    b.push(physical);
    b.extend_from_slice(&port_address.to_le_bytes());
    let n = data.len().min(512);
    b.extend_from_slice(&(n as u16).to_be_bytes());
    b.extend_from_slice(&data[..n]);
    if n < 512 {
        b.resize(18 + 512, 0);
        let len_at = 16;
        b[len_at..len_at + 2].copy_from_slice(&512u16.to_be_bytes());
    }
    b
}

/// E1.31 universe number → Art-Net 15-bit Port-Address.
pub fn port_address(universe: u16) -> u16 {
    universe.saturating_sub(1) & 0x7FFF
}

pub struct ArtNetSender {
    pub source_name: String,
    sock: UdpSocket,
    dest: SocketAddrV4,
    seq: HashMap<u16, u8>,
    last: HashMap<u16, (u8, [u8; 512])>,
    sent_at: HashMap<u16, f64>,
    packets: u64,
    errors: u64,
    last_error: Option<String>,
}

impl ArtNetSender {
    pub fn new(source_name: &str, dest: Ipv4Addr) -> std::io::Result<Self> {
        let sock = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0))?;
        sock.set_broadcast(true)?;
        sock.set_nonblocking(false)?;
        Ok(Self {
            source_name: source_name.into(),
            sock,
            dest: SocketAddrV4::new(dest, ARTNET_PORT),
            seq: HashMap::new(),
            last: HashMap::new(),
            sent_at: HashMap::new(),
            packets: 0,
            errors: 0,
            last_error: None,
        })
    }

    pub fn dest_ip(&self) -> Ipv4Addr {
        *self.dest.ip()
    }

    pub fn send(&mut self, outputs: &BTreeMap<u16, OutUniverse>, force: bool) {
        let now = now_ms();
        for (u, o) in outputs {
            let same = self
                .last
                .get(u)
                .map(|(p, d)| *p == o.priority && d[..] == o.data[..])
                .unwrap_or(false);
            if !force && same && now - self.sent_at.get(u).copied().unwrap_or(0.0) < 1000.0 {
                continue;
            }
            self.last.insert(*u, (o.priority, o.data));
            self.sent_at.insert(*u, now);
            let seq = self.seq.get(u).map(|s| s.wrapping_add(1).max(1)).unwrap_or(1);
            self.seq.insert(*u, seq);
            let pkt = build_artdmx(seq, 0, port_address(*u), &o.data);
            match self.sock.send_to(&pkt, self.dest) {
                Ok(_) => self.packets += 1,
                Err(e) => {
                    self.errors += 1;
                    self.last_error = Some(e.to_string());
                }
            }
        }
        let _ = &self.source_name;
    }

    pub fn stats(&self) -> Value {
        json!({
            "packets": self.packets,
            "errors": self.errors,
            "lastError": self.last_error,
            "dest": self.dest.ip().to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artdmx_header_and_length() {
        let data = [7u8; 512];
        let pkt = build_artdmx(3, 0, port_address(1), &data);
        assert_eq!(&pkt[0..8], b"Art-Net\0");
        assert_eq!(u16::from_le_bytes([pkt[8], pkt[9]]), OP_DMX);
        assert_eq!(u16::from_be_bytes([pkt[10], pkt[11]]), 14);
        assert_eq!(pkt[12], 3);
        assert_eq!(u16::from_le_bytes([pkt[14], pkt[15]]), 0); // universe 1 → port 0
        assert_eq!(u16::from_be_bytes([pkt[16], pkt[17]]), 512);
        assert_eq!(pkt.len(), 18 + 512);
        assert_eq!(pkt[18], 7);
    }

    #[test]
    fn port_address_maps_e131() {
        assert_eq!(port_address(1), 0);
        assert_eq!(port_address(6), 5);
        assert_eq!(port_address(0), 0);
    }
}
