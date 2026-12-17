# Stream Deck on a network server

A Stream Deck plugs into a PC by USB. Bitfocus Companion on that PC drives it, and each key is an HTTP GET to a QLX
server. The QLX server doesn't need to be on that PC: Companion's `qlx` connection Base URL says which server the
keys talk to. A studio or control-room PC with a deck can run the network server (the failover pair at .140) this
way. It runs no QLX of its own, only Companion.

```
 Stream Deck --USB--> Companion (studio PC) --HTTP GET /api/deck/press, /api/companion--> QLX at .140 (A/B pair)
```

Why Companion and not a QLX USB driver: Companion already runs every Elgato model, handles pages, dials and feedback,
and is what the KGO decks use. The only thing QLX needs from it is the server address.

## Set up

1. On the studio PC: Companion 5.1.x with the Generic HTTP module (3.1 or 3.2). Plug the deck in; it shows under
   Surfaces.
2. Open the QLX panel **from the network server** (browser or the QLX app pointed at it, see desktop/README.md),
   SETTINGS > SHOW > DECKS (`TAB 37`), the deck, then EXPORT COMPANION · ALL PAGES. The file's Base URL is the address the panel used, so
   it already points at the server. To export for a different address, use ⋯ > EXPORT COMPANION · ALL PAGES · FOR
   SERVER… and type it (`10.0.0.140:8080`).
   A paired server writes both copies' addresses, and the keys follow whichever copy leads (FAILOVER.md).
3. Companion: Import / Export > Import > the file > Full Import, with Buttons, Triggers and Custom Variables ticked.
4. Check: Connections > `qlx` is green, and its Base URL is the server. Variables > Custom > `qlx` fills with JSON
   within a second (that is the tally poll). A key press fires the look and the key lights.

To move a deck to another server later, change only the `qlx` connection's Base URL in Companion. No re-import.

## Key style (export)

Same on every page and deck. The show's per-key colours are not exported.

| Item | Rule |
|---|---|
| Label size | Largest of 14, 11, 9 that fits (14 is the target; shorten labels to fit it) the widest word, else 7. Never `auto`. Keys of one kind on a page (looks; everything else) share the smallest size any of them needs. Words wrap on spaces. |
| Idle fill | Looks, overlays, FX, command lines: blue-slate. Page keys: grey. ON AIR: dark red. Everything else: near-black. |
| Live fill | White text. Look: blue `●`. Overlay, FX, HAND OVER: amber `◆`. ON AIR, BLACKOUT, SAFE: red `■`. The mark is in the key text, so state reads without colour. |
| Guarded keys | ON AIR, BLACKOUT, SAFE, OUTPUT KILL and every `OFF` key fire after a 1 s hold, not on press. Label ends `HOLD`. A tap does nothing. `OFF` on a space page reads `SPACE OFF` when the name is long. |
| OUTPUT KILL | Key action `output` (`do=output`, no space). Hold 1 s: stops the sACN send (STOP, as OUTPUT > KILL). Hold again: releases. Dark red idle. Lit red `▼ OUTPUT KILLED` from `out_killed` = 1. Operator level, logged. Key 12 on page 1 of the KGO deck. |
| Pair key | Green OK, red down, as before. |
| `◀ STUDIO` | On every page except the first, same key: bottom row, second from left (`home_key`, key index; default bottom row key 2, `-1` = off). Goes to page 1. A key already on that slot moves to the first empty key; other keys that go to page 1 are dropped from the page. |

Size thresholds, hold time and guarded keys are `FIT_PX`, `SIZES`, `HOLD_MS`, `GUARDED` in `companion_export.rs`.

## When a key does nothing

- Keys exported before Dec 15 pressed by deck, page and key number only. If the server Companion points at has no
  copy of that deck, or its saved layout has changed (AUTO FILL, drag, a different show), the press found no key and
  was dropped without an error, while the keys still lit from the live looks. Re-export (step 2). Keys now carry
  their action (`&do=look&id=…`), so they fire on any server with the same looks.
- A press that names nothing on the server answers **404** with the reason (`NO LOOK … ON THIS SERVER`, `NO DECK …`).
  Companion shows the `qlx` connection in red with that in its log, and the QLX log has the press with the PC's
  address.
- `qlx` red with a timeout or connection refused: the Base URL is wrong or the server's port is blocked from that PC.
  Use the `http://…:8080` address, not the HTTPS port.
- Keys light, nothing fires, and the log shows `DECK PRESS … READ ONLY: SIGN IN TO CHANGE THINGS` from the Companion PC's
  address: accounts exist and that PC is outside the trusted networks (ACCESS.md), so it is View. Reading the tally is
  allowed to View, firing is not, which is exactly "lights but doesn't fire". Add the PC's address (or its subnet) to the
  trusted list in SETUP > ACCOUNTS, or clear the list. Companion can't sign in.
- Keys light but presses are refused in the QLX log: on-air lockout, work light, or a follower with no leader
  (`NO LEADER · NOT RUN`).

## Reference

- `GET /api/deck/press?deck=<id>&page=<n>&key=<n>[&do=look&id=<id>]` fires a key. `/api/deck/dial?deck=&dial=&step=` turns a dial.
- `GET /api/companion` returns the JSON Companion polls (tally, pair and output variables).
- `GET /api/deck/companion-export?deck=<id>&page=<n>` is one page; the panel's EXPORT COMPANION · ALL PAGES writes the whole deck as `.companionconfig`.
- A key can run a command line (`line` keys), which goes through the same parser as the command bar.
- Companion 5.1.x and Generic HTTP 3.1 or 3.2 are what the KGO decks use. Not retested here against a real deck with this Rust build.
