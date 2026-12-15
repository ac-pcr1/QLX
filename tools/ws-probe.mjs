// Connect to a look server's /ws, subscribe to levels, print what arrives for a second.
// node tools/ws-probe.mjs http://localhost:8080 interview [programmer]
const [base, space = 'interview', prog] = process.argv.slice(2);
const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
const seen = {};
ws.onopen = () => ws.send(JSON.stringify({ type: 'levels', spaces: [space], stage: false, programmer: prog === 'programmer' }));
ws.onmessage = e => { const m = JSON.parse(e.data); (seen[m.type] ||= []).push(m); };
ws.onerror = e => { console.log('ERROR', e.message); process.exit(1); };
setTimeout(() => {
  for (const [t, a] of Object.entries(seen)) console.log(t, a.length, JSON.stringify(a[0]).slice(0, 300));
  process.exit(0);
}, 1200);
