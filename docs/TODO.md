# To do: after Friday

## Move the Dec 5 controller to deprecated
Production runs the look engine (`src/look/server.js`). The Dec 5 cue-list controller is still in the main tree and
started by mistake on the KGO box at boot (`start-qlx.bat` ran `node src\server.js`).
- Move it under `deprecated/dec5/`: `src/server.js`, the Dec 5 modules only it uses (check each import first:
  `src/engine.js` is also served to visualizers as `/engine.js`), `rust/`, `Dockerfile.dec5`, `Dockerfile.node`,
  and their tests (`test/server.test.js` and others that start `src/server.js`).
- `npm start` and `npm run sim` point at `src/server.js`: point them at the look engine.
- README "Run it" still opens with `node src/server.js`: lead with the look engine, move Dec 5 text to the
  deprecated folder's README.
- `npm test` green after the move.

## Unicast per universe, set in the app
`--unicast=ip,ip@1+2` works now (PR 22). Next: a "Unicast to" field per universe on SETUP > UNIVERSES, saved in the
show file, applied live without a restart; blank = multicast. Keep `--unicast` as an override. 6 to 7 receivers,
IPs not assigned yet.
