# LABS: talent from an Eos export

Some Eos shows keep one cue list per person on air (KGO: lists 11 to 35, one cue each, a few with two or three). Each cue is a
whole-rig snapshot, and only a few channels differ from person to person. The general importer (SHOW > IMPORT) reads these as
ordinary lists and looks; this LABS import keeps only what TALENT can hold: signed trims per role.

Where: TOOLS > LABS > TALENT FROM EOS. Choose the `.asc` export (File > Export > ASCII). Needs the Setup PIN. Server route:
`POST /api/labs/eos-talent` (read only; `crates/studio-lx/src/look/eos_talent.rs`). APPLY writes with the ordinary `config talent`
command, so it is one UNDO step and a copy of the show is not needed.

- **General importer**: SHOW > IMPORT hides TALENT, NAME ONLY and EMPTY lists behind SHOW n PERSON AND EMPTY LISTS (ticked lists stay visible). Nothing else changed.
- **Lists** are classified TALENT (up to 4 cues, first cue labelled, at least 300 channel levels, label has no look word such as
  BASE, MORNING, NEWS), NAME ONLY (labelled, no levels), PARTIAL (a few dozen channels), LOOK (base looks and playback lists) and
  EMPTY (hidden). Only TALENT lists are ticked; any list can be ticked by hand.
- **Baseline**: the per-channel median of the picked people (trim 0 is the typical person), or one cue picked from the list.
- **Roles**: Eos group numbers for KEY, FILL, BACK, SIDE, guessed from group names (KEY, FILL or BOOST, BACK, SIDE). Edit them.
- **Trim** = mean of (person level - baseline level), in points, over the role's channels, rounded.
- **SHARE** = how much of the cue's total difference from the baseline sits inside the role groups. A low share means the person
  also moves chairs, sets or traffic lights, which TALENT does not keep.
- An existing person with the same id keeps everything but trims, which are replaced for the roles that have groups.
- Not imported: CCT, per-position overrides, the rest of a cue. Only labelled cues count, as in the general importer.
