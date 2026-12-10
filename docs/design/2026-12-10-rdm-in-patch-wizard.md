# RDM discovery inside the patch & profile wizard

Status: SPEC. Not built. Extends `2026-12-10-patch-profile-wizard.md` and `2026-12-05-local-rdm.md`. Design and spec only — no implementation in this note.

Does not change the show creation wizard, hybrid refresh, or the other parked idea notes (Rust cue stack, soft-patch, fader capture).

---

## 1. Goal

Let SETUP → PATCH’s **patch & profile wizard** discover fixtures on a **local DMX segment**, read manufacturer / model / personality / start address (and parameter descriptions when offered), and propose look-engine `profiles` + `fixtures` entries—so operators are not typing channel maps from a PDF when the fixture can speak for itself.

---

## 2. Transport reality: sACN, Art-Net, USB

RDM (ANSI E1.20) is a **half-duplex, in-band** conversation on the same RS-485 pair as DMX. Discovery and GET/SET need a controller that can **stop continuous DMX**, interleave RDM packets, and hear replies. That maps unevenly onto QLX’s three output backends.

### 2.1 sACN (E1.31) — not a discovery path

- sACN carries **DMX data only** (and sync/discovery *universe announcement*, which is not E1.20 RDM).
- There is **no standardized RDM reply** back through an E1.31 multicast/unicast stream to QLX.
- Nodes that terminate sACN and speak RDM on their DMX ports do that **on the node**, not by tunneling RDM to the console over sACN.
- **Spec rule:** the patch wizard must **not** claim “RDM over sACN.” While discovery runs on a USB segment, show levels for **other** universes may continue on sACN; the **universe/segment under test** must not be driven by a node on the same copper (mute node output or unplug — same as `2026-12-05-local-rdm.md`).

### 2.2 Art-Net — optional later network RDM; not v1 of this wizard

- Art-Net defines RDM-related opcodes (e.g. ArtTodRequest / ArtTodData, ArtRdm). Some nodes expose TOD (table of devices) and proxy RDM.
- QLX’s Art-Net path today is **ArtDmx output only** (design target for show levels). It is not an RDM controller.
- Network RDM depends on node quality, bind index, and often still needs the node’s DMX port exclusive for replies—similar operational care.
- **Spec rule (v1):** patch-wizard RDM is **local USB Enttec Pro protocol only**. Art-Net RDM may appear later as SOURCE → “RDM via Art-Net node…” with its own doctor checks; it is **out of scope for v1** and must not be implied by enabling ArtDmx show output.

### 2.3 USB DMX — Enttec Pro yes; Open DMX no

| Path | Show DMX | RDM discovery |
| --- | --- | --- |
| **Enttec Pro protocol** (Pro, Pro MK2, many DMXKing ultraDMX, etc.) | Labelled “send DMX” frames (already in `rust/src/usb_dmx.rs`) | **Supported target:** Pro labels for RDM (request/response through the widget). Widget owns break + direction. |
| **Open DMX** (break + 250 kbaud on a raw serial UART) | Output only | **Not used for RDM.** No reliable RDM transceiver API; OS timing; excluded in local-RDM SPEC. |

**Spec rule:** wizard RDM SOURCE is enabled only when a configured adaptor speaks **Enttec Pro** (or a documented Pro-compatible RDM widget). If the operator’s only stick is Open DMX, show: “This adaptor can send DMX but cannot discover. Use an Enttec Pro–class widget, or build the profile manually / import GDTF.”

### 2.4 Coexistence with live show output

During an RDM session on a segment:

1. Operator confirms **this copper is ours** (node muted / unplugged).
2. Engine **pauses USB show DMX** on that Pro port (if it was the show’s USB universe) and switches the port into **RDM session mode** (discovery / GET / optional SET address / IDENTIFY).
3. sACN/Art-Net for **other** universes keep their hybrid-refresh behaviour; they do not carry this discovery.
4. On session end: leave RDM, optional restore USB DMX output if that universe was enabled for show.

Discovery **pauses the line**; it is Setup-only, off air, behind the programmer PIN—same policy as local RDM.

```
Show plant (unchanged during local RDM)
  sACN ──► nodes ──► other segments
  Art-Net ──► nodes ──► other segments

Segment under test
  [node MUTED]     Enttec Pro (USB) ◄──► QLX patch wizard RDM
                   fixtures on RS-485
```

---

## 3. Wizard UI — step-by-step flow

Entry: SETUP → PATCH → **PATCH WIZARD…** → SOURCE → **RDM on segment**.  
Chrome matches the patch/profile wizard (pills, BACK/NEXT, CLOSE). Setup PIN required.

### Step A — Segment & safety

- Pick **adaptor** (COM/tty from configured Pro devices) and **Pro port** (A/B on MK2).
- Pick **show universe** this segment stands in for (must be owned by some space)—used only to default PLACE/PATCH and compare, not to send sACN RDM.
- Checklist (all required before Discover):
  - [ ] Node/sACN/Art-Net driver for this segment is muted or unplugged  
  - [ ] Adaptor plugged at segment start (not behind an output-only splitter)  
  - [ ] Off air / Setup  
- Copy states clearly: **sACN and Art-Net cannot discover on this wire**; only this USB Pro session can.

### Step B — Discover

- Button **DISCOVER** runs E1.20 discovery (mute all / unmute branch as implemented by the Pro stack).
- Progress: “Listening… N devices.”
- Results table (one row per responder):

  | Column | Source |
  | --- | --- |
  | UID | RDM unique id |
  | Manufacturer | E120 manufacturer id → name table when known |
  | Model | DEVICE_MODEL_DESCRIPTION |
  | Label | DEVICE_LABEL |
  | Personality | DMX_PERSONALITY (+ description if available) |
  | Address | DMX_START_ADDRESS |
  | Footprint | SLOT / personality footprint when known |
  | Status | OK / partial / stale |

- Empty result: see §5.
- **IDENTIFY** on selection (fixture flashes); clears when another row is identified or on leave.

### Step C — Bind to profile (personality → look mode)

For the selected device:

1. **Fingerprint:** `(manufacturer_id, device_model_id, personality_index)` plus optional model string.
2. **Match existing** `doc.profiles` entry that already stores that fingerprint (or name heuristic).
3. Else **build proposal** from RDM parameter packets (§4).
4. Else **manual MODE/MAP** with manufacturer/model prefilled (same editors as patch wizard steps PROFILE / MODE).

UI: show “Matched profile X / mode Y”, or “Proposed new profile…”, or “Insufficient slot data — continue to manual map.” Operator can override match.

### Step D — PLACE

- Space derived from the **show universe** chosen in Step A (owner of that universe).
- Display venue/space name; no universe reallocation (show wizard / CONFIG remains ownership).

### Step E — PATCH proposal

- Channel **id** / label (operator); default label from DEVICE_LABEL.
- **Universe** = Step A universe; **address** = reported DMX_START_ADDRESS.
- Compare line: `RDM says U/A · patch will use …`  
  If soft-patch exists later, clarify **wire** vs **logical**; v1 = wire address into `fixtures.address`.
- Clash / footprint vs 512 — same checks as range patch.
- Optional: **Write address on fixture** (RDM SET) as a **separate** checkbox—default off; never implied by APPLY to show file (`2026-12-05-local-rdm.md`).

### Step F — REVIEW → APPLY

- Diff: new/updated `profiles[id]`, new/updated `fixtures[id]`, fingerprint metadata.
- APPLY → existing `config` saves for profiles then fixtures; toast; return to PATCH grid with fixture selected.
- RDM SET address only if explicitly checked and confirmed after show APPLY (or as a clearly ordered two-step confirm).

Multi-select discover → queue “next device” after APPLY without redoing safety checklist in the same session.

---

## 4. Mapping RDM channel maps → look engine slots

Look engine mode shape (Node `normMode` / Rust `norm_mode`):

```text
modes.<modeId> = {
  footprint: N,
  slots: [ { param, ch, bits?, fine?, min?, max?, home?, fixed?, points?, invert? }, … ],
  bicolour?: { warm, cool }   // when warm+cool emitters
}
```

Eos-style `params` arrays are accepted on load and normalized to the same slots.

### 4.1 Preferred mapping path

When the fixture exposes useful RDM status/parameter description (manufacturer-specific or standard PID sets):

| RDM / personality info | Look slot field |
| --- | --- |
| Slot ordinal in personality | `ch` (1-based) |
| Footprint of personality | `footprint` |
| Coarse/fine pair | `bits: 16`, `fine` = fine slot |
| Intensity-like | `param: "intensity"` |
| RGB / W / A / L emitters | `red`/`green`/`blue`/`white`/`amber`/`lime` |
| CCT | `cct` + `min`/`max` from sensor or description ranges |
| Magenta/green | `tint` |
| Unknown / manufacturer control | slug param (`fan`, `strobe`, …) or `fixed` if constant |

Virtual intensity: if no intensity slot but emitters exist, omit intensity—engine scales emitters (already supported).

Bicolour: if warm+cool emitters and CCT control is logical-only, set `bicolour: { warm, cool }` Kelvin ends when known; else manual confirm.

### 4.2 When RDM only gives personality index + footprint

Many fixtures report **personality N of M** and footprint but **not** a full slot name list.

Then:

1. Look up an internal/library fingerprint table (ship curated maps, or OFL/GDTF match by manuf/model/personality).
2. If library hit → clone that mode into `profiles` (same as import).
3. If miss → wizard opens **MODE/MAP** with footprint pre-sized empty/generic dimmer slots and a warning: “Personality reported; slot names unknown—edit or import GDTF.”

### 4.3 Stored fingerprint

On APPLY, store on the profile (ignored by render if unknown keys are stripped—prefer a dedicated `rdm: { manufacturerId, modelId, personality, uid? }` object agreed at implement time so `loadShow` preserves it):

- Enables Step C rematch next time.
- UID on the **fixture** record (optional `rdmUid`) ties channel 101 to that metal for compare/identify later.

### 4.4 Not inferred from RDM alone

- Look **presets**, trim curves, map x/y, groups—still operator/import.
- Soft-patch remaps—separate design.
- Colour gamut triangles—keep profile/library defaults.

---

## 5. Failure and mismatch behaviour

### 5.1 No responders / discover timeout

- Table empty + reason hints: adaptor busy, Open DMX selected, node still driving line, splitter direction, wrong port A/B, empty segment.
- Actions: **Retry**, **Open manual profile**, **Close**.
- Do not invent fixtures.

### 5.2 Device listed then stops responding (GET timeout)

- Row status **stale**; IDENTIFY/GET address disabled with “No reply.”
- Keep last successful fields as **unverified**.
- APPLY allowed only after operator confirms “Use unverified data” or they switch to manual map; default is block APPLY for that row.

### 5.3 Personality / mode differs from expectation

Cases:

| Situation | UI |
| --- | --- |
| Fingerprint matches profile but **reported footprint ≠ mode.footprint** | Hard warning; offer switch mode, edit mode, or “patch anyway with reported footprint” (creates risk of overlap)—default refuse until mode chosen with matching footprint. |
| Fixture personality index ≠ last session’s stored personality | “Fixture reports personality B; show profile has A.” Actions: **Update profile from RDM/library**, **Keep A and patch**, **Identify + check menu on fixture**. |
| Two UIDs claim same start address | Clash list; refuse double patch; suggest SET address on one device (explicit). |
| Reported address clashes with existing fixture footprint | Same as PATCH clash toast; offer next free address + optional RDM SET. |

### 5.4 Partial parameter maps

- Proposal marked **partial**; REVIEW lists unknown slots as `param: "ch_N"` or empty requiring edit.
- NEXT from bind step allowed only if every slot has a param slug **or** operator accepts “dimmer-only stub” for unmapped channels (fixed 0)—explicit checkbox so we do not silently drop channels.

### 5.5 Session / line errors

- Pro disconnect mid-discover: abort session, restore prior USB DMX policy, toast.
- Operator leaves wizard: stop IDENTIFY, end RDM session, release port.

---

## 6. Dependencies summary

| Dependency | Role |
| --- | --- |
| **Enttec Pro–protocol USB widget with RDM** | **Required for v1 discovery** |
| Open DMX USB | Show output only; **no** RDM in wizard |
| sACN sender | Continues other universes; **mute** on segment under test; **no** RDM |
| Art-Net ArtDmx | Same as sACN for v1; network RDM **not** in v1 |
| Local RDM safety UX | Checklist, Setup PIN, off air (`2026-12-05-local-rdm.md`) |
| Patch/profile wizard | SOURCE/PLACE/PATCH/APPLY shell (`2026-12-10-patch-profile-wizard.md`) |
| `normMode` / Rust `norm_mode` | Validation of proposed modes before APPLY |
| Optional GDTF/OFL/library fingerprint table | Fills slot names when RDM personality is index-only |

---

## 7. Non-goals (restate)

- RDM discovery encapsulated in sACN or ArtDmx packets to QLX.
- Using Open DMX break mode for RDM.
- Auto-patch without APPLY.
- Auto SET start address without a dedicated confirm.
- iPad / Companion / Run-mode RDM.
- Sidus Bluetooth.
- Implementing this SPEC now (design only).

---

## 8. Implementation sketch (later)

1. Pro RDM session module beside USB DMX output (exclusive lock with show USB sender).
2. Wizard SOURCE branch + steps A–F in PATCH UI only.
3. Fingerprint table + proposal builder → `normMode` gate.
4. Tests: mock Pro RDM fixtures; refuse Open DMX; clash/personality mismatch matrix; show file round-trip with `rdm` metadata.

## 9. Success

An operator mutes one node segment, plugs a Pro adaptor, runs the patch wizard RDM source, identifies a panel, and APPLYs a look-engine profile/mode plus fixture row whose footprint and address match what the fixture reported—without hand-entering the channel map when RDM or library data is sufficient—and without touching sACN/Art-Net as discovery transports.
