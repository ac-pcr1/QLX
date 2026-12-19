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
- IMPORT COMPANION (SETTINGS > SHOW > DECKS): reads a page or full `.companionconfig`, previews, then saves as ADD TO / REPLACE / NEW DECK.
  Keys match by press URL (`do=` + `id=` or `kspace=`) and page jumps. Skipped, listed with the reason: ids not in this show, other Companion
  modules' actions, keys off the deck grid, LINE keys. Kept from the deck: dial spaces. Not read: text size, style, feedback (rebuilt on export).
  Key text and background colour that differ from the default are kept as label and colour. `POST /api/deck/companion-import` is the preview only.
- `GET /api/deck/companion-export?deck=<id>&page=<n>` is one page; the panel's EXPORT COMPANION · ALL PAGES writes the whole deck as `.companionconfig`.
- A key can run a command line (`line` keys), which goes through the same parser as the command bar.
- Companion 5.1.x and Generic HTTP 3.1 or 3.2 are what the KGO decks use. Not retested here against a real deck with this Rust build.

## OUTPUT KILL key

Key action `output` (`do=output`, no space). Press: STOP sending (same as OUTPUT > KILL STOP). Press again: RELEASE. Lit from `out_killed` = 1. Operator level, logged as the deck; the panel's KILL still needs the Setup PIN. Hold guard and red `▼ OUTPUT KILLED` style are in the Companion file, not the server.

## Keys that don't match the show

Every key in an export carries `v=<layout stamp>`: a hash of what the deck's keys do (action, look or space, page jump, command
line; names and colours don't count). The server compares it with the saved deck when a key is pressed.

- **Same layout:** nothing to see; a previous warning clears.
- **`LAYOUT CHANGED`:** the deck was edited, or the keys came from another show. A key that names its own look or action still
  fires; the press is flagged.
- **`NO SUCH DECK HERE`:** this show has no deck with that id. The press is refused (404, `… RE-EXPORT COMPANION`).

A flag shows as a red line on RUN > DECK and SETUP > DECKS (`COMPANION KEYS DO NOT MATCH THIS SHOW … RE-EXPORT AND IMPORT`),
one row in the trigger log, `GET /api/deck/stale`, and in the Companion variables `deck_stale` (0/1) and `deck_stale_text`
(use a feedback on any key or a trigger to show them on the deck). Re-export from DECKS, import in Companion, and press a key.
Keys exported before this version have no stamp and are never flagged.
