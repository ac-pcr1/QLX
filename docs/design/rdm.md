# RDM: discovery and fixture addressing from the panel

Status: PARTLY BUILT (Dec 15). Built: E1.20 packets and discovery (`look/rdm.rs`, checked against ETCLabs' open-source RDM test vectors), the Pro transport (`rdm_usb.rs`, UNVERIFIED on hardware), the exclusive-line session and `/api/rdm/*` (`rdm_session.rs`, Setup PIN), and an RDM block on SETTINGS > SYSTEM > OUTPUTS for USB PRO rows (open, discover, identify, set address / mode with read-back, close, 5 minute idle close). Not built: Art-Net RDM, CLI verbs (`RDM DISCOVER` needs the WASM parser), a separate page number 46, ESTA manufacturer table, address clash check against the patch. It pulls together the older notes in `ac-pcr1/qlx-dev` (`docs/design/2026-12-05-local-rdm.md`, `2026-12-10-rdm-in-patch-wizard.md`, `2026-12-11-rdm-usb-session-plan.md`, `docs/handoff/agent-handoff-outputs-rdm-quota.md`) and fits them to the Rust-only repo and the USB DMX output that now exists (`docs/DMX-OUTPUT.md`).

## 1. What it is for

An operator at the rack can see what is on one DMX line, flash the fixture they mean, read its address and mode, and change the address, without leaving Q-LX and without a second tool. It is a Setup job done off air. It is not a show path: levels for the show stay on sACN and Art-Net.

Out of scope: RDM over sACN (there is no reply path, ever), Bluetooth fixture control, RDMnet (E1.33), firmware update, sensors and lamp hours beyond showing what the fixture reports, and anything from the iPad, Companion or a Stream Deck.

## 2. What is feasible, by transport

| Transport | RDM | Verdict |
| --- | --- | --- |
| sACN | No. E1.31 carries levels only. | Never. No switch in the UI. |
| USB PRO (Enttec DMX USB Pro, Pro MK2, DMXking ultraDMX and other Pro-API widgets) | Yes. The widget makes the break, turns the line around and times the reply; the host sends and reads labelled messages. | **Phase 1.** Needs hardware that really implements the RDM labels (see section 3). |
| USB OPEN (Open DMX, bare USB-serial) | No. The OS makes the break and cannot meet RDM turnaround. | Never. The panel says so on that row. |
| Art-Net node with RDM | Yes, through the node: ArtTodRequest / ArtTodData for discovery, ArtRdm for GET/SET. Support depends on the node. | **Phase 2.** The OUTPUTS row already has a per-target RDM switch for Art-Net (`ARMED`, default off). |
| sACN to DMX gateways (ETC Net3, Luminex etc.) | RDM happens on the gateway, not through us. | Not reachable from Q-LX. Use the gateway's own tool. |

Software only cannot do it. A PC serial port cannot hold a 176 us break, a 12 us mark and a 176 us turnaround reliably, so a Pro-class widget or an RDM-capable Art-Net node is a hard requirement. Hardware needed for phase 1: one Enttec DMX USB Pro (or MK2, or a DMXking ultraDMX Pro) and a fixture that answers RDM. For phase 2: an Art-Net node whose data sheet lists RDM (Luminex LumiNode does Art-Net RDM; many cheap nodes do not).

## 3. What exists today and what is not verified

Built (see `crates/studio-lx/src/look/usbdmx.rs`): Pro label 6 frames, Open DMX frames, a worker thread per adapter, `SerialLink` trait, fake-device tests, the OUTPUTS row, port picker. Not yet exercised on real hardware.

For RDM the same module grows labels, not a new crate:

- Pro label 7 (send RDM packet), 11 (RDM discovery), 5 (received DMX / RDM reply), 10 (widget serial, gives our controller UID), 12 and 142 (reply timeout, skipped). Multi-port MK2 uses 0x9D and 0xB6 for port 2.
- These numbers come from the Enttec API sheet as ported by QLC+; they have not been checked against a widget by us. First hardware session: capture one discovery with a logic trace or QLC+, store it as a golden fixture.

## 4. Protocol layer (E1.20)

Write our own, no new crate. It is about 300 lines: a 24-byte header with source and destination UID, transaction number, port id, sub-device, command class and PID, parameter data, 16-bit additive checksum; encode requests; decode responses; DISC_UNIQUE_BRANCH binary search with DISC_MUTE and DISC_UN_MUTE. The crate `dmx512-rdm-protocol` was considered in the old repo plan; it needs Rust 1.81 and adds a dependency for code we can test byte for byte against the E1.20 examples.

PIDs used (E1.20 core only): DISC_UNIQUE_BRANCH, DISC_MUTE, DISC_UN_MUTE, DEVICE_INFO, DEVICE_LABEL (get), MANUFACTURER_LABEL, DEVICE_MODEL_DESCRIPTION, DMX_PERSONALITY (get, set), DMX_PERSONALITY_DESCRIPTION, DMX_START_ADDRESS (get, set), IDENTIFY_DEVICE (get, set), SUPPORTED_PARAMETERS. Manufacturer name comes from the ESTA manufacturer id table (a small embedded list, with the hex id shown when unknown).

Rules: one request at a time per port; ACK_TIMER and NACK reasons are shown as the fixture says them; a GET that times out twice marks the row STALE, never deletes it; we only SET what the operator asked for and read it back before showing it as done.

## 5. Exclusive line (the safety rule)

RDM and show DMX cannot share a wire. An RDM session on a USB row therefore:

1. Is refused unless Setup is unlocked, the space is not ON AIR, and the operator ticks "this line is mine, its node output is off".
2. Takes the port from the output worker: the worker writes zeros to the line (the widget would otherwise keep refreshing the last frame), then stops sending label 6 and releases the port to the session. Every other target keeps sending.
3. Ends on CLOSE, on leaving the page, on Setup lock, or after 5 minutes without a request. IDENTIFY is switched off for everything the session turned on, then the worker resumes with the latest frame.
4. A pair follower never opens a session (the leader owns the rig). The row is shown as FOLLOWER.

Art-Net RDM has no exclusive port, but the same checklist applies: the node port under test must be unplugged from the live rig or muted, and discovery floods are rate limited (one ArtTodRequest per 3 seconds, ArtRdm one at a time).

## 6. Panel sketch

New page SETTINGS > SYSTEM > RDM (CLI `RDM`, number 46), Setup PIN, hidden in RUN. The row for a USB PRO target in OUTPUTS gets an `RDM` button that opens it with that line preselected.

```
RDM · RACK 1 · USB PRO COM7                         [ DISCOVER ] [ CLOSE ]
[x] THIS LINE IS MINE · NODE OUTPUT OFF      SHOW OUTPUT ON THIS LINE: PAUSED
UID              MANUFACTURER   MODEL         LABEL     MODE        ADDR  PATCH   STATE
454E:00000A12    ROBE           ESPRITE       KEY L     MODE 2/ 36  101   101     OK
454E:00000A13    ROBE           ESPRITE       KEY R     MODE 2/ 36  137   137     OK
4C43:000000F0    CHAUVET        COLORADO 1    BACK 1    5CH         1     12      ADDR DIFFERS
                [ IDENTIFY ] [ SET ADDRESS… ] [ SET MODE… ] [ SELECT IN PATCH ]
```

- IDENTIFY toggles the fixture's identify light and stays on until pressed again or the session ends.
- SET ADDRESS confirms with old and new address and the fixtures that would clash on the same line, then writes and reads back. The PATCH column compares with the patch; changing the patch to match is a separate PATCH edit (button SELECT IN PATCH), never automatic.
- The terse operator labels and the command bar rule apply: `RDM DISCOVER`, `RDM IDENTIFY <uid>`, `RDM ADDRESS <uid> <n>`, `RDM CLOSE`. Every selection posts to the command line like the other pages.

## 7. Modules and API

```
crates/studio-lx/src/look/
  usbdmx.rs      port, labelled frames, worker (exists); add Rdm session mode (take / release the port)
  rdm.rs         E1.20 encode / decode, UID, PIDs, discovery search (pure, no I/O)
  rdm_usb.rs     Pro transport: label 7 / 11 / 5, retries, timeouts
  rdm_artnet.rs  phase 2: ArtTodRequest / ArtTodData / ArtRdm over the output socket
```

HTTP, all Setup-only: `POST /api/rdm/open {target}`, `POST /api/rdm/discover`, `GET /api/rdm/devices`, `POST /api/rdm/identify {uid, on}`, `POST /api/rdm/set {uid, address | personality}`, `POST /api/rdm/close`. Results go through the same SSE or poll the OUTPUTS page uses. Session state lives in the server, not the browser, so a browser refresh does not leave a line paused with nobody in charge.

## 8. Tests

- `rdm.rs`: byte-exact packets from the E1.20 examples, checksum, a mute / unmute / discovery search against a simulated responder tree (a fake bus with N UIDs, including two UIDs that collide on the first branch).
- Transport: fake `SerialLink` that answers label 7 / 11 with canned replies, drops, garbage and NACKs.
- Session: the output worker blanks and releases the port, a closed session resumes output, timeout and Setup lock end the session.
- Hardware, by hand: one Pro widget, three fixtures, compare with QLC+; record the traces as fixtures.

## 9. Phases

1. `rdm.rs` and the simulated bus (no hardware).
2. USB PRO transport and session lock, API, RDM page (read only: discover, identify).
3. SET address / mode with read-back; PATCH comparison.
4. Art-Net RDM on the OUTPUTS row switch.

## 10. Open questions for AC

- Which widget do you own? A Pro MK2 and an ultraDMX Pro both work; a plain Pro, and anything sold as "Pro compatible" without RDM, may not. This decides phase 1 testing.
- Is the RDM page wanted on the engine PC only, or also from a browser on the network (the widget is on the engine machine either way)? The design assumes the browser can drive it because the session lives in the server.
- Setting an address changes a real fixture. Confirm: always ask, with old and new value shown.
