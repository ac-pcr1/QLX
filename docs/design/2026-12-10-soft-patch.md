# Soft-patch layer (logical vs wire addresses)

Status: SPEC. Not built. Design only. Useful for touring rigs where the **show patch** stays stable but the **DMX layout** on the plant changes.

## Idea

Insert a **soft-patch** map between look-engine fixtures (channel id, profile, mode, **logical** universe/address) and the **wire** slots that sACN / Art-Net / USB actually emit—so remapping for a venue does not rewrite every look, group, and preset.

## Sketch

```
looks / presets / FX  →  fixtures (logical U/A)
                              ↓ soft-patch table
                         wire U/A → spaceFrames / senders
```

- Default: identity (logical = wire), today’s behaviour.
- Soft-patch entries: `logicalUni/Addr → wireUni/Addr` (footprint-aware), optional per-touring profile.
- SETUP editor: table + clash checks on the **wire** side; RDM compare uses **wire** address (`2026-12-10-rdm-in-patch-wizard.md`).
- Export/import soft-patch alone for tour files without touching artistic data.

## Non-goals

- Changing show creation wizard universe ownership semantics (ownership stays logical spaces).
- Implementing in this note.
