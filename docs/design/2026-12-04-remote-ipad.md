# Remote productions: an iPad on the KGO LX engine

Status: SPEC. Two clients, one engine. Neither client is built as its own app yet. The web panel and the HTTP and WebSocket API already exist and are the contract below.

## What this is for

A remote, a truck, or a small kit needs the same looks as the station, in someone's hand, without a second lighting console and without the Sidus Link Pro subscription being the show controller.

The iPad fires looks. The engine next to the lights sends sACN. CRMX, when the fixtures are wireless, is the last hop out of a Sidus One or a LumenRadio Stardust. The iPad never speaks CRMX, Sidus Bluetooth, or sACN.

## One engine

There is one leader. It owns the station file, the rig, playback, and sACN. A peer copy, when the show has one, works as it does in the control room. The iPad is another panel, the same way Companion and the director panel are panels.

A second engine on the iPad, emitting its own sACN, is a second console on the same universes. Priority would decide who owns the rig. That configuration is out of scope.

The engine stays where the output is:

| Show | Engine | iPad reaches it by |
| --- | --- | --- |
| Truck or venue with nodes | the KGO LX machine already on that network | the show VLAN, or the controller's address on it |
| Small kit, one universe of wireless fixtures | a small machine joined to the transmitter's own access point | that access point |
| Someone off site | the same engine, still next to the lights | a private path (VPN onto the show network), not an open port |

sACN stays on the wired side, or on the transmitter's own access point. It does not cross the station office Wi-Fi or a hotel network. sACN is multicast. Those networks drop it.

## What the remote may do

Run only. The three modes in the control room stay as they are: Run for the show, Edit after the session confirm, Setup behind the programmer PIN. The remote has no Edit and no Setup.

| Action | Remote |
| --- | --- |
| Fire a look, including blackout | yes |
| See which look is up, on air, and fading | yes |
| B-studio status, and open that space's looks to change one | yes |
| On air, panic, release, rundown go / next / back | yes |
| Submaster faders | yes, if that kit uses subs |
| Record, update, patch, groups, palettes, playback priority, sACN, tally, PIN | no |

On-air lockout applies to the remote exactly as it applies to the director panel. The switcher, closures, and RossTalk still fire. The remote can override only through the same confirm the panel already uses.

## The contract both clients use

No new lighting protocol. Both clients call the engine that is already there.

- State and levels: the WebSocket at `/ws`, the same feed the panel and KGO 3D use.
- Commands: the panel's POST routes (`/api/spaces/:id/fire`, on air, panic, release, rundown, sub level). Companion's GET routes (`/api/fire`, `/api/companion/vars`, `/api/companion/tally`, rundown go) are the same operations for a client that cannot POST.
- The station file on the engine is the patch and the look list. The client does not keep a second copy.

When the path is not a closed control-room network, start the engine with `--token`. Every command then requires it. The remote stores that token on the device. It is a show key, not a user account. There are still no user accounts.

The client shows link state in the header the panel already uses: LINK or NO LINK, which copy leads, sACN out or off. A dead socket does not guess the last look. It shows the last one grey and refuses to fire until the feed returns.

## Option A. Web

The director panel served by the engine, opened in Safari, or a Run-only page on that same origin.

| | |
| --- | --- |
| Install | none, or Add to Home Screen |
| UI | the Run screens: Studio, B studios, Log. Edit and Setup are absent, not merely locked |
| Offline | none. No engine, no show |
| Fit | control room spare, a producer's iPad on the show VLAN, a first remote kit |

This is the client to ship first. It is the panel with a smaller nav. A dedicated remote page is justified when the full Studio tiles are the wrong density for a hand: one column of looks, the live look named at the top, blackout, B-studio status that opens the B-studio list. Same engine, same commands.

## Option B. Native

An iPad app whose only job is Run against that contract. It is not a port of `src/engine.js` and it does not send sACN.

| | |
| --- | --- |
| Install | an app on the show iPads, pointed at the controller URL |
| UI | the same Run actions as option A, laid out for a hand and a locked orientation |
| Session | remembers the controller address and, when used, the show token. Forgets them on a sign-out that is really "leave this show" |
| Background | no playback in the background. Leaving the app does not black out and does not keep a fade running on the iPad. The engine owns the fade |
| Fit | a kit that lives in a pelican case, where Safari is too easy to lose and the address has to survive the day |

A native shell that is only a full-screen web view of option A is a valid first build of option B. A hand-built Run UI comes after, and only if the web layout is the problem. Either way the engine is unchanged.

The native app does not replace Sidus Link for Sidus Bluetooth mesh, firmware, or the gel and pixel tools. Those lights stay on the Aputure app. Lights patched as DMX are this app, through sACN into the transmitter.

## Wireless output, beside the app

The app is not the radio. The engine's sACN is.

| Kit | Transmitter | Universes |
| --- | --- | --- |
| A few wireless fixtures | Sidus One in TX, its own Wi-Fi, Art-Net or sACN in, CRMX out | one per Sidus One |
| More than one universe | LumenRadio Stardust on Ethernet, or on its own access point | up to eight (CRMX²) or four (CRMX Classic) |

Linking fixtures is a button or a linking key on the transmitter. The app does not link them. Once linked, levels are DMX from the engine.

If Sidus Link Pro is also outputting DMX on that universe, set it below the engine. The engine's sACN priority is 150. The higher source wins.

## Failure

| What breaks | What the operator sees |
| --- | --- |
| iPad loses the engine | NO LINK. Fires do nothing. The stage stays where the engine left it |
| Engine loses sACN | the engine reports sACN off. The remote shows that. It does not try to send levels itself |
| Two people fire | the engine applies both in order, as it does for two panels today. The feed shows the look that won |
| On air | the remote gets the same refusal and the same override confirm as the panel |

## Not in this spec

- A second cue file on the iPad.
- sACN, Art-Net, or CRMX from the iPad.
- Speaking the Sidus Bluetooth mesh.
- Edit or Setup on the remote.
- User accounts here. See `2026-12-05-access.md` (proposed) for accounts, roles, device keys and DGN.
- The iPad as the leader, or as a peer copy.
- RDM, addressing, or a USB DMX adaptor. That is a Setup tool on a local segment: `2026-12-05-local-rdm.md`.
