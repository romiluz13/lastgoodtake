// A stand-in dev server. MODE says how it announces itself and what it serves.
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { certificate } from './web.js';

const mode = process.argv[2] ?? 'vite';
if (mode === 'quits') { console.log('nothing to serve'); process.exit(7); }

const page = (response, text = '<h1>app</h1>') => { response.writeHead(200, { 'content-type': 'text/html' }); response.end(text); };
const json = (response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{}'); };

const HANDLERS = {
  api: (request, response) => json(response),
  base: (request, response) => { if (request.url.startsWith('/app/')) page(response, '<h1>based</h1>'); else { response.writeHead(404, { 'content-type': 'text/html' }); response.end('no'); } },
  redirect: (request, response) => { if (request.url === '/en') page(response); else { response.writeHead(307, { location: '/en' }); response.end(); } },
  slow: (request, response) => setTimeout(() => page(response), 3000),
};

function listen(handler, say, make = http.createServer) {
  const server = make(handler);
  server.listen(0, '127.0.0.1', () => say(server.address().port));
}

const local = (address) => console.log(`  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36m${address}\x1b[39m`);
const normal = (request, response) => page(response);

if (mode === 'silent') listen(normal, (port) => console.log(`listening on port ${port}`));
else if (mode === 'two') for (const n of [1, 2]) listen(normal, (port) => console.log(`server ${n} on port ${port}`));
else if (mode === 'punctuation') listen(normal, (port) => console.log(`Ready (see http://localhost:${port}).`));
else if (mode === 'base') listen(HANDLERS.base, (port) => local(`http://localhost:${port}/app/`));
else if (mode === 'api-first') listen(HANDLERS.api, (port) => { local(`http://localhost:${port}/`); listen(normal, (app) => local(`http://localhost:${app}/`)); });
else if (mode === 'dead-first') listen(normal, (port) => { local('http://localhost:1/'); local(`http://localhost:${port}/`); });
else if (mode === 'https') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-cert-'));
  const keys = certificate(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  listen(normal, (port) => local(`https://localhost:${port}/`), (handler) => https.createServer(keys, handler));
} else {
  // 'vite' and 'api' print the port in bold, inside an address on every interface.
  listen(HANDLERS[mode] ?? normal, (port) => local(`http://0.0.0.0:\x1b[1m${port}\x1b[22m/`));
}
process.on('SIGINT', () => { console.log('closing'); process.exit(42); });
