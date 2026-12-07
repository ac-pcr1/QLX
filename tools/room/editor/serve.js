#!/usr/bin/env node
// Serves the room editor and the room builder files it imports. Separate from the look server.
//
//   node tools/room/editor/serve.js [--port=8090] [--host=127.0.0.1]
//
// Open http://127.0.0.1:8090/editor/ (add ?example=studio, nave or outdoor-stage for a sample room).
// --host=0.0.0.0 serves it to a tablet on the same network.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.glb': 'model/gltf-binary', '.md': 'text/plain; charset=utf-8' };

export function editorServer() {
  return http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    if (p === '/') { res.writeHead(302, { Location: '/editor/' }).end(); return; }
    if (p.endsWith('/')) p += 'index.html';
    const file = path.resolve(root, '.' + p);
    if (!file.startsWith(root + path.sep) || !TYPES[path.extname(file)]) { res.writeHead(404).end('not found'); return; }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' }).end(buf);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = Object.fromEntries(process.argv.slice(2).map(s => s.replace(/^--/, '').split('=')));
  const port = Number(a.port) || 8090, host = a.host || '127.0.0.1';
  editorServer().listen(port, host, () => console.log(`QLX ROOM  http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/editor/`));
}
