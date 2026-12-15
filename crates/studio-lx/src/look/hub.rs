//! WebSocket hub for the look panel (port of the `/ws` part of `src/look/server.js`). Each client may subscribe to
//! live levels; state and show changes go to everyone.

use std::io::Write;
use std::net::TcpStream;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::Value;

use crate::ws::frame;

#[derive(Clone, Debug, Default)]
pub struct LevelSub {
    pub spaces: Vec<String>,
    pub stage: bool,
    pub programmer: bool,
}

pub struct Client {
    pub id: u64,
    stream: TcpStream,
    pub events: bool,
    pub levels: Option<LevelSub>,
    /// sACN monitor subscription: (universe, mini).
    pub sacn: Option<(Option<u16>, bool)>,
}

#[derive(Default)]
pub struct Hub {
    clients: Mutex<Vec<Client>>,
    next: Mutex<u64>,
}

impl Hub {
    pub fn new() -> Arc<Hub> {
        Arc::new(Hub::default())
    }
    fn lock(&self) -> MutexGuard<'_, Vec<Client>> {
        self.clients.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn add(&self, stream: &TcpStream) -> std::io::Result<u64> {
        let w = stream.try_clone()?;
        // a slow client is dropped rather than holding up the feed for everyone
        w.set_write_timeout(Some(Duration::from_millis(1500))).ok();
        let id = {
            let mut n = self.next.lock().unwrap_or_else(|e| e.into_inner());
            *n += 1;
            *n
        };
        self.lock().push(Client { id, stream: w, events: true, levels: None, sacn: None });
        Ok(id)
    }
    pub fn remove(&self, id: u64) {
        let mut c = self.lock();
        if let Some(i) = c.iter().position(|x| x.id == id) {
            let x = c.remove(i);
            let _ = x.stream.shutdown(std::net::Shutdown::Both);
        }
    }
    pub fn len(&self) -> usize {
        self.lock().len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn set_levels(&self, id: u64, sub: Option<LevelSub>) {
        if let Some(c) = self.lock().iter_mut().find(|c| c.id == id) {
            c.levels = sub;
        }
    }
    pub fn set_sacn(&self, id: u64, sub: Option<(Option<u16>, bool)>) {
        if let Some(c) = self.lock().iter_mut().find(|c| c.id == id) { c.sacn = sub; }
    }
    pub fn sacn_subs(&self) -> Vec<(u64, (Option<u16>, bool))> {
        self.lock().iter().filter_map(|c| c.sacn.map(|s| (c.id, s))).collect()
    }
    /// Distinct subscriptions with the clients that hold them, for building each snapshot once.
    pub fn subscriptions(&self) -> Vec<(u64, LevelSub)> {
        self.lock().iter().filter_map(|c| c.levels.clone().map(|l| (c.id, l))).collect()
    }
    fn write_to(&self, pick: impl Fn(&Client) -> bool, buf: &[u8]) {
        let mut dead = vec![];
        {
            let mut c = self.lock();
            for cl in c.iter_mut().filter(|c| pick(c)) {
                if cl.stream.write_all(buf).is_err() {
                    dead.push(cl.id);
                }
            }
        }
        for id in dead {
            self.remove(id);
        }
    }
    pub fn send(&self, id: u64, msg: &Value) {
        let buf = frame(0x1, msg.to_string().as_bytes());
        self.write_to(|c| c.id == id, &buf);
    }
    pub fn broadcast(&self, msg: &Value, filter: impl Fn(&Client) -> bool) {
        if self.is_empty() {
            return;
        }
        let buf = frame(0x1, msg.to_string().as_bytes());
        self.write_to(filter, &buf);
    }
    pub fn close_all(&self) {
        let mut c = self.lock();
        for cl in c.iter_mut() {
            let _ = cl.stream.write_all(&frame(0x8, &[]));
            let _ = cl.stream.shutdown(std::net::Shutdown::Both);
        }
        c.clear();
    }
    pub fn broadcast_all(&self, msg: &Value) {
        self.broadcast(msg, |_| true);
    }
    pub fn broadcast_events(&self, msg: &Value) {
        self.broadcast(msg, |c| c.events);
    }
}
