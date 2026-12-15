//! Pure helpers for accounts: roles, TOTP (RFC 6238), base32, trusted-network matching. No state, no I/O.

use std::cell::Cell;
use std::net::IpAddr;

/// Who may do what. Ordered: each role can do everything the one below can.
/// View looks only; Operator fires looks; Programmer edits looks, groups, palettes, subs; Engineer changes SETUP
/// (patch, universes, triggers, outputs); Admin also manages accounts.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Role {
    View,
    Operator,
    Programmer,
    Engineer,
    Admin,
}

impl Role {
    pub fn parse(s: &str) -> Option<Role> {
        match s.to_ascii_lowercase().as_str() {
            "view" => Some(Role::View),
            "operator" => Some(Role::Operator),
            "programmer" => Some(Role::Programmer),
            "engineer" => Some(Role::Engineer),
            "admin" => Some(Role::Admin),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Role::View => "view",
            Role::Operator => "operator",
            Role::Programmer => "programmer",
            Role::Engineer => "engineer",
            Role::Admin => "admin",
        }
    }
}

thread_local! {
    /// The role of the HTTP request being handled on this thread. `None` (wire inputs, the pair, kiosks, tests that
    /// call the engine directly) means no account check: those have their own gates.
    pub static ROLE: Cell<Option<Role>> = const { Cell::new(None) };
}

pub fn current_role() -> Option<Role> {
    ROLE.with(|r| r.get())
}

// ---- base32 (RFC 4648, no padding) ----

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let (mut buf, mut bits) = (0u32, 0u32);
    for &b in data {
        buf = (buf << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            out.push(B32[((buf >> (bits - 5)) & 31) as usize] as char);
            bits -= 5;
        }
    }
    if bits > 0 {
        out.push(B32[((buf << (5 - bits)) & 31) as usize] as char);
    }
    out
}

pub fn base32_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in s.chars().filter(|c| !c.is_whitespace() && *c != '=' && *c != '-') {
        let v = B32.iter().position(|&b| b as char == c.to_ascii_uppercase())? as u32;
        buf = (buf << 5) | v;
        bits += 5;
        if bits >= 8 {
            out.push(((buf >> (bits - 8)) & 0xff) as u8);
            bits -= 8;
        }
    }
    Some(out)
}

// ---- TOTP ----

/// The 6-digit code for `secret` at 30-second step `step` (HMAC-SHA1, RFC 4226 truncation).
pub fn totp_code(secret: &[u8], step: u64) -> String {
    let h = super::access::hmac_sha1(secret, &step.to_be_bytes());
    let o = (h[19] & 0x0f) as usize;
    let n = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]) % 1_000_000;
    format!("{n:06}")
}

/// The step a typed `code` matches within one step either side of `now_s` (clock drift), or `None`.
pub fn totp_match(secret: &[u8], code: &str, now_s: u64) -> Option<u64> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let cur = now_s / 30;
    [cur.wrapping_sub(1), cur, cur + 1].into_iter().find(|&s| totp_code(secret, s) == code)
}

// ---- trusted networks ----

/// Does `addr` fall in `net` (`10.1.2.3`, `10.1.2.0/24`, `fd00::/8`)? Bad entries match nothing.
pub fn in_net(addr: &str, net: &str) -> bool {
    let addr = addr.trim().trim_start_matches("::ffff:");
    let Ok(a) = addr.parse::<IpAddr>() else { return false };
    let (ip, bits) = match net.trim().split_once('/') {
        Some((i, b)) => (i, b.parse::<u32>().ok()),
        None => (net.trim(), None),
    };
    let Ok(n) = ip.trim_start_matches("::ffff:").parse::<IpAddr>() else { return false };
    match (a, n) {
        (IpAddr::V4(a), IpAddr::V4(n)) => {
            let bits = bits.unwrap_or(32).min(32);
            let mask = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
            u32::from(a) & mask == u32::from(n) & mask
        }
        (IpAddr::V6(a), IpAddr::V6(n)) => {
            let bits = bits.unwrap_or(128).min(128);
            let mask = if bits == 0 { 0 } else { u128::MAX << (128 - bits) };
            u128::from(a) & mask == u128::from(n) & mask
        }
        _ => false,
    }
}

/// A trusted-list entry: an address or `address/bits`.
pub fn valid_net(net: &str) -> bool {
    let (ip, bits) = match net.trim().split_once('/') { Some((i, b)) => (i, Some(b)), None => (net.trim(), None) };
    let Ok(a) = ip.parse::<IpAddr>() else { return false };
    let max = if a.is_ipv4() { 32 } else { 128 };
    bits.map_or(true, |b| b.parse::<u32>().map_or(false, |b| b <= max))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base32_round_trips_and_matches_rfc4648() {
        assert_eq!(base32_encode(b"foobar"), "MZXW6YTBOI");
        assert_eq!(base32_decode("mzxw 6ytb oi").unwrap(), b"foobar");
        assert!(base32_decode("1!").is_none());
    }

    #[test]
    fn totp_matches_rfc6238_vectors() {
        // RFC 6238 appendix B, SHA-1, secret "12345678901234567890"; the RFC lists 8 digits, we use the last 6.
        let k = b"12345678901234567890";
        assert_eq!(totp_code(k, 59 / 30), "287082");
        assert_eq!(totp_code(k, 1111111109 / 30), "081804");
        assert_eq!(totp_code(k, 20000000000 / 30), "353130");
        assert_eq!(totp_match(k, "287 082", 59 + 30), Some(1)); // one step late is accepted
        assert_eq!(totp_match(k, "287082", 59 + 90), None);
        assert_eq!(totp_match(k, "12345", 59), None);
    }

    #[test]
    fn networks() {
        assert!(in_net("10.1.2.77", "10.1.2.0/24"));
        assert!(!in_net("10.1.3.77", "10.1.2.0/24"));
        assert!(in_net("::ffff:10.1.2.9", "10.1.2.9"));
        assert!(in_net("1.2.3.4", "0.0.0.0/0"));
        assert!(!in_net("junk", "10.0.0.0/8"));
    }
}
