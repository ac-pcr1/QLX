# Cue lists and tracking: spec

> **2026-12-06:** the look engine (QLX as a non-tracking look server) supersedes cue lists and tracking as an automation layer; cue lists come back later as a programmer tool. See `2026-12-06-dev-alignment.md`.

Status: draft for AC's review, 2026-12-05. Phase 2 work. Nothing here is built yet.
Goes with `2026-12-05-control-model.md` (priority stack, look timing, cue lists board `Cues.dc.html`).

## 1. Terms

- **Look.** A named, partial state: it writes only the addresses it names. Today's looks, unchanged.
- **Cue list (list).** An ordered list of cues with one playback. Each list is one layer in the LOOKS level of the
  priority stack (level 2), merged with the look stack by priority and then latest-taken.
- **Cue.** A number (`1`, `2.5`; up to 3 decimal places), a label, contents, timing, and flow flags.
- **Contents of a cue.** Any of:
  - a **look reference** (`look: "ELECTION DESK"`) — every address that look names, at the look's *current*
    values (a live link: fix the look, every cue using it changes);
  - a **part** of a look (`look: "RESULTS", only: ["group:RESULTS WASH"]`);
  - **own moves** (`moves: { "2/41": 85, ... }`), which override the look reference on the same addresses.
- **Move.** In a cue, a value that is stored in that cue for an address.
- **Tracked value.** In a TRACK list, a value at cue N that is not stored in N but carried from the latest earlier
  cue that moved that address. Shown magenta with a `T`.
- **Mode.** Per list: `cue-only` (default) or `track`. The rundown list is `clock` (a cue-only list fired by time).

## 2. What each mode means at playback

The list's **state at cue N** is the set of addresses it asserts and their values once cue N has completed.

**CUE ONLY:** state at N = contents of N, and nothing else. Addresses the list asserted in N−1 but not in N are
**released** by the list: they fade (on N's DOWN time) to whatever the layers below give them.
Jumping to any cue always gives the same result. This is the safe default for automation.

**TRACK:** state at N = for every address moved anywhere in cues 1…N, the value from the latest cue ≤ N that moved
it, unless a **BLOCK** or **ALLFADE** cue in between says otherwise (§5). Jumping to N (GOTO) computes this state
directly; it does not replay the cues in order.

In both modes the list asserts values only for the addresses in its state. Everything else falls through to lower
layers, exactly as a partial look does today (`_mergeLooks`).

## 3. Where a list sits in the stack

- A list has a **priority** (1–10, default 5, same scale as looks) and a role like a look: **Layer** (default) or
  **Hold** (priority 8+).
- Merge order inside level 2: by priority, then by the time the list or look last took (GO, GOTO, TAKE). This is the
  rule `_mergeLooks` uses today; a list is merged as one more partial def whose contents are its current state.
- A **base look** TAKE clears the look stack only. Lists keep running unless the list is set
  `release on base: yes` (setting per list, default **no**). Decided, see §12.
- PARK, MANUAL, SUBS, FX and the work light behave over a list exactly as over a look.
- On air: automation GO never asks. A manual GO on a list that is outputting while ON AIR follows the
  "manual GO on air" setting (user profile, then show): ask (default) / allow / block.

## 4. Playback commands

| Command | Effect |
|---|---|
| `GO` (list selected) or `GO LIST 2` | Go to the next cue (by number) or the cue a LINK names. |
| `BACK` | Go to the previous cue, on BACK time (configurable, default 1 s), not the cue's time. |
| `GOTO CUE 2/14 [TIME t]` | Jump to cue 14 in list 2. Target state per §2. Default time: the cue's own times. |
| `HOLD LIST 2` | Freeze every running fade of the list at its current values. FOLLOW/HANG timers pause. |
| `GO` while held | Resume from where it froze. |
| `GO` during a delay | Starts the delayed part now. `GO` again during the fade: cut to the end. |
| `RELEASE LIST 2 [TIME t]` | The list stops asserting anything; all its addresses fade to lower layers. Current cue reset. |
| `CUE 202/` | Puts the command line *in* list 202 (Eos). From then on `CUE 4.5` means 202/4.5 until another `CUE n/`. The list you are in shows next to COMMAND. |
| `CUE 201/4.5 143` | Selects cue 201/4.5, then CH 143 (the rest of the line runs after the cue part). Shorthand `Q201/4.5 143` reads the same. |
| RossTalk / Companion | `GO LIST 2`, `GOTO 2/14`, `HOLD LIST 2`, `RELEASE LIST 2`. |

## 5. Flow and tracking flags on a cue

- **FOLLOW t** — when this cue completes (§6), wait t s, then GO. `FOLLOW 0` = straight on.
- **HANG t** — t s after this cue *starts*, GO. (Eos "follow" vs "hang" distinction kept.)
- **LINK q** — the next GO goes to cue q instead of the next number.
- **LOOP n** — with LINK: take the link n times, then continue to the next number. `∞` = until something else.
- **BLOCK** (TRACK lists only) — every address the list is asserting is treated as moved in this cue at its
  current tracked value. Edits to earlier cues stop tracking through a block.
- **ALLFADE** (TRACK lists only) — at this cue, addresses not moved in this cue are released (like CUE ONLY for this
  one cue).

## 6. Timing (from the look timing decision)

- Per cue: `UP / DOWN`, `DELAY UP / DOWN`, optional `COLOUR / BEAM / FOCUS` times; discrete times per channel,
  group or attribute.
- Direction is decided per address when the cue starts: target > current → UP, target < current → DOWN, using the
  value the address has *at that moment* (mid-fade values count).
- A cue **completes** when its longest fade (including discrete times and delays) ends. FOLLOW counts from there.
- When cue N+1 starts while N is still fading: addresses N+1 moves (or releases) are taken over from their current
  values; addresses N+1 does not touch finish N's fade. (Same overlap rule as looks.)
- Tracked values do not fade at a GO, because they do not change.

## 7. Recording and updating

- `RECORD CUE q` (list selected) stores the **changed addresses since the current cue's state** as moves
  (Eos-style). In a cue-only list RECORD stores the full current state of the list's addresses plus the changes.
- `UPDATE` writes the current values of changed addresses into the cue that owns them (the cue showing the value).
- Mode of the record/update: the list's mode, unless overridden for one command: `RECORD … CUE ONLY`,
  `UPDATE … TRACK`. The command bar chip (`L2 · TRACK`) shows the mode that will be used, and flips while an
  override is typed.
- **TRACK update of cue N, address A**: the new value replaces N's move on A (or adds one). It then shows in every
  later cue up to the next cue that moves A (or the next BLOCK).
- **CUE ONLY update of cue N in a TRACK list**: as above, plus cue N+1 gets a move restoring A's *old* tracked
  value, so later cues do not change. (If N+1 already moves A, nothing is added.)
- **Insert a point cue (14.5)**: in TRACK, it starts with no moves, so it shows cue 14's state. Recording into it
  stores moves; in TRACK those values track into 15 and on, unless 15 moves the same address.
- **Delete a cue** (TRACK): asks *DELETE CUE ONLY* (its moves are pushed into the next cue where that cue doesn't
  move the address, so later cues keep their look) or *DELETE TRACK* (its moves vanish; later cues change).
  Default: cue only. In a cue-only list deleting never changes another cue.
- **Look edited**: every cue that references the look changes. In TRACK the change tracks like any move.
  SOURCE on an address shows the chain: `Ch 41 = 85 · T from LIST 2 cue 3 (look ELECTION DESK)`.

## 8. Worked examples

Addresses: K (key), F (fill), W (wall, colour), H (house). Lower layer under the list: base look NIGHT with
K 60, F 50, H 70, W white.

**Example A — TRACK list, plain tracking.**

| Cue | Moves | State (K, F, W, H) |
|---|---|---|
| 1 | H 40 | –, –, –, 40 (K F W from NIGHT: 60, 50, white) |
| 2 | W red | –, –, red, 40T |
| 3 | K 85, F 70 | 85, 70, redT, 40T |
| 4 | W blue | 85T, 70T, blue, 40T |

GOTO 4 from cue 1 lands on K 85, F 70, W blue, H 40 without passing through 2 or 3.

**Example B — the same moves in a CUE ONLY list.**

| Cue | Contents | Output (K, F, W, H) |
|---|---|---|
| 1 | H 40 | 60, 50, white, 40 |
| 2 | W red | 60, 50, red, **70** (H released back to NIGHT) |
| 3 | K 85, F 70 | 85, 70, **white**, 70 |

To keep H at 40 through cue 2 the cue must store H 40. This is why cue-only is safest for automation (no
surprises from earlier cues) and why TRACK is better for long theatrical sequences.

**Example C — TRACK update vs CUE ONLY update.** List from A. At cue 3, operator sets F to 60 and updates.
- `UPDATE` (TRACK): cue 3 F 60. Cue 4 shows F 60T.
- `UPDATE CUE ONLY`: cue 3 F 60, cue 4 gets F 70 (the old tracked value). Cue 4 looks as it did.

**Example D — GO mid-fade.** Cue 3 (K 60 → 85, UP 5) is 2 s in, K at 70. GO to cue 4, which moves only W.
K keeps fading to 85 on cue 3's time; W fades on cue 4's time. If cue 4 had moved K to 40, K would go 70 → 40 on
cue 4's DOWN time.

**Example E — list over a look, then a base TAKE.** List 2 (priority 5, Layer) at cue 3 asserts K 85. Automation
takes base look MORNING (K 50). With `release on base: no`, K stays 85 (list is latest, same priority). With
`release on base: yes`, list 2 releases on MORNING's time and K goes to 50.

**Example F — BLOCK.** TRACK list, cue 5 is BLOCK. Operator later changes cue 2's W to green with TRACK.
Cues 3 and 4 show W green T; cue 5 still shows W red (blocked), and so does everything after.

## 9. Data shape (show file)

```json
"cueLists": {
  "MAIN": {
    "2": {
      "label": "ELECTION OPEN", "mode": "track", "priority": 5, "role": "layer", "releaseOnBase": false,
      "cues": [
        { "q": "3", "label": "Anchors up", "look": "ELECTION DESK",
          "moves": { "2/41": 85 },
          "time": { "up": 3, "down": 5, "delayUp": 0, "delayDown": 1 },
          "discrete": [ { "target": "group:PRACTICALS", "attr": "intensity", "up": 12, "down": 4 } ],
          "follow": null, "hang": null, "link": null, "loop": null, "block": false, "allfade": false }
      ]
    }
  }
}
```

Cue numbers are strings compared numerically. Runtime state (current cue, fades, held) goes in `state.json`,
never in the show file.

## 10. Engine notes

- Add a `_listState(S, list, q)` that computes a list's state at cue q from data alone (§2). GO, BACK, GOTO and
  boot all use it: no replay, so a restart lands on the same output.
- The list's state is merged by `_mergeLooks` as one more def. Ownership (`cueOwn`) gets the list id so SOURCE can
  name it.
- Fades: move from one whole-space retarget (`_retarget`) to per-address fades with their own start, from, to,
  duration and delay (needed for look timing in Phase 1 anyway). Lists reuse it.
- Peer controller: the follower mirrors list state from the leader like the look stack today.

## 11. Tests (to write first, Node and Rust)

1. TRACK state at N equals the table in example A; GOTO equals stepping GO.
2. CUE ONLY release, example B.
3. TRACK vs CUE ONLY update, example C.
4. Mid-fade GO, example D (per-address takeover).
5. Base TAKE with release on base yes/no, example E.
6. BLOCK and ALLFADE, example F.
7. Delete cue-only vs delete track.
8. Point cue insert shows the previous cue's state.
9. Look edit propagates into cues that reference it.
10. Restart mid-list lands on the same output (state.json).
11. Work light, PARK and MANUAL over a running list.
12. Manual GO on air: ask / allow / block; automation GO never asks.

## 12. Decisions (AC, 2026-12-05)

1. A base look TAKE does **not** release cue lists by default; each list has a `release on base` setting (default no).
2. BACK uses a fixed BACK time, configurable, default 1 s (not the previous cue's own times).
3. No multipart cues in Phase 2: discrete times only. Parts later if asked.
4. No GO/BACK strip on RUN. Lists are played from the CUES page and by automation (RossTalk, Companion, rundown).
