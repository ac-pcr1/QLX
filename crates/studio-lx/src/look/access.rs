//! The Setup PIN and its sessions (port of the PIN part of `src/look/server.js`). The PIN is stored as a salted
//! PBKDF2-SHA1 hash (100 000 rounds, same as Node, so a show's `.access.json` works in both). A session is a random key
//! the browser sends as `x-qlx-setup`; it ends after the idle timeout.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Map, Value};
use sha1_smol::Sha1;

use crate::util::now_ms;

const PIN_ITER: u32 = 100_000;

fn hmac_sha1(key: &[u8], msg: &[u8]) -> [u8; 20] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..20].copy_from_slice(&Sha1::from(key).digest().bytes());
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let inner: Vec<u8> = k.iter().map(|b| b ^ 0x36).chain(msg.iter().copied()).collect();
    let ih = Sha1::from(&inner[..]).digest().bytes();
    let outer: Vec<u8> = k.iter().map(|b| b ^ 0x5c).chain(ih.iter().copied()).collect();
    Sha1::from(&outer[..]).digest().bytes()
}

/// PBKDF2-HMAC-SHA1, one 20-byte block (all the PIN needs).
pub fn pbkdf2_sha1(pw: &[u8], salt: &[u8], iter: u32) -> [u8; 20] {
    let mut s = salt.to_vec();
    s.extend_from_slice(&1u32.to_be_bytes());
    let mut u = hmac_sha1(pw, &s);
    let mut t = u;
    for _ in 1..iter {
        u = hmac_sha1(pw, &u);
        for (a, b) in t.iter_mut().zip(u.iter()) {
            *a ^= b;
        }
    }
    t
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::getrandom(&mut b).expect("system random");
    hex(&b)
}

/// Equal-time string compare.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

pub struct Access {
    file: PathBuf,
    fixed_pin: Option<String>,
    timeout_ms: f64,
    data: Mutex<Option<Value>>,
    sessions: Mutex<HashMap<String, f64>>,
    bad_pins: Mutex<HashMap<String, Vec<f64>>>,
}

impl Access {
    /// `file` is `<show>.access.json`; `fixed_pin` is `--setup-pin`; `timeout_min` is the idle timeout (default 30).
    pub fn new(file: PathBuf, fixed_pin: Option<String>, timeout_min: f64) -> Access {
        let data = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok());
        Access {
            file,
            fixed_pin: fixed_pin.filter(|p| !p.is_empty()),
            timeout_ms: timeout_min.max(1.0) * 60_000.0,
            data: Mutex::new(data),
            sessions: Mutex::new(HashMap::new()),
            bad_pins: Mutex::new(HashMap::new()),
        }
    }

    pub fn pin_set(&self) -> bool {
        self.fixed_pin.is_some() || self.data.lock().unwrap().as_ref().map_or(false, |d| d.get("hash").is_some())
    }

    fn pin_ok(&self, pin: &str) -> bool {
        if let Some(f) = &self.fixed_pin {
            return same(pin, f);
        }
        let d = self.data.lock().unwrap();
        let Some(d) = d.as_ref() else { return false };
        let (Some(salt), Some(iter), Some(hash)) = (d["salt"].as_str(), d["iter"].as_u64(), d["hash"].as_str()) else { return false };
        same(&hex(&pbkdf2_sha1(pin.as_bytes(), salt.as_bytes(), iter as u32)), hash)
    }

    /// Is this session key unlocked? `touch` pushes the idle timeout out.
    pub fn is_setup(&self, token: Option<&str>, touch: bool) -> bool {
        let Some(t) = token else { return false };
        let mut s = self.sessions.lock().unwrap();
        let Some(&exp) = s.get(t) else { return false };
        let now = now_ms();
        if exp < now {
            s.remove(t);
            return false;
        }
        if touch {
            s.insert(t.to_string(), now + self.timeout_ms);
        }
        true
    }

    /// The kiosk ids that have a key.
    pub fn kiosk_ids(&self) -> Vec<String> {
        self.data.lock().unwrap().as_ref().and_then(|d| d["kiosks"].as_object().map(|m| m.keys().cloned().collect())).unwrap_or_default()
    }

    /// Is `key` the kiosk's key (compared by its SHA-256, in equal time)?
    pub fn kiosk_key_ok(&self, id: &str, key: &str) -> bool {
        if key.is_empty() { return false; }
        let d = self.data.lock().unwrap();
        let Some(h) = d.as_ref().and_then(|d| d["kiosks"][id]["hash"].as_str()) else { return false };
        same(&super::kiosk::sha256_hex(key.as_bytes()), h)
    }

    fn write_data(&self, d: &mut Option<Value>, v: Value) -> bool {
        let Ok(t) = serde_json::to_string_pretty(&v) else { return false };
        let tmp = self.file.with_extension("tmp");
        if std::fs::write(&tmp, t + "\n").and_then(|_| std::fs::rename(&tmp, &self.file)).is_err() { return false; }
        *d = Some(v);
        true
    }

    /// A new key for a kiosk (the old link stops working). `None` when the file can't be written.
    pub fn kiosk_new_key(&self, id: &str) -> Option<String> {
        let mut b = [0u8; 18];
        getrandom::getrandom(&mut b).ok()?;
        let key = crate::util::b64_encode(&b).replace('+', "-").replace('/', "_").trim_end_matches('=').to_string();
        let mut d = self.data.lock().unwrap();
        let mut v = d.clone().unwrap_or_else(|| json!({}));
        v["kiosks"][id] = json!({ "hash": super::kiosk::sha256_hex(key.as_bytes()) });
        self.write_data(&mut d, v).then_some(key)
    }

    /// Lock a kiosk out. False when it had no key.
    pub fn kiosk_revoke(&self, id: &str) -> bool {
        let mut d = self.data.lock().unwrap();
        let Some(mut v) = d.clone().filter(|v| v["kiosks"][id].is_object()) else { return false };
        v["kiosks"].as_object_mut().unwrap().shift_remove(id);
        self.write_data(&mut d, v)
    }

    pub fn whoami(&self, token: Option<&str>) -> Value {
        json!({ "setup": self.is_setup(token, false), "pinSet": self.pin_set() })
    }

    pub fn unlock(&self, pin: &Value, addr: &str) -> Value {
        let now = now_ms();
        let mut bad = self.bad_pins.lock().unwrap();
        let tries: Vec<f64> = bad.get(addr).map(|v| v.iter().copied().filter(|t| now - t < 60_000.0).collect()).unwrap_or_default();
        if tries.len() >= 5 {
            return json!({ "ok": false, "message": "TOO MANY TRIES, WAIT A MINUTE" });
        }
        let pin_s = pin.as_str();
        if !self.pin_set() {
            let ok = pin_s.map_or(false, |p| (4..=12).contains(&p.chars().count()) && !p.chars().any(|c| c.is_whitespace()));
            if !ok {
                return json!({ "ok": false, "needPin": true, "message": "SET A SETUP PIN: 4 TO 12 CHARACTERS" });
            }
            let salt = random_hex(16);
            let hash = hex(&pbkdf2_sha1(pin_s.unwrap().as_bytes(), salt.as_bytes(), PIN_ITER));
            let mut d = self.data.lock().unwrap();
            let mut o: Map<String, Value> = d.as_ref().and_then(|v| v.as_object().cloned()).unwrap_or_default(); // kiosk keys stay
            o.insert("salt".into(), json!(salt));
            o.insert("iter".into(), json!(PIN_ITER));
            o.insert("hash".into(), json!(hash));
            let v = Value::Object(o);
            if let Ok(t) = serde_json::to_string_pretty(&v) {
                let tmp = self.file.with_extension("tmp");
                if std::fs::write(&tmp, t + "\n").and_then(|_| std::fs::rename(&tmp, &self.file)).is_err() {
                    return json!({ "ok": false, "message": "PIN NOT SAVED" });
                }
            }
            *d = Some(v);
        } else if !pin_s.map_or(false, |p| self.pin_ok(p)) {
            let mut t = tries;
            t.push(now);
            bad.insert(addr.to_string(), t);
            return json!({ "ok": false, "message": "WRONG PIN" });
        }
        let key = random_hex(24);
        self.sessions.lock().unwrap().insert(key.clone(), now + self.timeout_ms);
        json!({ "ok": true, "key": key, "message": "SETUP UNLOCKED" })
    }

    pub fn lock(&self, token: Option<&str>) -> Value {
        if let Some(t) = token {
            self.sessions.lock().unwrap().remove(t);
        }
        json!({ "ok": true, "message": "LOCKED" })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pbkdf2_matches_rfc6070() {
        // RFC 6070 test vector 1 and 2 (PBKDF2-HMAC-SHA1)
        assert_eq!(hex(&pbkdf2_sha1(b"password", b"salt", 1)), "0c60c80f961f0e71f3a9b524af6012062fe037a6");
        assert_eq!(hex(&pbkdf2_sha1(b"password", b"salt", 2)), "ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957");
    }

    #[test]
    fn first_unlock_sets_pin_then_checks_it() {
        let dir = std::env::temp_dir().join(format!("qlx-access-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = Access::new(dir.join("x.access.json"), None, 30.0);
        assert_eq!(a.unlock(&json!("12"), "1.1.1.1")["needPin"], true);
        let r = a.unlock(&json!("4321"), "1.1.1.1");
        assert_eq!(r["ok"], true);
        let key = r["key"].as_str().unwrap().to_string();
        assert!(a.is_setup(Some(&key), true));
        a.lock(Some(&key));
        assert!(!a.is_setup(Some(&key), false));
        // a second copy reading the file knows the PIN
        let b = Access::new(dir.join("x.access.json"), None, 30.0);
        assert_eq!(b.unlock(&json!("0000"), "2.2.2.2")["message"], "WRONG PIN");
        assert_eq!(b.unlock(&json!("4321"), "2.2.2.2")["ok"], true);
    }

    #[test]
    fn five_wrong_pins_lock_the_address_out() {
        let a = Access::new(std::env::temp_dir().join("never.access.json"), Some("9999".into()), 30.0);
        for _ in 0..5 {
            assert_eq!(a.unlock(&json!("1"), "9.9.9.9")["message"], "WRONG PIN");
        }
        assert_eq!(a.unlock(&json!("9999"), "9.9.9.9")["ok"], false);
        assert_eq!(a.unlock(&json!("9999"), "8.8.8.8")["ok"], true);
    }
}
