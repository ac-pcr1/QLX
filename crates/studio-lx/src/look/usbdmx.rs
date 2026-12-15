//! USB DMX output: Enttec DMX USB Pro (and compatibles that speak its API: DMXking ultraDMX, Ntek Pro-class) and
//! Enttec Open DMX. One adapter, one DMX line, one universe.
//!
//! A `SerialLink` is the only thing that touches the port, so the framing, the worker thread and the sender are
//! tested against a fake device. The real link (`open_serial`) is the `serialport` crate and has not been run against
//! hardware yet; see docs/USB-DMX.md for what is and is not verified.
//!
//! - PRO: serial 57600 8N1, "Output Only Send DMX Packet" (label 6). The widget makes the DMX break, mark-after-break
//!   and refresh itself, so the host sends a frame when the data changes and once a second as a keep-alive.
//! - OPEN: serial 250000 8N2. The host makes the break (BREAK condition on the port), then start code and 512 slots,
//!   over and over. The break timing is the operating system's, so it is best effort; PRO is the one to buy.
//!
//! The worker runs on its own thread: a PRO frame is 518 bytes at 57600 baud (about 90 ms on the wire) and must never
//! slow the sACN / Art-Net tick. The tick only drops the latest frame into a mailbox.

use std::io;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Enttec Pro: start of message, end of message, label 6 (output only send DMX packet).
pub const PRO_START: u8 = 0x7E;
pub const PRO_END: u8 = 0xE7;
pub const PRO_LABEL_SEND_DMX: u8 = 6;

/// How often an unchanged frame is sent again to a PRO widget (it keeps refreshing the line by itself).
pub const KEEPALIVE: Duration = Duration::from_millis(1000);
/// OPEN: pause between frames (about 30 per second, which is under the 44 per second of a full 512 slot frame).
pub const OPEN_PERIOD: Duration = Duration::from_millis(33);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Pro,
    Open,
}

impl Kind {
    /// The output protocol ids in outputs.json.
    pub fn from_protocol(p: &str) -> Option<Kind> {
        match p { "usbpro" => Some(Kind::Pro), "usbopen" => Some(Kind::Open), _ => None }
    }
    pub fn baud(self) -> u32 { match self { Kind::Pro => 57_600, Kind::Open => 250_000 } }
}

/// The port, as the worker needs it.
pub trait SerialLink: Send {
    fn write_all(&mut self, buf: &[u8]) -> io::Result<()>;
    /// Hold the TX line low (`true`) or release it (`false`). OPEN only.
    fn set_break(&mut self, on: bool) -> io::Result<()>;
    /// Bytes waiting from the device, `Ok(0)` when the read timed out (RDM replies). Output-only links answer 0.
    fn read(&mut self, _buf: &mut [u8]) -> io::Result<usize> { Ok(0) }
}

/// Opens a port by name for a kind of adapter. Swapped for a fake in tests.
pub type Opener = Arc<dyn Fn(&str, Kind) -> Result<Box<dyn SerialLink>, String> + Send + Sync>;

/// One Enttec Pro message: `7E label len_lsb len_msb data… E7`.
pub fn pro_message(label: u8, data: &[u8]) -> Vec<u8> {
    let mut m = Vec::with_capacity(5 + data.len());
    m.extend_from_slice(&[PRO_START, label, (data.len() & 0xff) as u8, (data.len() >> 8) as u8]);
    m.extend_from_slice(data);
    m.push(PRO_END);
    m
}

/// Label 6 with start code 0 and the slots (513 bytes at most: the widget takes 25 to 513).
pub fn build_pro_dmx(slots: &[u8]) -> Vec<u8> {
    let n = slots.len().min(512);
    let mut body = Vec::with_capacity(1 + n);
    body.push(0);
    body.extend_from_slice(&slots[..n]);
    pro_message(PRO_LABEL_SEND_DMX, &body)
}

/// OPEN: start code 0 then 512 slots; the break before it is the port's BREAK condition.
pub fn build_open_frame(slots: &[u8]) -> Vec<u8> {
    let mut f = vec![0u8; 513];
    let n = slots.len().min(512);
    f[1..1 + n].copy_from_slice(&slots[..n]);
    f
}

#[derive(Clone, Debug, Default)]
pub struct UsbStats {
    pub frames: u64,
    pub errors: u64,
    pub last_error: Option<String>,
}

struct Mail {
    frame: Option<[u8; 512]>,
    dirty: bool,
    /// Send zeros once, then stop (stream terminated: a widget keeps its last frame, so a stop must blank the line).
    blackout: bool,
    stop: bool,
}

struct Shared {
    mail: Mutex<Mail>,
    cv: Condvar,
    stats: Mutex<UsbStats>,
}

/// One running adapter: the worker thread and its mailbox.
pub struct UsbOut {
    pub port: String,
    pub kind: Kind,
    shared: Arc<Shared>,
    handle: Option<JoinHandle<Box<dyn SerialLink>>>,
}

fn note(shared: &Shared, r: io::Result<()>) -> bool {
    let mut st = shared.stats.lock().unwrap();
    match r {
        Ok(()) => true,
        Err(e) => { st.errors += 1; st.last_error = Some(e.to_string()); false }
    }
}

fn pro_worker(mut link: Box<dyn SerialLink>, shared: Arc<Shared>) -> Box<dyn SerialLink> {
    let mut last_sent = Instant::now() - KEEPALIVE;
    loop {
        let frame = {
            let mut m = shared.mail.lock().unwrap();
            loop {
                if m.stop { return link; }
                if m.blackout { m.blackout = false; m.frame = Some([0; 512]); m.dirty = false; break; }
                if m.dirty && m.frame.is_some() { m.dirty = false; break; }
                let due = KEEPALIVE.saturating_sub(last_sent.elapsed());
                if due.is_zero() && m.frame.is_some() { break; }
                m = shared.cv.wait_timeout(m, due.max(Duration::from_millis(5))).unwrap().0;
            }
            m.frame.unwrap_or([0; 512])
        };
        let ok = note(&shared, link.write_all(&build_pro_dmx(&frame)));
        if ok { shared.stats.lock().unwrap().frames += 1; }
        last_sent = Instant::now();
    }
}

fn open_worker(mut link: Box<dyn SerialLink>, shared: Arc<Shared>) -> Box<dyn SerialLink> {
    loop {
        let frame = {
            let mut m = shared.mail.lock().unwrap();
            if m.stop { return link; }
            if m.blackout { m.blackout = false; m.frame = Some([0; 512]); }
            m.dirty = false;
            m.frame
        };
        if let Some(f) = frame {
            let r = (|| {
                link.set_break(true)?;
                std::thread::sleep(Duration::from_micros(120)); // break: 88 us or more
                link.set_break(false)?;
                std::thread::sleep(Duration::from_micros(16)); // mark after break: 8 us or more
                link.write_all(&build_open_frame(&f))
            })();
            if note(&shared, r) { shared.stats.lock().unwrap().frames += 1; }
        }
        let m = shared.mail.lock().unwrap();
        if m.stop { return link; }
        let _ = shared.cv.wait_timeout(m, OPEN_PERIOD).unwrap();
    }
}

impl UsbOut {
    /// Open the port and start the worker. The error is the port's own, for the OUTPUTS row.
    pub fn start(port: &str, kind: Kind, opener: &Opener) -> Result<UsbOut, String> {
        let link = opener(port, kind)?;
        UsbOut::from_link(port, kind, link)
    }

    /// Start the worker on a port that is already open (also how a port comes back from an RDM session).
    pub fn from_link(port: &str, kind: Kind, link: Box<dyn SerialLink>) -> Result<UsbOut, String> {
        let shared = Arc::new(Shared { mail: Mutex::new(Mail { frame: None, dirty: false, blackout: false, stop: false }), cv: Condvar::new(), stats: Mutex::new(UsbStats::default()) });
        let s2 = shared.clone();
        let handle = std::thread::Builder::new().name(format!("usbdmx {port}")).spawn(move || match kind { Kind::Pro => pro_worker(link, s2), Kind::Open => open_worker(link, s2) })
            .map_err(|e| e.to_string())?;
        Ok(UsbOut { port: port.into(), kind, shared, handle: Some(handle) })
    }

    /// The tick's latest levels for this adapter's universe.
    pub fn push(&self, slots: &[u8]) {
        let mut f = [0u8; 512];
        let n = slots.len().min(512);
        f[..n].copy_from_slice(&slots[..n]);
        let mut m = self.shared.mail.lock().unwrap();
        if m.frame != Some(f) { m.dirty = true; }
        m.frame = Some(f);
        m.blackout = false;
        drop(m);
        self.shared.cv.notify_all();
    }

    /// Zeros on the line (the widget would otherwise hold the last frame).
    pub fn blackout(&self) {
        self.shared.mail.lock().unwrap().blackout = true;
        self.shared.cv.notify_all();
    }

    pub fn stats(&self) -> UsbStats { self.shared.stats.lock().unwrap().clone() }

    /// Blank the line if asked, then stop the worker and wait for it (the blackout is written first).
    pub fn close(mut self, blank: bool) {
        self.shutdown(blank);
    }

    /// Blank the line, stop the worker and hand the open port to the caller (an RDM session).
    pub fn take(mut self) -> Option<Box<dyn SerialLink>> {
        self.shutdown(true)
    }

    fn shutdown(&mut self, blank: bool) -> Option<Box<dyn SerialLink>> {
        if blank {
            // Let the worker write the zeros, then stop. Bounded: a PRO frame is about 90 ms on the wire.
            self.blackout();
            let t0 = Instant::now();
            while t0.elapsed() < Duration::from_millis(400) {
                if !self.shared.mail.lock().unwrap().blackout { break; }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        self.shared.mail.lock().unwrap().stop = true;
        self.shared.cv.notify_all();
        self.handle.take().and_then(|h| h.join().ok())
    }
}

impl Drop for UsbOut {
    fn drop(&mut self) { if self.handle.is_some() { let _ = self.shutdown(true); } }
}

// ---------------------------------------------------------------- the real port

struct RealLink(Box<dyn serialport::SerialPort>);

impl SerialLink for RealLink {
    fn write_all(&mut self, buf: &[u8]) -> io::Result<()> {
        use std::io::Write;
        self.0.write_all(buf)?;
        self.0.flush()
    }
    fn set_break(&mut self, on: bool) -> io::Result<()> {
        let r = if on { self.0.set_break() } else { self.0.clear_break() };
        r.map_err(|e| io::Error::new(io::ErrorKind::Other, e.to_string()))
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        use std::io::Read;
        match self.0.read(buf) { Ok(n) => Ok(n), Err(e) if e.kind() == io::ErrorKind::TimedOut => Ok(0), Err(e) => Err(e) }
    }
}

/// The serial port by name (`COM3`, `/dev/ttyUSB0`). Not run against hardware yet.
pub fn open_serial(name: &str, kind: Kind) -> Result<Box<dyn SerialLink>, String> {
    let p = serialport::new(name, kind.baud())
        .timeout(Duration::from_millis(100))
        .data_bits(serialport::DataBits::Eight)
        .parity(serialport::Parity::None)
        .stop_bits(match kind { Kind::Pro => serialport::StopBits::One, Kind::Open => serialport::StopBits::Two })
        .open()
        .map_err(|e| format!("{name}: {e}"))?;
    Ok(Box::new(RealLink(p)))
}

pub fn real_opener() -> Opener { Arc::new(open_serial) }

/// Serial ports on this machine, for the port picker. Names only; a missing list is an empty one.
pub fn list_ports() -> Vec<(String, String)> {
    serialport::available_ports().unwrap_or_default().into_iter().map(|p| {
        let what = match p.port_type {
            serialport::SerialPortType::UsbPort(u) => {
                let mut s = format!("USB {:04X}:{:04X}", u.vid, u.pid);
                if let Some(m) = u.product { s = format!("{m} \u{b7} {s}"); }
                s
            }
            serialport::SerialPortType::BluetoothPort => "BLUETOOTH".into(),
            serialport::SerialPortType::PciPort => "PCI".into(),
            serialport::SerialPortType::Unknown => String::new(),
        };
        (p.port_name, what)
    }).collect()
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
pub mod fake {
    use super::*;

    /// What the fake device saw, in order.
    #[derive(Clone, Debug, PartialEq)]
    pub enum Ev { Write(Vec<u8>), Break(bool) }

    #[derive(Clone, Default)]
    pub struct Log(pub Arc<Mutex<Vec<Ev>>>);
    impl Log {
        pub fn events(&self) -> Vec<Ev> { self.0.lock().unwrap().clone() }
        pub fn writes(&self) -> Vec<Vec<u8>> { self.events().into_iter().filter_map(|e| if let Ev::Write(w) = e { Some(w) } else { None }).collect() }
    }
    pub struct Fake { pub log: Log, pub fail: Arc<Mutex<bool>> }
    impl SerialLink for Fake {
        fn write_all(&mut self, buf: &[u8]) -> io::Result<()> {
            if *self.fail.lock().unwrap() { return Err(io::Error::new(io::ErrorKind::BrokenPipe, "unplugged")); }
            self.log.0.lock().unwrap().push(Ev::Write(buf.to_vec()));
            Ok(())
        }
        fn set_break(&mut self, on: bool) -> io::Result<()> { self.log.0.lock().unwrap().push(Ev::Break(on)); Ok(()) }
    }
    /// An opener whose devices all log to one place; `missing` names ports that do not exist.
    pub fn opener(log: &Log, fail: &Arc<Mutex<bool>>, missing: &'static [&'static str]) -> Opener {
        let (log, fail) = (log.clone(), fail.clone());
        Arc::new(move |name: &str, _k: Kind| {
            if missing.contains(&name) { return Err(format!("{name}: No such file or directory")); }
            Ok(Box::new(Fake { log: log.clone(), fail: fail.clone() }) as Box<dyn SerialLink>)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::fake::*;
    use super::*;

    fn wait<F: Fn() -> bool>(f: F) -> bool {
        for _ in 0..200 { if f() { return true; } std::thread::sleep(Duration::from_millis(10)); }
        false
    }

    #[test]
    fn pro_framing_matches_the_api_sheet() {
        let mut s = [0u8; 512];
        s[0] = 0xFF;
        s[511] = 0x10;
        let m = build_pro_dmx(&s);
        assert_eq!(m.len(), 518);
        assert_eq!(&m[..5], &[0x7E, 6, 0x01, 0x02, 0x00]); // 513 = 0x0201 little endian, then start code
        assert_eq!((m[5], m[516], m[517]), (0xFF, 0x10, 0xE7));
        // A short universe is not padded: the widget holds what it was not sent.
        let m = build_pro_dmx(&[1, 2, 3]);
        assert_eq!(m, vec![0x7E, 6, 4, 0, 0, 1, 2, 3, 0xE7]);
        assert_eq!(pro_message(3, &[]), vec![0x7E, 3, 0, 0, 0xE7]);
        let o = build_open_frame(&[9, 8]);
        assert_eq!((o.len(), o[0], o[1], o[2], o[3]), (513, 0, 9, 8, 0));
    }

    #[test]
    fn kinds_by_protocol_id() {
        assert_eq!(Kind::from_protocol("usbpro"), Some(Kind::Pro));
        assert_eq!(Kind::from_protocol("usbopen"), Some(Kind::Open));
        assert_eq!(Kind::from_protocol("sacn"), None);
        assert_eq!((Kind::Pro.baud(), Kind::Open.baud()), (57_600, 250_000));
    }

    #[test]
    fn pro_sends_on_change_and_blanks_on_close() {
        let (log, fail) = (Log::default(), Arc::new(Mutex::new(false)));
        let out = UsbOut::start("COM7", Kind::Pro, &opener(&log, &fail, &[])).unwrap();
        let mut f = [0u8; 512];
        f[0] = 200;
        out.push(&f);
        assert!(wait(|| log.writes().len() == 1));
        assert_eq!(log.writes()[0], build_pro_dmx(&f));
        out.push(&f); // unchanged: no new frame until the keep-alive
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(log.writes().len(), 1);
        f[1] = 50;
        out.push(&f);
        assert!(wait(|| log.writes().len() == 2));
        assert_eq!(log.writes()[1][5..7], [200, 50]);
        assert_eq!(out.stats().frames, 2);
        out.close(true);
        let w = log.writes();
        assert_eq!(*w.last().unwrap(), build_pro_dmx(&[0u8; 512]), "closing writes zeros so the widget does not hold the look");
        assert!(log.events().iter().all(|e| !matches!(e, Ev::Break(_))), "PRO makes its own break");
    }

    #[test]
    fn pro_coalesces_to_the_latest_frame() {
        let (log, fail) = (Log::default(), Arc::new(Mutex::new(false)));
        let out = UsbOut::start("COM7", Kind::Pro, &opener(&log, &fail, &[])).unwrap();
        for i in 1..=50u8 { out.push(&[i]); }
        assert!(wait(|| log.writes().last().map_or(false, |w| w[5] == 50)));
        assert!(log.writes().len() <= 50);
        out.close(false);
    }

    #[test]
    fn open_dmx_breaks_before_every_frame() {
        let (log, fail) = (Log::default(), Arc::new(Mutex::new(false)));
        let out = UsbOut::start("COM8", Kind::Open, &opener(&log, &fail, &[])).unwrap();
        out.push(&[7, 7, 7]);
        assert!(wait(|| log.writes().len() >= 2));
        out.close(false);
        let ev = log.events();
        assert_eq!(&ev[..3], &[Ev::Break(true), Ev::Break(false), Ev::Write(build_open_frame(&[7, 7, 7]))]);
        assert_eq!(ev[3], Ev::Break(true), "next frame starts with a break again");
    }

    #[test]
    fn a_dead_port_counts_errors_and_recovers() {
        let (log, fail) = (Log::default(), Arc::new(Mutex::new(false)));
        let out = UsbOut::start("COM7", Kind::Pro, &opener(&log, &fail, &[])).unwrap();
        *fail.lock().unwrap() = true;
        out.push(&[1]);
        assert!(wait(|| out.stats().errors > 0));
        assert_eq!(out.stats().last_error.as_deref(), Some("unplugged"));
        *fail.lock().unwrap() = false;
        out.push(&[2]);
        assert!(wait(|| log.writes().iter().any(|w| w[5] == 2)));
        out.close(false);
    }

    #[test]
    fn open_failure_reports_the_port() {
        let (log, fail) = (Log::default(), Arc::new(Mutex::new(false)));
        let e = UsbOut::start("COM99", Kind::Pro, &opener(&log, &fail, &["COM99"])).err().unwrap();
        assert!(e.starts_with("COM99"), "{e}");
    }
}
