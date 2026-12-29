import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

// A certificate nobody trusts, the kind a dev server makes for itself.
export function certificate(dir) {
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(dir, name));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

export async function secure(dir) {
  const server = https.createServer(certificate(dir), (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>secure</h1>'); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `https://127.0.0.1:${server.address().port}/`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}

export async function serve(routes, host = '127.0.0.1') {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const route = routes[new URL(req.url, 'http://x').pathname];
    if (route === undefined) { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>Not here</h1>'); return; }
    if (typeof route === 'function') { route(req, res); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(route);
  });
  // closeAllConnections() does not reach a connection that asked to become a WebSocket.
  const sockets = new Set();
  server.on('connection', (socket) => sockets.add(socket));
  await new Promise((done) => server.listen(0, host, done));
  const shown = host === '127.0.0.1' ? host : host.includes(':') ? `[${host}]` : host;
  return {
    url: `http://${shown}:${server.address().port}/`,
    hits,
    close: () => new Promise((done) => { server.close(done); for (const socket of sockets) socket.destroy(); }),
  };
}

export function webpSize(buf) {
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kind = buf.toString('latin1', 12, 16);
  if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8L') { const bits = buf.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
  return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
}
