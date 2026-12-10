# RDM discovery inside the patch & profile wizard

Status: SPEC. Not built. Extends `2026-12-10-patch-profile-wizard.md` and `2026-12-05-local-rdm.md`. Design and spec only — no implementation in this note.

Does not change the show creation wizard, hybrid refresh, or the other parked idea notes (Rust cue stack, soft-patch, fader capture).

**BB&S (Brother, Brother & Sons):** RDM is the **only** addressing path for these fixtures — not an optional assist. See `2026-12-10-bbs-rdm-only-library.md` (historical pain point; turnkey discover → RDM SET → library bind → APPLY).

---

## 1. Goal

Let SETUP → PATCH’s **patch & profile wizard** discover fixtures on a **local DMX segment**, read manufacturer / model / personality / start address (and parameter descriptions when offered), **look up known-good profiles in manufacturer libraries** (local + optional online OFL / RDM databases), and propose look-engine `profiles` + `fixtures` entries—so operators reuse curated channel maps when possible, and only fall back to RDM synthesis or hand entry when libraries miss.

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

For the selected device, resolve in this **priority order** (operator can override any step):

1. **Fingerprint:** `(manufacturer_id, device_model_id, personality_index)` plus `DEVICE_MODEL_DESCRIPTION` / manufacturer name strings.
2. **Show profiles** — `doc.profiles` already carrying that fingerprint (or strong name match).
3. **Manufacturer library lookup** (§4A) — local cache first, then optional online sources (Open Fixture Library, curated RDM/personality databases, vendor packs). Search by manufacturer name + model; refine by RDM manufacturer id / model id / personality when present.
4. **Synthesize from RDM** parameter/slot packets (§4) when library miss but RDM is rich enough.
5. **Manual MODE/MAP** with manufacturer/model prefilled (patch wizard PROFILE / MODE editors).

UI shows stacked candidates: “In this show”, “Library: …”, “From RDM”, “Manual…”, each with footprint and mode label. Default selection = highest-priority **clean** match (§4A.3). Operator can open **SEARCH LIBRARY** even when RDM matched, to force a known-good map.

### Step D — PLACE

- Space derived from the **show universe** chosen in Step A (owner of that universe).
- Display venue/space name; no universe reallocation (show wizard / CONFIG remains ownership).

### Step E — PATCH proposal

- Channel **id** / label (operator); default label from DEVICE_LABEL.
- **Universe** = Step A universe; **address** = reported DMX_START_ADDRESS (or proposed free address).
- Compare line: `RDM says U/A · patch will use …`  
  If soft-patch exists later, clarify **wire** vs **logical**; v1 = wire address into `fixtures.address`.
- Clash / footprint vs 512 — same checks as range patch.
- **RDM SET start address:**
  - **Default (generic fixtures):** optional checkbox — default off; never silently implied by APPLY (`2026-12-05-local-rdm.md`).
  - **`addressing: "rdm-only"` (e.g. BB&S):** SET is **mandatory** in the turnkey path; checkbox locked on; cannot skip. See `2026-12-10-bbs-rdm-only-library.md`.

### Step F — REVIEW → APPLY

- Diff: new/updated `profiles[id]`, new/updated `fixtures[id]`, fingerprint metadata.
- Order for rdm-only manufacturers: **RDM SET (+ verify GET) → then** `config` saves for profiles/fixtures so the show file matches metal.
- Generic fixtures: APPLY show file; RDM SET only if explicitly checked (ordered two-step confirm).
- Toast; return to PATCH grid with fixture selected.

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

Many fixtures report **personality N of M** and footprint but **not** a full slot name list. Prefer **manufacturer library lookup (§4A)** before stub modes. If library miss → MODE/MAP with footprint pre-sized and warning: “Personality reported; slot names unknown—search library or import GDTF.”

### 4.3 Stored fingerprint

On APPLY, store on the profile (prefer a dedicated object preserved by `loadShow`):

```text
rdm: { manufacturerId, modelId, personality, uid? }
library: { source, key, version?, modeKey? }   // when cloned/merged from a library hit
```

- Rematch next session; audit where the channel map came from.
- Optional `rdmUid` on the **fixture** ties channel 101 to that metal for compare/identify.

### 4.4 Not inferred from RDM alone

- Look **presets**, trim curves, map x/y, groups—still operator/import.
- Soft-patch remaps—separate design.
- Colour gamut / wheel files—prefer library profile defaults over sparse RDM.

---

## 4A. Manufacturer profile lookup (local + online)

Goal: **reuse known-good channel maps** (OFL, GDTF packs, vendor JSON, curated RDM personality tables) instead of hand-building or trusting sparse RDM slot names. Works from RDM Step C and as a standalone **SEARCH LIBRARY** action in the patch/profile wizard SOURCE (no RDM required).

### 4A.1 Sources (search order)

| Priority | Source | Notes |
| --- | --- | --- |
| 1 | **This show** | `doc.profiles` (+ stored `rdm` / `library` keys) |
| 2 | **Local library** | On-disk tree under the data/station dir (e.g. `library/fixtures/**`: QLX profile JSON, imported GDTF/OFL extracts, vendor packs). Always available offline. |
| 3 | **Ship curated index** | Small fingerprint → mode map QLX maintains for common broadcast panels (optional submodule). |
| 4 | **Online — Open Fixture Library** | Query by manufacturer + model (and mode name); fetch fixture definition; convert through existing OFL/GDTF-style import path into native `modes`. Requires network egress; cache result into local library on success. |
| 5 | **Online — RDM / personality databases** | Public or licensed tables keyed by E1.20 manufacturer id + model id + personality index (community RDM DBs, manufacturer RDM docs indexes). Use when OFL string match is weak but RDM ids are strong. Cache hits locally. |
| 6 | **Online — manufacturer packs** | Optional URLs or logged-in vendor portals (future); same cache rules. |

**Offline policy:** Steps 1–3 always work. Online sources are opt-in per session (“Include online libraries”) or Setup preference; failures fall back without blocking manual/RDM paths. Never APPLY a half-downloaded definition.

**Trust:** Local and ship-curated > OFL > crowd RDM DB > raw RDM synthesis. UI shows source badge on each candidate.

### 4A.2 Search UI

- Fields: **Manufacturer**, **Model** (typeahead from local index); optional personality / mode name; optional E1.20 manuf/model ids (prefilled from RDM).
- Results list: name, brand, modes (footprint each), source badge, “last fetched” for cached online rows.
- Actions: **Preview mode slots** (read-only slot table), **Use this mode**, **Fetch updates** (online refresh into local cache).
- From RDM: fields prefilled from DEVICE_MODEL_DESCRIPTION + manufacturer name table; results auto-filtered to footprint === reported footprint when known.

Reuse importer converters already used for GDTF/OFL on SETUP → SHOW import so library → `normMode` is one pipeline.

### 4A.3 Matching RDM discovery to library profiles

Score candidates (highest wins; ties → show all for operator pick):

| Signal | Weight |
| --- | --- |
| E1.20 manufacturer id + device model id + personality index exact | Strongest |
| Manufacturer id + model id, personality by footprint + mode name fuzzy | Strong |
| String manuf + model (OFL slug) + mode footprint = RDM footprint | Good |
| String manuf + model only (multiple modes) | Weak — operator must pick mode |
| Footprint-only | Insufficient alone |

**Auto-select** only on Strongest/Strong with a single survivor and `normMode` clean. Otherwise present ranked list.

### 4A.4 Merge rules (RDM ∩ library)

Library profiles are the **channel-map authority** when matched; RDM is the **instance authority** (UID, label, start address, live personality index).

| Field | Winner | Notes |
| --- | --- | --- |
| Slot names, bits, fine, ranges, points, bicolour, gamut | **Library** | Known-good map |
| Footprint | Must **agree**; else mismatch UI (§5.3 / below) | |
| Live personality index | **RDM** | Stored in `rdm.personality`; selects which library **mode** |
| Start address, DEVICE_LABEL | **RDM** → fixture patch defaults | |
| Profile display name | Library name; RDM model string as subtitle | |
| Unknown RDM control channels not in library mode | Do **not** silently append; flag “RDM reports extra slots” → operator edit or ignore | |
| Library mode has slots RDM footprint says are absent | Refuse auto-merge; pick another mode or edit | |

**Merge modes (operator choice on REVIEW):**

1. **Clone library mode into show** (default) — copy slots; attach `rdm` + `library` provenance; patch fixture. Show profile becomes independent (later library updates do not mutate show until “Refresh from library”).
2. **Link reference** (optional later) — show profile points at library key; advanced; v1 can ship clone-only.
3. **RDM-prefer synthesis** — only if operator opts in when library missing or rejected; build from §4.1.
4. **Side-by-side diff** — when library and RDM-synthesized maps both exist: slot table with match/differ/missing; one-click “take library”, “take RDM slot names”, or “manual”.

**Personality drift:** Fixture reports personality B, library match was for A → do not merge slots from A; re-query library for B; if none, keep A only with hard warning (§5.3).

**Cache updates:** “Refresh from OFL” on an existing show profile with `library` provenance offers diff + UPDATE profile (fixtures keep id; footprint change triggers clash check).

### 4A.5 Failure / empty library results

- No local hits, online off → prompt enable online or import GDTF file / manual map.
- Online error / timeout → toast; keep local results; do not clear RDM bind step.
- Ambiguous OFL manufacturers (same brand string) → disambiguate with RDM manufacturer id when available.
- Converted library mode fails `normMode` → show converter errors; cannot NEXT until fixed or another candidate chosen.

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
| Local fixture library + OFL/RDM online lookup (§4A) | Known-good modes; match/merge with RDM fingerprints |
| Existing GDTF/OFL importers | Convert library hits → native profiles |
| Optional ship-curated fingerprint table | Offline personality → mode for common panels |

---

## 7. Non-goals (restate)

- RDM discovery encapsulated in sACN or ArtDmx packets to QLX.
- Using Open DMX break mode for RDM.
- Auto-patch without APPLY.
- Auto SET start address without a dedicated confirm.
- iPad / Companion / Run-mode RDM.
- Sidus Bluetooth.
- Mutating vendor online databases from QLX (read/cache only).
- Implementing this SPEC now (design only).

---

## 8. Implementation sketch (later)

1. Pro RDM session module beside USB DMX output (exclusive lock with show USB sender).
2. Wizard SOURCE branch + steps A–F in PATCH UI only.
3. Library index service: local scan + optional OFL/RDM HTTP clients + cache; search API for wizard.
4. Match/score + merge REVIEW (§4A.3–4); proposal builder → `normMode` gate.
5. Tests: mock Pro RDM fixtures; refuse Open DMX; clash/personality mismatch; library hit clones slots while RDM wins address; offline vs online fallback; show file round-trip with `rdm` + `library` metadata.

## 9. Success

An operator mutes one node segment, plugs a Pro adaptor, runs the patch wizard RDM source, identifies a panel, and APPLYs a look-engine profile/mode plus fixture row whose footprint and address match what the fixture reported—without hand-entering the channel map when RDM or library data is sufficient—and without touching sACN/Art-Net as discovery transports.
