# Kiosk pages

A kiosk is a locked-down playback page for one space, for a wall panel or a tablet: `/kiosk/<id>?key=<key>`. It shows only the looks, overlays and effects its list names, as big buttons, and nothing else: no navigation, no editing, no context menu, text selection off. It never fires while the space is ON AIR (the buttons lock and the page shows ON AIR · LOCKED; the server refuses a press too).

## Set up

1. The KIOSKS page under SHOW (CLI `TAB 36`): add a kiosk, choose its space and items, optional release button, title, logo, colours, tile size.
2. NEW KEY (Setup PIN) shows the link once. A new key kills the old link; REVOKE locks the kiosk out. Keys are kept as hashes beside the show (`<show>.access.json`), never in the show file, which can be downloaded.
3. Open the link on the device.

## Full screen and keeping it that way

| Device | How |
| --- | --- |
| Windows or Linux PC | Edge: `msedge --kiosk "http://qlx:8080/kiosk/desk?key=..." --edge-kiosk-type=fullscreen`; Chrome: `chrome --kiosk "<url>"`. Put it in the Startup folder. |
| iPad | Safari > Share > Add to Home Screen (the page installs as its own app and opens the kiosk, key included in its start address); Settings > Accessibility > Guided Access to lock it in. |
| Android tablet | Chrome > Install app, then Screen pinning. |
| Wall display with a PC | Windows Assigned Access (kiosk) with the Edge command above. |

The page asks the browser to keep the screen awake. When the controller does not answer it shows NO LINK TO THE LIGHTING CONTROLLER · RETRYING and locks the buttons until it does. A revoked link answers "THIS KIOSK IS NOT SET UP: ASK FOR A NEW LINK".

On a failover pair, point kiosks at the pair's shared address, or open both copies' links (the key is per copy's access file, so make the key on the copy the kiosk uses).

## Tested

`look::server_tests::kiosk_keys_state_fire_and_lockouts`: no key closed, wrong key 403, state, fire, toggle overlays, items not on the list refused, release only when enabled, ON AIR refusal, new key kills the old link, revoke, names starting with `_`. The page itself (kiosk.html) has no automated test.

Not built: a `--kiosk` flag on the Tauri desktop shell (full-screen window with no frame straight into a kiosk link). The browser commands above do the same today.
