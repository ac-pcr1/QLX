//! An sACN (E1.31) receiver that trusts nothing the sender says about itself: it parses packets off the wire and
//! measures frame rate, sequence loss, priority, sync packets, coverage and who is on top, per source and universe.
//! Time is passed in (seconds), so the analysis is tested without a network.

use std::collections::{BTreeMap, HashMap};

/// Sources that sent within this long ago count as sending now (two senders at once = split brain).
pub const ACTIVE_S: f64 = 0.1;
pub const LIVE_S: f64 = 1.0; // a source with no packet for this long is not live (E1.31 itself allows 2.5 s)

#[derive(Clone, Debug)]
pub struct Pkt { pub cid: [u8; 16], pub name: String, pub priority: u8, pub seq: u8, pub universe: u16, pub sync: u16, pub terminated: bool, pub is_sync: bool, pub data: Vec<u8> }

pub fn hex(c: &[u8; 16]) -> String { c.iter().map(|b| format!("{b:02x}")).collect() }

pub fn parse(b: &[u8]) -> Option<Pkt> {
    if b.len() < 49 || &b[4..16] != b"ASC-E1.17\0\0\0" { return None; }
    let mut cid = [0u8; 16];
    cid.copy_from_slice(&b[22..38]);
    let vector = u32::from_be_bytes([b[40], b[41], b[42], b[43]]);
    match vector {
        1 => Some(Pkt { cid, name: String::new(), priority: 0, seq: b[44], universe: 0, sync: u16::from_be_bytes([b[45], b[46]]), terminated: false, is_sync: true, data: vec![] }),
        2 if b.len() >= 126 => {
            let name = String::from_utf8_lossy(&b[44..108]).trim_end_matches('\0').to_string();
            let n = (u16::from_be_bytes([b[123], b[124]]) as usize).saturating_sub(1).min(512).min(b.len() - 126);
            Some(Pkt { cid, name, priority: b[108], seq: b[111], universe: u16::from_be_bytes([b[113], b[114]]), sync: u16::from_be_bytes([b[109], b[110]]),
                terminated: b[112] & 0x40 != 0, is_sync: false, data: b[126..126 + n].to_vec() })
        }
        _ => None,
    }
}

#[derive(Default, Clone)]
pub struct Stream {
    pub name: String, pub first: f64, pub last: f64, pub count: u64, pub lost: u64, pub out_of_order: u64, pub max_gap: f64,
    pub expect: Option<u8>, pub priority: u8, pub prios: BTreeMap<u8, u64>, pub sync_addr: u16, pub terminated: u64,
    /// One count per whole second since `first`.
    pub per_sec: Vec<u32>,
    pub data: Vec<u8>,
}

#[derive(Default)]
pub struct Recorder {
    pub streams: HashMap<(String, u16), Stream>,
    /// Sync packets per sync address: (count, first, last).
    pub syncs: HashMap<u16, (u64, f64, f64)>,
    /// Per universe: total time (s) with no live source, longest such stretch, and when the current one began.
    pub uncovered: HashMap<u16, (f64, f64, Option<f64>)>,
    /// Per universe: time two or more live sources shared the top priority at or above `top_min`, with episodes.
    pub dual: HashMap<u16, (f64, Vec<(f64, f64)>)>,
    pub events: Vec<(f64, String)>,
    pub top_min: u8,
    pub last_tick: Option<f64>,
    pub watched: Vec<u16>,
    pub started: f64,
    pub bad_packets: u64,
}

impl Recorder {
    pub fn new(universes: &[u16], top_min: u8, now: f64) -> Self { Recorder { watched: universes.to_vec(), top_min, started: now, ..Default::default() } }

    pub fn ingest(&mut self, now: f64, p: &Pkt) {
        if p.is_sync {
            let e = self.syncs.entry(p.sync).or_insert((0, now, now));
            e.0 += 1; e.2 = now;
            return;
        }
        let key = (hex(&p.cid), p.universe);
        let new = !self.streams.contains_key(&key);
        let s = self.streams.entry(key.clone()).or_insert_with(|| Stream { first: now, last: now, ..Default::default() });
        if new { self.events.push((now, format!("source {} ({}) appears on U{} at priority {}", &key.0[..8], p.name, p.universe, p.priority))); }
        else {
            s.max_gap = s.max_gap.max(now - s.last);
            if p.priority != s.priority { self.events.push((now, format!("source {} ({}) U{} priority {} -> {}", &key.0[..8], p.name, p.universe, s.priority, p.priority))); }
        }
        if let Some(e) = s.expect {
            let d = p.seq.wrapping_sub(e);
            if d != 0 { if d < 128 { s.lost += d as u64; } else { s.out_of_order += 1; } }
        }
        s.expect = Some(p.seq.wrapping_add(1));
        if p.terminated { s.terminated += 1; self.events.push((now, format!("source {} ({}) U{} terminated", &key.0[..8], p.name, p.universe))); s.last = now; return; }
        s.name = p.name.clone(); s.last = now; s.count += 1; s.priority = p.priority; s.sync_addr = p.sync; s.data = p.data.clone();
        *s.prios.entry(p.priority).or_default() += 1;
        let sec = (now - s.first) as usize;
        if s.per_sec.len() <= sec { s.per_sec.resize(sec + 1, 0); }
        s.per_sec[sec] += 1;
    }

    /// Live sources on a universe: (cid, priority).
    pub fn live(&self, u: u16, now: f64) -> Vec<(&str, u8)> {
        self.streams.iter().filter(|((_, uu), s)| *uu == u && s.terminated_after_last() == false && now - s.last <= LIVE_S).map(|((c, _), s)| (c.as_str(), s.priority)).collect()
    }

    /// Call every ~50 ms. Accumulates coverage and shared-top time.
    pub fn tick(&mut self, now: f64) {
        let dt = self.last_tick.map_or(0.0, |t| now - t);
        self.last_tick = Some(now);
        if now - self.started < 2.0 { return; } // let everything start
        for u in self.watched.clone() {
            let live: Vec<u8> = self.live(u, now).iter().map(|(_, p)| *p).collect();
            let sending: Vec<u8> = self.streams.iter().filter(|((_, uu), s)| *uu == u && now - s.last <= ACTIVE_S && s.count > 0).map(|(_, s)| s.priority).collect();
            let c = self.uncovered.entry(u).or_insert((0.0, 0.0, None));
            if live.is_empty() {
                c.0 += dt;
                let since = *c.2.get_or_insert(now - dt);
                c.1 = c.1.max(now - since);
            } else { c.2 = None; }
            let top = sending.iter().copied().max().unwrap_or(0);
            let n_top = sending.iter().filter(|p| **p == top).count();
            let d = self.dual.entry(u).or_insert((0.0, vec![]));
            let (cur_open, top_min) = (d.1.last().map_or(false, |e| e.1 < 0.0), self.top_min);
            if n_top >= 2 && top >= top_min {
                d.0 += dt;
                if cur_open { } else { d.1.push((now, -1.0)); }
            } else if cur_open { let l = d.1.last_mut().unwrap(); l.1 = now; }
        }
    }

    /// The winning level per slot on a universe now (highest priority, then HTP), for continuity checks.
    pub fn merged(&self, u: u16, now: f64) -> Vec<u8> {
        let mut out = vec![0u8; 512];
        let mut pri = vec![0u8; 512];
        let mut any = vec![false; 512];
        for ((_, uu), s) in &self.streams {
            if *uu != u || now - s.last > LIVE_S || s.data.is_empty() { continue; }
            for (i, v) in s.data.iter().enumerate() {
                if !any[i] || s.priority > pri[i] || (s.priority == pri[i] && *v > out[i]) { out[i] = *v; pri[i] = s.priority; any[i] = true; }
            }
        }
        out
    }
}

impl Stream { fn terminated_after_last(&self) -> bool { false } }

/// Frame rate per second for a stream over `[from, to)` seconds since the run started, skipping `skip` windows
/// (failovers). Returns (windows counted, windows below `lo`·hz, windows above `hi`·hz, min, mean, max).
pub fn rate_stats(s: &Stream, run_start: f64, from: f64, to: f64, skip: &[(f64, f64)], hz: f64, lo: f64, hi: f64) -> (u32, u32, u32, f64, f64, f64) {
    let (mut n, mut below, mut above, mut mn, mut mx, mut sum) = (0u32, 0u32, 0u32, f64::MAX, 0.0f64, 0.0f64);
    for (i, c) in s.per_sec.iter().enumerate() {
        let t0 = s.first - run_start + i as f64;
        if t0 < from || t0 + 1.0 > to || i == 0 || i + 1 >= s.per_sec.len() { continue; } // first and last second are partial
        if skip.iter().any(|(a, b)| t0 + 1.0 > *a && t0 < *b) { continue; }
        let c = *c as f64;
        n += 1; sum += c; mn = mn.min(c); mx = mx.max(c);
        if c < hz * lo { below += 1; }
        if c > hz * hi { above += 1; }
    }
    (n, below, above, if n == 0 { 0.0 } else { mn }, if n == 0 { 0.0 } else { sum / n as f64 }, mx)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn packet(cid: u8, universe: u16, prio: u8, seq: u8, sync: u16, term: bool, level: u8) -> Vec<u8> {
        let mut b = vec![0u8; 126 + 512];
        b[0..2].copy_from_slice(&0x0010u16.to_be_bytes());
        b[4..16].copy_from_slice(b"ASC-E1.17\0\0\0");
        b[22..38].copy_from_slice(&[cid; 16]);
        b[40..44].copy_from_slice(&2u32.to_be_bytes());
        b[44..44 + 4].copy_from_slice(b"TEST");
        b[108] = prio; b[109..111].copy_from_slice(&sync.to_be_bytes()); b[111] = seq;
        b[112] = if term { 0x40 } else { 0 };
        b[113..115].copy_from_slice(&universe.to_be_bytes());
        b[123..125].copy_from_slice(&513u16.to_be_bytes());
        b[126..].fill(level);
        b
    }
    pub fn sync_packet(cid: u8, seq: u8, addr: u16) -> Vec<u8> {
        let mut b = vec![0u8; 49];
        b[4..16].copy_from_slice(b"ASC-E1.17\0\0\0");
        b[22..38].copy_from_slice(&[cid; 16]);
        b[40..44].copy_from_slice(&1u32.to_be_bytes());
        b[44] = seq; b[45..47].copy_from_slice(&addr.to_be_bytes());
        b
    }

    #[test]
    fn parses_data_and_sync() {
        let p = parse(&packet(7, 3, 150, 9, 5, false, 200)).unwrap();
        assert_eq!((p.universe, p.priority, p.seq, p.sync, p.terminated, p.name.as_str(), p.data.len(), p.data[0]), (3, 150, 9, 5, false, "TEST", 512, 200));
        assert!(parse(&packet(7, 3, 150, 9, 5, true, 0)).unwrap().terminated);
        let s = parse(&sync_packet(7, 1, 5)).unwrap();
        assert!(s.is_sync && s.sync == 5);
        assert!(parse(b"not sacn").is_none());
    }

    /// `sources`: (cid, priority) all sending at `hz` between from and to, interleaved in time order.
    fn feed_all(r: &mut Recorder, from: f64, to: f64, hz: f64, sources: &[(u8, u8)], u: u16) {
        let n = ((to - from) * hz) as usize;
        for i in 0..n {
            let t = from + i as f64 / hz;
            for (cid, prio) in sources { r.ingest(t, &parse(&packet(*cid, u, *prio, i as u8, 0, false, 10)).unwrap()); }
            if i % 2 == 0 { r.tick(t); }
        }
    }
    fn feed(r: &mut Recorder, from: f64, to: f64, hz: f64, cid: u8, prio: u8, u: u16) { feed_all(r, from, to, hz, &[(cid, prio)], u); }

    #[test]
    fn rate_loss_and_gap() {
        let mut r = Recorder::new(&[1], 150, 0.0);
        feed(&mut r, 0.0, 10.0, 40.0, 1, 150, 1);
        let s = &r.streams[&(hex(&[1; 16]), 1)];
        assert_eq!((s.lost, s.out_of_order), (0, 0));
        let (n, below, above, mn, mean, mx) = rate_stats(s, 0.0, 0.0, 10.0, &[], 40.0, 0.9, 1.1);
        assert!(n >= 7 && below == 0 && above == 0 && (mean - 40.0).abs() < 1.0 && mn >= 39.0 && mx <= 41.0, "{n} {below} {above} {mn} {mean} {mx}");
        // lose three packets
        let mut r = Recorder::new(&[1], 150, 0.0);
        for (i, seq) in [0u8, 1, 2, 6, 7].iter().enumerate() { r.ingest(i as f64 * 0.025, &parse(&packet(1, 1, 150, *seq, 0, false, 0)).unwrap()); }
        assert_eq!(r.streams.values().next().unwrap().lost, 3);
        r.ingest(1.0, &parse(&packet(1, 1, 150, 3, 0, false, 0)).unwrap());
        assert_eq!(r.streams.values().next().unwrap().out_of_order, 1);
    }

    #[test]
    fn dual_top_priority_and_coverage() {
        // a killed leader's last packets followed by the follower rising 200 ms later is not two senders
        let mut r = Recorder::new(&[1], 150, 0.0);
        feed_all(&mut r, 0.0, 4.0, 40.0, &[(1, 150), (2, 140)], 1);
        feed_all(&mut r, 4.0, 4.2, 40.0, &[(2, 140)], 1);
        feed_all(&mut r, 4.2, 8.0, 40.0, &[(2, 150)], 1);
        assert_eq!(r.dual[&1].0, 0.0);
        let mut r = Recorder::new(&[1], 150, 0.0);
        feed_all(&mut r, 0.0, 6.0, 40.0, &[(1, 150), (2, 140)], 1); // follower below: fine
        assert_eq!(r.dual[&1].0, 0.0);
        let mut r = Recorder::new(&[1], 150, 0.0);
        feed_all(&mut r, 0.0, 6.0, 40.0, &[(1, 150), (2, 150)], 1);
        assert!(r.dual[&1].0 > 3.0, "{}", r.dual[&1].0);
        assert_eq!(r.uncovered[&1].0, 0.0);
        // everything goes quiet for 3 s
        let mut r = Recorder::new(&[1], 150, 0.0);
        feed(&mut r, 0.0, 4.0, 40.0, 1, 150, 1);
        for i in 0..80 { r.tick(4.0 + i as f64 * 0.05); }
        assert!(r.uncovered[&1].1 > 1.5, "{:?}", r.uncovered[&1]);
    }

    #[test]
    fn merged_takes_priority_then_htp() {
        let mut r = Recorder::new(&[1], 150, 0.0);
        r.ingest(1.0, &parse(&packet(1, 1, 150, 0, 0, false, 50)).unwrap());
        r.ingest(1.0, &parse(&packet(2, 1, 140, 0, 0, false, 200)).unwrap());
        assert_eq!(r.merged(1, 1.0)[0], 50, "higher priority wins even when lower");
        r.ingest(1.0, &parse(&packet(3, 1, 150, 0, 0, false, 90)).unwrap());
        assert_eq!(r.merged(1, 1.0)[0], 90, "equal priority: HTP");
    }
}
