// Path B: when the Tauri sidecar reports the engine port, navigate the webview there.
// Until the Rust side wires start/health, this page is the bootstrap placeholder.
const el = document.querySelector('#boot');
const params = new URLSearchParams(location.search);
const port = params.get('port') || '8080';
const url = `http://127.0.0.1:${port}/`;

async function waitForEngine(tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${url}api/look`, { cache: 'no-store' });
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

waitForEngine().then(ok => {
  if (ok) location.replace(url);
  else if (el) el.innerHTML = `<strong>QLX engine not reachable</strong><p>Start the look server or rebuild the desktop sidecar, then reopen.</p><p>Expected <code>${url}</code></p>`;
});
