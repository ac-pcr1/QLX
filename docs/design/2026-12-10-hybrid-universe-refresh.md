# Hybrid universe refresh (sACN / Art-Net / USB)

Status: SPEC. Not built. Complements Art-Net and USB DMX output. Does not change the show page or FX port.

## Problem

Today Look output clocks every **owned** universe at `output.rateHz` (typically 40 Hz). Station senders already skip unchanged universes for up to 1 s, then retransmit as keepalive. Look `SacnOutput` does not: every owned universe is rebuilt and sent every tick, including spaces that own universes with **no patched fixtures** (all-zero frames).

Full 512-slot frames stay fixed-size either way. Cost scales with **universes × destinations × rate**, not with patched slot count. Empty ownership (wizard ranges reserved ahead of patch, spare FlashCam universes, etc.) still burns wire.

E1.31 receivers commonly mark a source LOST after ~2.5 s without packets (see `/sacn` monitor). Stopping a stream cleanly needs **stream terminated** (three packets), not silence alone.

## Proposal: two refresh classes

Classify each **enabled** universe each tick (or once per engine frame):

| Class | Condition | Rate |
| --- | --- | --- |
| **Hot** | Any fixture patched into the universe, **or** levels changed since last send, **or** a fade / FX / manual / programmer / GM / safe path is still moving that universe’s slots, **or** within a short hold after the last change (e.g. 250–500 ms) | `output.rateHz` (cap 44) |
| **Keepalive** | Owned and enabled, but cold: no patch activity and buffer identical to last send | Slow steady refresh, default **1 Hz** (same idea as station `SacnSender`’s 1 s unchanged retransmit). Must stay **well under** receiver loss timeout (~2.5 s) |

Packet **body size unchanged**: still start code + 512 (sACN 638 B / Art-Net 530 B). Hybrid refresh only changes **how often** a universe is emitted.

### Promotion / demotion

- Patch add/remove, any non-zero slot change, or start of a fade → **hot**.
- After hold with stable all-zero or stable static look → **keepalive**.
- Config knobs (show `output` or server flags): `hotHz`, `keepaliveHz`, optional `keepaliveHoldMs`. Defaults: hot = `rateHz`, keepalive = 1.

### Backend notes

- **sACN multicast / unicast:** same buffer; only `send` cadence changes. Multi-unicast still multiplies by destination count.
- **Art-Net:** same; one dest. Prefer matching keepalive so mixed plants behave alike.
- **USB DMX (Enttec / Open):** single universe hardware — usually always hot while open; optional keepalive if the widget is held open on an empty universe.
- **E1.31 sync:** if a space uses sync, either keep all of that space’s universes in the **same** class for that frame, or only emit sync when any hot member of the sync group was sent. Do not send sync alone for a cold group at keepalive rate without the data packets.
- **Stream leave:** disable / stop still sends terminated ×3, then silence.

## Interaction with on-demand universe enablement

Treat **refresh class** and **enablement** as two layers:

```
show ownership (spaces.universes)
        ↓
enablement gate  (on-demand: join multicast / open stream or not)
        ↓
refresh class    (hot @ rateHz vs keepalive @ ~1 Hz)
        ↓
transport        (sACN / Art-Net / USB)
```

| State | Wire behaviour |
| --- | --- |
| Not owned | Never framed (fixture load already rejects unowned U/A) |
| Owned, **disabled** (on-demand off) | No data packets; on disable emit terminated ×3. No keepalive. |
| Owned, **enabled**, no patch / static zeros | Keepalive only |
| Owned, **enabled**, patched or changing | Hot |

**On-demand enablement** (design only here): start disabled for universes with no receivers / no patch, or enable when first fixture is patched, when Setup WATCH/monitors join, or when an operator marks the universe live. Hybrid refresh does **not** replace enablement: keepalive still costs ~1 full frame/s per enabled empty universe; disablement costs **zero** until needed.

**Suggested policy when both exist:**

1. Wizard-allocated but unpatched → owned, **disabled** by default (no wire), or owned+enabled+keepalive if nodes must see a CID before patch day.
2. First patch in that universe → enable + hot.
3. Last fixture removed → after hold, drop to keepalive; optional auto-disable after longer idle (e.g. 30–60 s) if policy prefers silence over keepalive.
4. Manual “force live” in Setup → enabled + at least keepalive even with empty patch (nodes, merge testers).

Station path already approximates hot-vs-1 Hz for **unchanged** data; Look path should align. On-demand is the extra gate Look/station do not have yet.

## What not to do

- Do not shorten ArtDmx/sACN slot counts based on patch density (separate decision; breaks naive receivers).
- Do not silently stop empty universes without terminated if they were previously enabled.
- Do not couple this to show-wizard UI work or the FX/xy Rust port; output-layer only when implemented.

## Implementation sketch (later)

1. In frame assembly (or sender): tag each universe `hot | keepalive | off`.
2. Look `SacnOutput.tick`: send hot every tick; send keepalive when `now - sentAt[u] >= 1000/keepaliveHz`.
3. Mirror in Rust `SacnSender` / `ArtNetSender` / USB; share classification helper from patch + last buffer hash.
4. Tests: empty owned universe ≤ ~1 pkt/s; patched moving universe ≈ `rateHz`; disable emits terminated; sync group coherence.

## Related current behaviour

- Look: `spaceFrames` zeros every owned universe; `SacnOutput` sends all at `rateHz` (`src/look/output.js`, `rust/src/look/output.rs`).
- Station: change + 1 s refresh (`src/sacn.js`, `rust/src/sacn.rs`).
- No first-class “virtual universe” type — empty owned universes are the practical case for keepalive (see research note: ownership ≠ patch).
