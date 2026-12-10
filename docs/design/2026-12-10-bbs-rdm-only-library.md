# BB&S (Brother, Brother & Sons) — RDM-only addressing & library notes

Status: SPEC / product constraint. Design only. Complements `2026-12-10-rdm-in-patch-wizard.md` and the forthcoming `config/fixtures` BB&S pack. Does not change the show creation wizard or Rust port jobs.

## Constraint (operator-reported)

**BB&S fixtures have no usable manual DMX addressing path.** Start address (and related addressing) is set **only through RDM**. There is no reliable “type the address on the fixture menu / DIP / encoder” workflow for the turnkey studio setup the user wants.

Therefore, for BB&S:

| Action | Path |
| --- | --- |
| Discover what is on the wire | **RDM** (Enttec Pro USB segment) — required |
| Set / change DMX start address | **RDM SET** `DMX_START_ADDRESS` — required |
| Choose personality / mode where exposed | **RDM** (+ library bind) |
| Put levels on the wire after addressing | Normal sACN / Art-Net / USB DMX show output |

Patching a BB&S row into the show file **without** an RDM session that confirms (and usually writes) the address is **not** a supported turnkey path. Typing an address only in QLX while the metal stays at factory/default creates silent mismatch.

### Historical note

Some BB&S clients may **today** handle RDM addressing through their own tools or house workflows (vendor utilities, third-party RDM controllers, integrator scripts). That does not remove the constraint: **historically, the inability to address these fixtures except through RDM has been a known pain point** for users who expected a menu, DIP, or encoder like conventional DMX gear. QLX’s answer stays the **turnkey RDM-first patch wizard** (discover on Enttec Pro → SET address → bind library → APPLY show), so operators are not left hunting an external RDM tool just to hang a Compact Fresnel or Pipeline on a universe.

## Product families (library scope)

Danish manufacturer **Brother, Brother & Sons (BB&S)** — not Kelvin (Norway). Include in the local manufacturer library when implemented:

- **Compact Fresnel (CFL)** — bi-color; remote PSU / Bi-Color controller; DMX/RDM via controller
- **Compact Beamlight (CBL)** — bi-color; same controller family
- **Pipeline** — Raw / Reflect / 4-Bank; **4-Way / Single / Bi-Color controllers** (DMX512 + RDM)
- **Area 48 Soft / Studio** — remote-phosphor soft washes; onboard DMX/RDM (8/16-bit ± strobe)

Kelvin **Epos / Versa / Play** are a separate brand — **out of scope** for this note and for any BB&S library file.

## Turnkey wizard flow (BB&S-shaped)

The patch wizard’s happy path for these fixtures is not “optional RDM assist.” It is:

```
1. Segment safety (mute node; Enttec Pro on the copper)
2. RDM DISCOVER → IDENTIFY (UID ↔ metal)
3. Library bind (BB&S pack / fingerprint → look-engine mode)
4. Propose free start address(es) in the space’s universe
5. RDM SET address (+ personality if needed)  ← mandatory for BB&S
6. Verify GET address matches SET
7. APPLY show profiles + fixtures (wire address = verified RDM address)
8. End RDM session; restore show DMX on that universe if used
```

UI copy when manufacturer resolves to BB&S (or library tag `addressing: "rdm-only"`):

- Banner: **“These fixtures are addressed by RDM only. Discover and SET address before APPLY.”**
- Disable “patch address in software only” / hide “skip RDM SET.”
- If Enttec Pro is missing: hard stop — “Cannot finish BB&S setup without a Pro-class RDM adaptor.” Do not offer Open DMX or sACN as substitutes.

Multi-head Bi-Color / 4-Way controllers: discover/SET at the **controller** (and document which DMX footprint the controller personality exposes); lamp heads follow the controller’s channel map from the BB&S library modes.

## Library metadata (when `config/fixtures/bbs.json` / `library/fixtures` lands)

Each BB&S type / model entry should carry:

```text
manufacturer: "BB&S" | "Brother, Brother & Sons"
addressing: "rdm-only"
rdm: { required: true, setStartAddress: true, identify: true }
controller?: "area48-onboard" | "pipeline-4way" | "bi-color-controller" | …
```

Manufacturer lookup (§4A in the RDM wizard SPEC) must surface `addressing: "rdm-only"` so Step C/E promote the turnkey path above instead of generic “optional write address.”

## Relation to local RDM SPEC

`2026-12-05-local-rdm.md` still says writing an address does not by itself rewrite the station patch — that remains true: **RDM SET and show APPLY are ordered but distinct.** For BB&S, SET is **required before** a trustworthy APPLY; APPLY still writes the show file explicitly.

## Non-goals

- Implementing fixtures or RDM code in this note.
- Claiming Kelvin products as BB&S.
- Manual-address workarounds in the turnkey UI.
