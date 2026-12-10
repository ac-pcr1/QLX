//! Serial USB DMX: Enttec Pro protocol and Open DMX (break + 250 kbaud frame).
//!
//! Single-universe path: pick one E1.31 universe and write it to a COM / tty device.
//! Open DMX USB (FTDI bitbang) may need OS/drivers; the `open` mode uses serial BREAK
//! which works with many break-capable adapters. Enttec Pro / DMXKing ultraDMX use `pro`.

use crate::engine::OutUniverse;
use crate::util::now_ms;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::time::Duration;

/// Enttec USB Pro: start of message.
pub const PRO_START: u8 = 0x7E;
/// Enttec USB Pro: end of message.
pub const PRO_END: u8 = 0xE7;
/// Label 6: Output Only Send DMX Packet Request.
pub const PRO_LABEL_SEND_DMX: u8 = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsbDmxProtocol {
    Pro,
    Open,
}

impl UsbDmxProtocol {
    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "pro" | "enttec" | "enttec-pro" => Some(Self::Pro),
            "open" | "opendmx" | "open-dmx" => Some(Self::Open),
            _ => None,
        }
    }
}

/// Build an Enttec Pro "send DMX" frame (start code 0 + up to 512 slots).
pub fn build_pro_dmx(slots: &[u8]) -> Vec<u8> {
    let n = slots.len().min(512);
    let body_len = 1 + n; // start code + channels
    let mut out = Vec::with_capacity(5 + body_len);
    out.push(PRO_START);
    out.push(PRO_LABEL_SEND_DMX);
    out.push((body_len & 0xff) as u8);
    out.push((body_len >> 8) as u8);
    out.push(0); // DMX start code
    out.extend_from_slice(&slots[..n]);
    out.push(PRO_END);
    out
}

pub struct UsbDmxSender {
    pub path: String,
    pub universe: u16,
    pub protocol: UsbDmxProtocol,
    port: Box<dyn serialport::SerialPort>,
    last: Option<[u8; 512]>,
    sent_at: f64,
    packets: u64,
    errors: u64,
    last_error: Option<String>,
}

impl UsbDmxSender {
    pub fn open(path: &str, universe: u16, protocol: UsbDmxProtocol) -> Result<Self, String> {
        let baud = match protocol {
            UsbDmxProtocol::Pro => 57600,
            UsbDmxProtocol::Open => 250_000,
        };
        let builder = serialport::new(path, baud)
            .timeout(Duration::from_millis(50))
            .data_bits(serialport::DataBits::Eight)
            .parity(serialport::Parity::None)
            .stop_bits(match protocol {
                UsbDmxProtocol::Pro => serialport::StopBits::One,
                UsbDmxProtocol::Open => serialport::StopBits::Two,
            });
        let port = builder.open().map_err(|e| format!("usb-dmx open {path}: {e}"))?;
        Ok(Self {
            path: path.into(),
            universe,
            protocol,
            port,
            last: None,
            sent_at: 0.0,
            packets: 0,
            errors: 0,
            last_error: None,
        })
    }

    pub fn send(&mut self, outputs: &BTreeMap<u16, OutUniverse>, force: bool) {
        let Some(o) = outputs.get(&self.universe) else {
            return;
        };
        let now = now_ms();
        let same = self.last.map(|d| d == o.data).unwrap_or(false);
        if !force && same && now - self.sent_at < 1000.0 {
            return;
        }
        let r = match self.protocol {
            UsbDmxProtocol::Pro => self.write_pro(&o.data),
            UsbDmxProtocol::Open => self.write_open(&o.data),
        };
        match r {
            Ok(()) => {
                self.last = Some(o.data);
                self.sent_at = now;
                self.packets += 1;
            }
            Err(e) => {
                self.errors += 1;
                self.last_error = Some(e);
            }
        }
    }

    fn write_pro(&mut self, data: &[u8; 512]) -> Result<(), String> {
        let pkt = build_pro_dmx(data);
        self.port
            .write_all(&pkt)
            .map_err(|e| e.to_string())?;
        self.port.flush().map_err(|e| e.to_string())
    }

    fn write_open(&mut self, data: &[u8; 512]) -> Result<(), String> {
        // BREAK (~88 µs+), MAB, then start code 0 + 512 slots at 250 kbaud 8N2.
        self.port.set_break().map_err(|e| e.to_string())?;
        std::thread::sleep(Duration::from_micros(100));
        self.port.clear_break().map_err(|e| e.to_string())?;
        std::thread::sleep(Duration::from_micros(12));
        let mut frame = Vec::with_capacity(513);
        frame.push(0);
        frame.extend_from_slice(data);
        self.port.write_all(&frame).map_err(|e| e.to_string())?;
        self.port.flush().map_err(|e| e.to_string())
    }

    pub fn stats(&self) -> Value {
        json!({
            "path": self.path,
            "universe": self.universe,
            "protocol": match self.protocol { UsbDmxProtocol::Pro => "pro", UsbDmxProtocol::Open => "open" },
            "packets": self.packets,
            "errors": self.errors,
            "lastError": self.last_error,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pro_frame_framing() {
        let mut slots = [0u8; 512];
        slots[0] = 0xFF;
        slots[1] = 0x10;
        let pkt = build_pro_dmx(&slots);
        assert_eq!(pkt[0], PRO_START);
        assert_eq!(pkt[1], PRO_LABEL_SEND_DMX);
        let len = pkt[2] as usize | ((pkt[3] as usize) << 8);
        assert_eq!(len, 513);
        assert_eq!(pkt[4], 0);
        assert_eq!(pkt[5], 0xFF);
        assert_eq!(pkt[6], 0x10);
        assert_eq!(*pkt.last().unwrap(), PRO_END);
        assert_eq!(pkt.len(), 5 + 513);
    }

    #[test]
    fn protocol_parse() {
        assert_eq!(UsbDmxProtocol::parse("pro"), Some(UsbDmxProtocol::Pro));
        assert_eq!(UsbDmxProtocol::parse("open-dmx"), Some(UsbDmxProtocol::Open));
        assert_eq!(UsbDmxProtocol::parse("nope"), None);
    }
}
