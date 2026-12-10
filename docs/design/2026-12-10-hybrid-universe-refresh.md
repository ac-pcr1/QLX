# Hybrid universe refresh (sACN / Art-Net / USB)

Status: SPEC. Not built. Complements Art-Net and USB DMX output. Does not change the show page or FX port.

## Problem

Today Look output clocks every **owned** universe at `output.rateHz` (typically 40 Hz). Station senders already skip unchanged universes for up to 1 s, then retransmit as keepalive. Look `SacnOutput` does not: every owned universe is rebuilt and sent every tick, including spaces that own universes with **no patched fixtures** (all-zero frames).

Full 512-slot frames stay fixed-size either way. Cost scales with **universes × destinations × rate**, not with patched slot count. Empty ownership (wizard ranges reserved ahead of patch, spare FlashCam universes, etc.) still burns wire. A static look (e.g. one light held at 80% for thirty minutes) still hammers the wire at 40 Hz on Look output even though no slot moves.

E1.31 receivers commonly mark a source LOST after ~2.5 s without packets (see `/sacn` monitor). Stopping a stream cleanly needs **stream terminated** (three packets), not silence alone.

## Three layers

```
show ownership (spaces.universes)
        ↓
1. enablement gate     on-demand: stream open or not
        ↓
2. change detection    512-byte buffer equal to last sent?
        ↓
3. hybrid refresh      hot @ rateHz while changing; keepalive ~1 Hz when steady
        ↓
transport              sACN / Art-Net / USB
```

Packet **body size unchanged**: start code + 512 (sACN 638 B / Art-Net 530 B). These layers only decide **whether** and **how often** to emit.

---

## Layer 2 — change detection (primary emit trigger)

Each enabled universe keeps `lastSent[u]: [u8; 512]` (and priority / sync tags if those affect the packet).

On every engine tick after `spaceFrames` / station render:

1. Compare the new 512-byte buffer to `lastSent[u]` (byte-wise or a fast digest that still catches any single-slot delta).
2. **If any slot differs** → mark the universe **dirty** and emit on this tick (subject to hot rate cap).
3. **If identical** → do **not** emit at hot rate. Steady-state holds produce **no** traffic from this layer alone (the light at 80% for thirty minutes is silent until a slot moves).
4. After a successful send, copy the buffer into `lastSent[u]`.

### Dirty sources

Anything that changes rendered slots counts: looks, fades, overlays, FX, manual, programmer, GM, safe/panic, trim/curve edits that alter DMX, park, patch footprint changes that clear or paint slots. Compare **after** the full resolve → render path so HTP/LTP and FX are already flattened.

### Rate cap while dirty

While dirty (or within a short post-change burst if several ticks are needed to settle), emit at most once per `1/rateHz` (hot, default 40, cap 44). Continuous motion (chase, fade) keeps the buffer unequal tick-to-tick → continuous hot traffic. When motion stops and two consecutive buffers match → dirty clears.

### What change detection is not

- Not a shorter packet (still 512 slots).
- Not a substitute for keepalive (receivers still need periodic packets — layer 3).
- Not permission to go silent forever on an enabled universe (layer 1 disable + terminated is the only full silence).

Station `SacnSender` / Rust `SacnSender` already implement the core of this (skip if same data + priority, else send; force refresh on a 1 s timer). Look `SacnOutput` should adopt the same compare-before-send. Art-Net and USB should share the helper.

---

## Layer 3 — hybrid refresh classes

On top of change detection, classify each **enabled** universe:

| Class | Condition | Emit rule |
| --- | --- | --- |
| **Hot** | Buffer dirty vs `lastSent` (any slot change), or still inside a short hold after the last change (optional, e.g. 0–250 ms) | Emit at `output.rateHz` (cap 44) |
| **Keepalive** | Enabled, buffer **unchanged** (steady look **or** empty/unpatched all-zeros) | Emit the same full frame at ~**1 Hz** so receivers do not LOST; must stay well under ~2.5 s timeout |

So:

- **Changing** → up to 40 Hz (change detection drives emits; hot is the ceiling).
- **Steady non-empty** (80% hold) → **no hot traffic**; only ~1 Hz keepalive.
- **Empty enabled** (owned, no patch, zeros) → ~1 Hz keepalive (same class as steady).
- Optional: treat “never patched” vs “patched but static” the same for wire rate; only enablement (layer 1) distinguishes “off the wire.”

### Promotion / demotion

- Any slot delta → hot immediately.
- First equal buffer after motion → leave hot; next emits are keepalive-only until dirty again.
- Config: `hotHz` (= `rateHz`), `keepaliveHz` (default 1), optional `forceMs` for the existing station 1 s path.

### Backend notes

- **sACN multicast / unicast:** same buffer; cadence + compare only. Multi-unicast still multiplies by destination count per emit.
- **Art-Net:** same compare + keepalive; one dest.
- **USB DMX:** compare before write; keepalive so the line does not go idle forever if the widget stays open; or close the port when disabled (layer 1).
- **E1.31 sync:** emit sync only when at least one data packet for that sync group was sent this tick (hot or keepalive). Prefer sending all sync-group universes together on keepalive ticks so receivers latch a coherent set.
- **Stream leave:** disable / stop → terminated ×3, clear `lastSent`, then silence.

---

## Layer 1 — on-demand enablement (separate gate)

| State | Wire behaviour |
| --- | --- |
| Not owned | Never framed |
| Owned, **disabled** | No data; on disable terminated ×3; no keepalive; change detection idle |
| Owned, **enabled**, steady (empty or static look) | Keepalive ~1 Hz only |
| Owned, **enabled**, slots changing | Hot up to `rateHz` |

**Suggested policy:**

1. Wizard-allocated but unpatched → owned, **disabled** by default, **or** enabled+keepalive if nodes must see a CID before patch day.
2. First patch → enable; first non-zero / changing levels → hot via change detection.
3. Last fixture removed / all zeros steady → keepalive; optional auto-disable after longer idle.
4. Setup “force live” → enabled + at least keepalive.

Hybrid refresh + change detection do **not** replace enablement: keepalive still costs ~1 full frame/s per enabled universe; disablement is the zero-traffic path.

---

## What not to do

- Do not shorten ArtDmx/sACN slot counts based on patch density.
- Do not omit keepalive on enabled universes (LOST on receivers).
- Do not silently stop a previously enabled universe without terminated.
- Do not couple this to show-wizard UI or the FX/xy Rust port; output-layer only when implemented.
- Do not emit hot-rate duplicates when the 512-byte buffer is unchanged.

## Implementation sketch (later)

1. Shared helper: `should_emit(u, new_buf, last, now) -> Hot | Keepalive | Skip` (Skip only inside the keepalive interval when unchanged).
2. Look `SacnOutput.tick`: always render; emit only per helper; update `lastSent` on send.
3. Align station Node/Rust senders and Art-Net/USB to the same helper (station already close).
4. Tests: static 80% look → ≤ ~1 pkt/s/universe after settle; continuous fade → ≈ `rateHz`; single-slot bump → one hot burst then keepalive; empty enabled → keepalive; disable → terminated then silence; sync group coherence.

## Related current behaviour

- Look: `spaceFrames` zeros every owned universe; `SacnOutput` sends all at `rateHz` (`src/look/output.js`, `rust/src/look/output.rs`) — **no** change skip.
- Station: change + 1 s refresh (`src/sacn.js`, `rust/src/sacn.rs`) — closest existing model.
- No first-class “virtual universe” type — empty owned universes are keepalive candidates once enabled.
