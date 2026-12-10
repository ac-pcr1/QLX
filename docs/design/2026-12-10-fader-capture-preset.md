# Capture mode: live faders → new preset

Status: SPEC. Not built. Design only. Related spirit: control-model “capture” / record from live (`2026-12-05-control-model.md`); look engine already has programmer + `record` preset kinds.

## Idea

A **capture mode** that watches live **sub / manual / programmer fader moves** (and optional channel levels) and, when the operator hits CAPTURE or when levels settle, **records a new preset** (CP / IP / PR as appropriate) automatically from the active selection—without hand-building palette values.

## Sketch

- Arm CAPTURE on EDIT or RUN (policy: off air default; on air only if allowed).
- Scope: selected fixtures/groups, or “everything that moved since arm.”
- On commit: derive param maps → `record` preset (new id/number); optional update-vs-new prompt (same as UPDATE palette questions in CLI plan).
- Ignore transient FX/chase ticks unless “include FX” is on—default record **static** settled levels.
- Feedback: toast with preset number; programmer optionally cleared per existing record behaviour.

## Non-goals

- Capturing full looks/cues (separate; cue stack SPEC).
- Snapshot-from-sACN merge (control-model snapshot)—can share UI later.
- Implementing in this note.
