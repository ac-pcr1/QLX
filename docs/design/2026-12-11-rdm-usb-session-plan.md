# RDM USB session — implementation plan (Pro-class widget / Ntek)

**Date:** 2026-12-11  
**Status:** Design — implementation not started  
**Relates to:** `2026-12-10-rdm-in-patch-wizard.md`, `2026-12-05-local-rdm.md`, `rust/src/usb_dmx.rs` (commit `9796ab4`)

AC’s **Ntek** (RDM-capable, Pro-class USB widget) and the patch-wizard spec require **Enttec Pro USB framing** plus **E1.20 RDM** on the engine PC. This note is the concrete build plan: dependency, API mapping, framing, session lock, and state machine.

---

## 1. Goals and non-goals

### Goals

- **Setup-only RDM** on a local RS-485 segment via **USB Enttec Pro protocol** (labels 7 / 11, read label 5).
- **Pause show DMX** (label 6) on that port while an RDM session is active (**exclusive lock**).
- Implement discovery, GET/SET needed by patch wizard steps B–F (see §4).
- Reuse **`dmx512-rdm-protocol` 0.9.1** for on-wire RDM bytes; keep USB framing in QLX Rust.

### Non-goals (v1)

- RDM over sACN or Art-Net to QLX (per patch-wizard spec §2.1–2.2).
- Open DMX (`usb_dmx` `open` mode) for RDM.
- Ntek-specific drivers (treat as Pro-compatible COM @ 57600).
- E1.37 / RDMnet PIDs in wizard (crate supports them; wizard v1 uses core E1.20 only).
- Node look-server USB (Rust engine only for phase 1).

---

## 2. Dependency: `dmx512-rdm-protocol` 0.9.1

**Crate:** [dmx512-rdm-protocol](https://github.com/mpowell90/dmx512-rdm-protocol) — crates.io **0.9.1**, **MSRV 1.81**.

**QLX change:** bump `rust/Cargo.toml` `rust-version` to **1.81** before adding the dependency.

```toml
dmx512-rdm-protocol = { version = "0.9.1", default-features = true }
```

`default-features = true` enables `rdm` + `alloc` (heap `Vec`) — appropriate for the desktop engine.

### 2.1 Public API surface (what QLX uses)

| Area | Types / functions |
|------|-------------------|
| **UID** | `rdm::DeviceUID`, `rdm::SubDeviceId` |
| **Checksum** | `rdm::bsd_16_crc` |
| **Requests** | `rdm::request::RdmRequest`, `rdm::request::RequestParameter`, `RdmRequest::encode()` |
| **Responses** | `rdm::response::RdmResponse::decode()`, `RdmFrameResponse`, `DiscoveryUniqueBranchFrameResponse` |
| **Typed data** | `rdm::response::ResponseParameterData` (e.g. `GetDeviceInfo`, `GetDmxStartAddress`, `GetIdentifyDevice`) |
| **Errors** | `rdm::error::RdmError` |

**Not in crate:** Enttec 7E…E7 USB framing, serial I/O, discovery branching policy, session lock.

### 2.2 Extensions in crate (out of wizard v1 scope)

README lists support for **E1.37-1** (dimmer), **E1.37-2** (IPv4/DNS), **E1.37-5** (2024 general), **E1.37-7** (gateway/splitter), **E1.33** (RDMnet) via `ParameterId` / `RequestParameter` / `ResponseParameterData`. Patch wizard v1 uses **E1.20** PIDs only.

---

## 3. Enttec Pro USB framing (labels 6 / 7 / 11)

Reference implementation: QLC+ `plugins/dmxusb/src/enttecdmxusbpro.cpp`. Enttec API: [DMX USB Pro API PDF](https://cdn.enttec.com/pdf/assets/70304/70304_DMX_USB_PRO_API.pdf).

**Serial:** 57600 8N1 (existing `UsbDmxProtocol::Pro`).  
**Single-port widgets (Ntek):** port index **1** → discovery label **0x0B**, RDM send **0x07** (MK2 dual-port uses **0xB6** / **0x9D** — detect later).

### 3.1 Constants (`usb_pro_framing.rs`)

```text
PRO_START              = 0x7E
PRO_END                = 0xE7
LABEL_RECV_DMX         = 0x05   // inbound payload (RDM reply)
LABEL_SEND_DMX         = 0x06   // show output (existing usb_dmx.rs)
LABEL_RDM_SEND         = 0x07   // port 1 GET/SET RDM
LABEL_READ_SERIAL      = 0x0A   // widget serial → controller UID
LABEL_RDM_DISCOVERY    = 0x0B   // port 1 discovery
LABEL_RDM_RECV_TIMEOUT = 0x0C   // skip
LABEL_RDM_RECV_TIMEOUT2= 0x8E   // skip
LABEL_RDM_SEND2        = 0x9D   // port 2 (MK2)
LABEL_RDM_DISCOVERY2   = 0xB6   // port 2 (MK2)
MAX_READ_ATTEMPTS      = 5      // per QLC+
```

### 3.2 Structs

```rust
/// One complete Enttec application message (7E … E7).
pub struct EnttecProFrame {
    pub label: u8,
    pub data: Vec<u8>,   // length = len_lsb | (len_msb << 8)
}

pub struct EnttecProEncoder;

impl EnttecProEncoder {
    /// Label 6 — unchanged from build_pro_dmx(slots).
    pub fn send_dmx_packet(start_code_and_slots: &[u8]) -> EnttecProFrame;

    /// Label 7 — GET/SET: data = [rdm_len_lsb, rdm_len_msb, ...RdmRequest::encode()...]
    pub fn rdm_send_port1(rdm_frame: &[u8]) -> EnttecProFrame;

    /// Label 11 — discovery: data per widget (validate on Ntek; QLC uses RDMProtocol packet + label 11).
    pub fn rdm_discovery_port1(discovery_payload: &[u8]) -> EnttecProFrame;

    pub fn to_bytes(frame: &EnttecProFrame) -> Vec<u8>; // 7E | label | len | data | E7
}

/// Stream parser — QLC readData() port.
pub struct ProReader {
    buffer: Vec<u8>,
}

pub enum ProInbound {
    RdmPayload(Vec<u8>),      // label 5, bytes for RdmResponse::decode
    RdmTimeout,               // 0x0C / 0x8E — consume, continue scan
    SerialNumber(Vec<u8>),
    Ignored { label: u8 },
}

impl ProReader {
    pub fn push(&mut self, chunk: &[u8]);
    /// Non-blocking: return first complete RDM-relevant packet if any.
    pub fn next_rdm_payload(&mut self) -> Option<ProInbound>;
}
```

### 3.3 Outbound framing rules

| Label | When | Body |
|-------|------|------|
| **6** | Show mode tick | `[dmx_start_code=0, 512 slots]` — existing `build_pro_dmx` |
| **7** | GET/SET RDM | `len_lo, len_hi` + **`RdmRequest::encode()`** full RDM frame |
| **11** | Discovery | Enttec specifies **38-byte** `DISC_UNIQUE_BRANCH` request; QLC wraps via `RDMProtocol::packetizeCommand` then label 11. **Phase 3 manual test:** compare `RdmRequest::encode(DiscUniqueBranch {…})` to Ntek acceptance; add golden hex fixture from one working discovery. |

### 3.4 Inbound parse (label 5)

On **label 5** (`RECV_DMX_PKT`):

1. Skip status byte at offset 4; if parsing for RDM, adjust length like QLC (`data_len -= 1` when `RDM != None`).
2. Extract payload bytes; pass to **`RdmResponse::decode(&payload)`**.
3. Discovery replies may be **`DiscoveryUniqueBranchFrame`** (FE/AA preamble) rather than 0xCC frame — crate handles both in `RdmResponse::decode`.

### 3.5 Timeouts and retries

| Step | Policy |
|------|--------|
| After `write_all` + `flush` | `sleep(10ms)` |
| `read` empty, GET/SET | Up to **5** attempts, **100ms** between (widget queue) |
| Discovery | Same; zero bytes after retries → empty discover (spec §5.1) |
| Serial `timeout` | 50–100ms per read |
| Session operation | 2–5s outer timeout for wizard UX |
| Labels 12 / 8E | Ignore, continue buffer scan |

### 3.6 Controller source UID

Every `RdmRequest` needs **`source_uid`**:

- Read widget serial via label **0x0A** once at open (QLC `extractSerial`).
- Controller UID: manufacturer **0x454E** (ENTTEC “EN”) + device id derived from serial; **port_id** = 1 on single-output Ntek.
- Increment **`transaction_number`** per request (wrap `u8`).

---

## 4. Patch wizard spec → crate calls

Maps `2026-12-10-rdm-in-patch-wizard.md` steps to `dmx512-rdm-protocol` + session API.

| Wizard step | Session / crate |
|-------------|-----------------|
| **A — Segment & safety** | Open `UsbProPort`; optional label 0x0A for serial; no RDM encode. |
| **B — DISCOVER** | `DiscUniqueBranch { lower, upper }`, `DiscMute`, `DiscUnMute`; parse `DiscoveryUniqueBranchFrameResponse`; then per UID: `GetDeviceInfo`, `GetDeviceModelDescription`, `GetManufacturerLabel`, `GetDeviceLabel`, `GetDmxPersonality`, `GetDmxPersonalityDescription`, `GetDmxStartAddress`. |
| **B — IDENTIFY** | `SetIdentifyDevice { identify: true/false }`. |
| **C — Bind profile** | Same GETs; fingerprint from `DeviceInfo` + manufacturer/model ids (UI/library layer). |
| **E — SET address** | `SetDmxStartAddress { dmx_start_address }` → `GetDmxStartAddress` verify; handle NACK (`ResponseNackReasonCode`). |
| **F — APPLY** | Orchestration: rdm-only path **SET + verify before** show `config` save (spec §3 Step F); not crate. |

**Coexistence (spec §2.4):** sACN/Art-Net continue on other universes; segment under test muted. Engine **`begin_rdm_session`** stops label **6** on this COM port only.

---

## 5. USB RDM session module (`usb_rdm.rs`)

### 5.1 Refactor: shared `UsbProPort`

Replace `Mutex<Option<UsbDmxSender>>` with one handle per configured path:

```rust
pub enum UsbProMode {
    Show {
        universe: u16,
        last: Option<[u8; 512]>,
        sent_at: f64,
        packets: u64,
        errors: u64,
    },
    Rdm(UsbRdmSession),
}

pub struct UsbProPort {
    pub path: String,
    port: Box<dyn serialport::SerialPort>,
    mode: UsbProMode,
    reader: ProReader,
    /// Widget serial for controller UID
    widget_serial: Option<u32>,
}

impl UsbProPort {
    pub fn open(path: &str, universe: u16, proto: UsbDmxProtocol) -> Result<Self, String>;
    pub fn send_show(&mut self, outputs: &BTreeMap<u16, OutUniverse>, force: bool);
    pub fn begin_rdm_session(&mut self) -> Result<(), String>;
    pub fn end_rdm_session(&mut self, resume_show: bool) -> Result<(), String>;
    pub fn rdm_client(&mut self) -> Result<UsbRdmClient<'_>, String>;
}
```

- **`open`:** reject or separate path for `UsbDmxProtocol::Open` (no RDM).
- **`send_show`:** no-op if `mode != Show`.
- **`begin_rdm_session`:** requires `Show` → `Rdm(UsbRdmSession::new(controller_uid))`.
- **`end_rdm_session`:** drop session → `Show`; optional forced label-6 frame.

**Engine loop** (`server.rs`): call `usb_pro.send_show(...)` instead of `UsbDmxSender::send` when port is in show mode.

### 5.2 `UsbRdmSession` + `UsbRdmClient`

```rust
pub struct UsbRdmSession {
    controller_uid: DeviceUID,
    port_index: u8,           // 1 default
    transaction: u8,
    state: RdmSessionState,
    discovered: Vec<DeviceUID>,
}

pub struct UsbRdmClient<'a> {
    port: &'a mut UsbProPort,
    session: &'a mut UsbRdmSession,
}

impl UsbRdmClient<'_> {
    pub fn discover_all(&mut self) -> Result<Vec<DiscoveredDevice>, RdmSessionError>;
    pub fn query_patch_fields(&mut self, uid: DeviceUID) -> Result<PatchFields, RdmSessionError>;
    pub fn set_identify(&mut self, uid: DeviceUID, on: bool) -> Result<(), RdmSessionError>;
    pub fn set_start_address(&mut self, uid: DeviceUID, addr: u16) -> Result<(), RdmSessionError>;

    fn transact(
        &mut self,
        dest: DeviceUID,
        parameter: RequestParameter,
        discovery: bool,
    ) -> Result<RdmResponse, RdmSessionError>;
}
```

`DiscoveredDevice` / `PatchFields` map to wizard table columns (UID, manufacturer name from ESTA table + ids, model, label, personality, address, footprint, status).

### 5.3 Exclusive lock

| Rule | Implementation |
|------|----------------|
| One OS client per COM port | Document for operators; close EMU/QLC before session. |
| Show vs RDM | Single `UsbProPort.mode`; only one active. |
| Wizard entry | HTTP/API `rdm/session/begin` (future) sets `Rdm`; PIN + checklist. |
| Wizard exit / disconnect | `end_rdm_session`; clear IDENTIFY; release mode. |
| Concurrent HTTP | `Mutex<Option<UsbProPort>>` on `Server` — session APIs hold lock for whole transact. |

**Label 6 paused:** While `mode == Rdm(_)`, the main tick **does not** call `send_show` for that port. No interleaved label 6 during `transact` (spec: discovery pauses the line).

---

## 6. RDM session state machine

```mermaid
stateDiagram-v2
    direction LR
    [*] --> ShowIdle: open port / show mode
    ShowIdle --> RdmSession: begin_rdm_session
    RdmSession --> Discovering: discover_all
    Discovering --> BranchSearch: DiscUniqueBranch
    BranchSearch --> BranchSearch: halve UID range
    BranchSearch --> Muted: device found → DiscMute
    Muted --> BranchSearch: continue search
    BranchSearch --> Quiescent: range done
    Quiescent --> QueryDevice: GET PIDs per UID
    QueryDevice --> Quiescent: row complete / stale
    Quiescent --> Identifying: set_identify true
    Identifying --> Quiescent: timer / identify false
    Quiescent --> SettingAddress: set_start_address
    SettingAddress --> Verifying: GetDmxStartAddress
    Verifying --> Quiescent: ACK or NACK
    RdmSession --> ShowIdle: end_rdm_session
    ShowIdle --> [*]: close port
```

**States (Rust enum):**

```rust
pub enum RdmSessionState {
    Ready,
    Discovering { stack: Vec<(DeviceUID, DeviceUID)> }, // UID range stack for branch algorithm
    Quiescent { devices: Vec<DeviceUID> },
    Querying { uid: DeviceUID },
    Identifying { uid: DeviceUID, until: Instant },
    SettingAddress { uid: DeviceUID, new_addr: u16 },
}
```

Discovery algorithm: ANSI **DISC_UNIQUE_BRANCH** binary search with **DiscMute** / **DiscUnMute** (port from QLC `RDMProtocol` behavior); each branch request/response uses label **11** + `RdmResponse::DiscoveryUniqueBranchFrame`.

---

## 7. Module layout (Rust)

```text
rust/src/
  lib.rs              pub mod usb_pro; pub mod usb_pro_framing; pub mod usb_rdm;
  usb_dmx.rs            # PRO_* constants shared; build_pro_dmx; Open mode unchanged
  usb_pro.rs            # UsbProPort, Show/Rdm mode, open/send_show/session begin/end
  usb_pro_framing.rs    # EnttecProEncoder, ProReader
  usb_rdm.rs            # UsbRdmSession, UsbRdmClient, discovery, transact
```

Optional later: `rdm_http.rs` or routes in `server.rs` for SETUP wizard APIs.

---

## 8. Phased delivery

| Phase | Deliverable | Verify |
|-------|-------------|--------|
| **0** | MSRV 1.81, crate dep | `cargo test` |
| **1** | `usb_pro_framing` + unit tests (hex fixtures) | no hardware |
| **2** | `UsbProPort` refactor; show regression | `--usb-dmx` Ntek label 6 |
| **3** | `transact` + GET DeviceInfo / DmxStartAddress | one fixture on wire |
| **4** | Full discovery + IDENTIFY + SET/verify | compare QLC+ / RDMBench |
| **5** | HTTP + patch wizard UI steps A–F | spec §9 success |
| **6** | Recorded Ntek byte traces in tests | CI |

**Hardware note (Ntek):** Pro RX/TX @ 57600; RDM firmware; exclusive COM. No Bluepill-specific code.

---

## 9. Success criteria

Operator mutes the segment node, plugs **Pro-class USB** (Ntek), runs patch wizard **RDM on segment**, discovers fixtures, optionally SETs address with confirm, APPLYs profiles/fixtures — with **label 6 show traffic paused** for that port during the session, and **no claim of RDM over sACN**.

---

## 10. References

- `docs/design/2026-12-10-rdm-in-patch-wizard.md` — wizard UX and rules  
- `docs/design/2026-12-05-local-rdm.md` — safety, SET confirm policy  
- `rust/src/usb_dmx.rs` — label 6 today  
- QLC+ `enttecdmxusbpro.cpp` — framing and RDM loop  
- `dmx512-rdm-protocol` 0.9.1 — E1.20 encode/decode  